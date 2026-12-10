import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEV_OPEN, DEV_SEARCH } from '../../shared/dev-search';
import { DEV_MUTE, REPORTED_TITLES, muteTv, reportResults, resultsReporter, startDevRemote } from './dev-remote';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('startDevRemote', () => {
  it('replays the keys the engine passes on as keydown events, each with when it came, asking again until stopped', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce(new Response('[{"code":13,"at":5},{"code":40,"at":6}]'))
      .mockRejectedValueOnce(new Error('restarting'))
      .mockImplementation(() => Promise.resolve(new Response('[]')));
    const seen: Array<[number, number]> = [];
    const target = new EventTarget();
    const released: number[] = [];
    target.addEventListener('keydown', (e) => seen.push([(e as KeyboardEvent).keyCode, (e as unknown as { pressed: number }).pressed]));
    target.addEventListener('keyup', (e) => released.push((e as KeyboardEvent).keyCode));
    const stop = startDevRemote(get, target, { mute: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([[13, 5], [40, 6]]);
    expect(released).toEqual([13, 40]); // each a press of its own, released at once: never a key held
    expect(get).toHaveBeenCalledTimes(2); // asked again at once
    await vi.advanceTimersByTimeAsync(299);
    expect(get).toHaveBeenCalledTimes(2); // after a failure, a pause
    await vi.advanceTimersByTimeAsync(1);
    expect(get).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(get.mock.calls.length).toBeLessThanOrEqual(4);
  });
});

describe('startDevRemote commands', () => {
  it('runs the mute command instead of pressing a key', async () => {
    const get = vi.fn().mockResolvedValueOnce(new Response(`[{"code":${DEV_MUTE},"at":1},{"code":13,"at":1}]`)).mockImplementation(() => new Promise(() => {}));
    const seen: number[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => seen.push((e as KeyboardEvent).keyCode));
    const mute = vi.fn();
    const stop = startDevRemote(get, target, { mute });
    await vi.advanceTimersByTimeAsync(0);
    expect(mute).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([13]);
    stop();
  });

  it('passes a title to open, chosen on the search page, to the screens', async () => {
    const get = vi.fn().mockResolvedValueOnce(new Response(`[{"code":${DEV_OPEN},"at":1,"text":"tt1"},{"code":${DEV_OPEN},"at":1}]`)).mockImplementation(() => new Promise(() => {}));
    const open = vi.fn();
    const stop = startDevRemote(get, new EventTarget(), { mute: vi.fn(), open });
    await vi.advanceTimersByTimeAsync(0);
    expect(open.mock.calls).toEqual([['tt1'], ['']]);
    stop();
    const quiet = vi.fn().mockResolvedValueOnce(new Response(`[{"code":${DEV_OPEN},"at":1,"text":"tt1"}]`)).mockImplementation(() => new Promise(() => {}));
    const none = startDevRemote(quiet, new EventTarget(), { mute: vi.fn() }); // no handler: nothing happens
    await vi.advanceTimersByTimeAsync(0);
    expect(quiet).toHaveBeenCalled();
    none();
  });

  it('passes a search typed on the laptop to the screens instead of pressing a key, and ignores one without a handler', async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce(new Response(`[{"code":${DEV_SEARCH},"at":1,"text":"dune"},{"code":${DEV_SEARCH},"at":1}]`))
      .mockImplementation(() => new Promise(() => {}));
    const seen: number[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => seen.push((e as KeyboardEvent).keyCode));
    const search = vi.fn();
    const stop = startDevRemote(get, target, { mute: vi.fn(), search });
    await vi.advanceTimersByTimeAsync(0);
    expect(search.mock.calls).toEqual([['dune'], ['']]);
    expect(seen).toEqual([]);
    stop();
    const once = vi.fn().mockResolvedValueOnce(new Response(`[{"code":${DEV_SEARCH},"at":1,"text":"x"}]`)).mockImplementation(() => new Promise(() => {}));
    const quiet = startDevRemote(once, target, { mute: vi.fn() }); // a screen with no search: nothing happens
    await vi.advanceTimersByTimeAsync(0);
    expect(once).toHaveBeenCalled();
    expect(seen).toEqual([]);
    quiet();
  });
});

describe('muteTv', () => {
  const audio = (muted: boolean, fail = false) => {
    let m = muted, v = 12;
    return {
      setMute: vi.fn((on: boolean) => {
        if (fail) throw new Error('not allowed');
        m = on;
      }),
      isMute: vi.fn(() => m),
      setVolume: vi.fn((n: number) => void (v = n)),
      getVolume: vi.fn(() => v),
    };
  };

  it('mutes the TV and reports that it is muted', () => {
    const a = audio(false);
    const log: string[] = [];
    muteTv(a, (m) => log.push(m));
    expect(a.setMute).toHaveBeenCalledWith(true);
    expect(a.setVolume).not.toHaveBeenCalled();
    expect(log).toEqual(['dev: muted (volume 12)']);
  });

  it('turns the volume to 0 when muting does not take or is refused', () => {
    const stuck = { setMute: vi.fn(), isMute: vi.fn(() => false), setVolume: vi.fn(), getVolume: vi.fn(() => 0) };
    const log: string[] = [];
    muteTv(stuck, (m) => log.push(m));
    expect(stuck.setVolume).toHaveBeenCalledWith(0);
    expect(log).toEqual(['dev: mute did not take; volume 0']);
    const refused = audio(false, true);
    muteTv(refused, (m) => log.push(m));
    expect(refused.setVolume).toHaveBeenCalledWith(0);
    expect(log.at(-1)).toBe('dev: mute refused (not allowed); volume 0');
  });

  it('says when the TV has no audio control', () => {
    const log: string[] = [];
    muteTv(undefined, (m) => log.push(m));
    expect(log).toEqual(['dev: no audio control here']);
  });
});

describe('reporting what Search found, for the search page', () => {
  it('sends the first 30 titles with what a poster needs, and shrugs off a failure', async () => {
    const post = vi.fn(() => Promise.reject(new Error('down')));
    const cards = Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, kind: 'movie' as const, name: `T${i}`, year: '2020', poster: `p${i}`, description: 'long' }));
    reportResults(post, 'dune', cards);
    await Promise.resolve();
    const [url, init] = post.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:8642/api/companion');
    const body = JSON.parse(String(init.body)) as { query: string; titles: Array<Record<string, unknown>> };
    expect(body.query).toBe('dune');
    expect(body.titles).toHaveLength(REPORTED_TITLES);
    expect(body.titles[0]).toEqual({ id: 't0', kind: 'movie', name: 'T0', year: '2020', poster: 'p0' });
  });

  it('reports only in a development build', () => {
    const post = vi.fn(() => Promise.resolve(new Response()));
    expect(resultsReporter(false, post)).toBeUndefined();
    resultsReporter(true, post)?.('q', []);
    expect(post).toHaveBeenCalledTimes(1);
  });
});
