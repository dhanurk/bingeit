import { describe, expect, it, vi } from 'vitest';
import { isUnreachable, startFailure, startFilm, type StartPlan } from './start-film';

/** What a fetch to an engine that is not there rejects with, in Chromium. */
const unreachable = () => new TypeError('Failed to fetch');

function plan(start: StartPlan['start'], extra: Partial<StartPlan> = {}) {
  return {
    start: vi.fn(start),
    reconnect: vi.fn(() => Promise.resolve()),
    sleep: vi.fn(() => Promise.resolve()),
    log: vi.fn(),
    ...extra,
  };
}

describe('isUnreachable', () => {
  it('is true when the engine did not answer', () => {
    expect(isUnreachable(unreachable())).toBe(true);
    expect(isUnreachable(new Error('Failed to fetch'))).toBe(true);
    expect(isUnreachable(new Error('NetworkError when attempting to fetch resource.'))).toBe(true);
    expect(isUnreachable(new Error('The BingeIt engine did not start'))).toBe(true);
    expect(isUnreachable('Load failed')).toBe(true);
  });

  it('is false when the engine answered with a refusal', () => {
    expect(isUnreachable(new Error('not a magnet link'))).toBe(false);
    expect(isUnreachable(new Error('No such torrent'))).toBe(false);
    expect(isUnreachable(undefined)).toBe(false);
  });
});

describe('startFailure', () => {
  it('explains an engine that never answered, with the tries made', () => {
    expect(startFailure(unreachable(), 3)).toBe('The BingeIt engine did not answer after 3 tries. Check that the TV is online, then try again.');
  });

  it("passes the engine's own refusal through", () => {
    expect(startFailure(new Error('No such torrent'), 1)).toBe('No such torrent');
    expect(startFailure('plain words', 1)).toBe('plain words');
  });
});

describe('startFilm', () => {
  it('starts at the first try, with no waiting', async () => {
    const p = plan(() => Promise.resolve('abc'));
    await expect(startFilm(p)).resolves.toBeUndefined();
    expect(p.start).toHaveBeenCalledTimes(1);
    expect(p.sleep).not.toHaveBeenCalled();
    expect(p.reconnect).not.toHaveBeenCalled();
  });

  it('tries again after "Failed to fetch": waits, reconnects, then starts', async () => {
    const p = plan(vi.fn<() => Promise<unknown>>().mockRejectedValueOnce(unreachable()).mockResolvedValueOnce(undefined));
    await startFilm(p);
    expect(p.start).toHaveBeenCalledTimes(2);
    expect(p.sleep).toHaveBeenCalledWith(1000);
    expect(p.reconnect).toHaveBeenCalledTimes(1);
    expect(p.log).toHaveBeenCalledWith('start: try 1 of 3 failed: Failed to fetch');
  });

  it('waits longer before each try: 1 s, then 2 s', async () => {
    const p = plan(vi.fn<() => Promise<unknown>>().mockRejectedValueOnce(unreachable()).mockRejectedValueOnce(unreachable()).mockResolvedValueOnce(undefined));
    await startFilm(p);
    expect(p.start).toHaveBeenCalledTimes(3);
    expect(vi.mocked(p.sleep).mock.calls).toEqual([[1000], [2000]]);
    expect(p.reconnect).toHaveBeenCalledTimes(2);
  });

  it('stops at 3 tries, then shows what was tried', async () => {
    const p = plan(() => Promise.reject(unreachable()));
    await expect(startFilm(p)).rejects.toThrow('The BingeIt engine did not answer after 3 tries.');
    expect(p.start).toHaveBeenCalledTimes(3);
    // No wait after the last try: nothing follows it.
    expect(p.sleep).toHaveBeenCalledTimes(2);
  });

  it('keeps trying when a reconnect fails, and logs it', async () => {
    const p = plan(vi.fn<() => Promise<unknown>>().mockRejectedValueOnce(unreachable()).mockResolvedValueOnce(undefined), {
      reconnect: vi.fn(() => Promise.reject(new Error('The BingeIt engine did not start'))),
    });
    await startFilm(p);
    expect(p.start).toHaveBeenCalledTimes(2);
    expect(p.log).toHaveBeenCalledWith('start: reconnect failed: The BingeIt engine did not start');
  });

  it('does not repeat a request the engine refused', async () => {
    const p = plan(() => Promise.reject(new Error('not a magnet link')));
    await expect(startFilm(p)).rejects.toThrow('not a magnet link');
    expect(p.start).toHaveBeenCalledTimes(1);
    expect(p.reconnect).not.toHaveBeenCalled();
  });

  it('falls back to the best version alone when the race never starts', async () => {
    const fallback = vi.fn(() => Promise.resolve('abc'));
    const p = plan(() => Promise.reject(unreachable()), { fallback });
    await expect(startFilm(p)).resolves.toBeUndefined();
    expect(p.start).toHaveBeenCalledTimes(3);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(p.log).toHaveBeenCalledWith('start: trying the best version on its own');
  });

  it('falls back at once when the engine refused the race', async () => {
    const fallback = vi.fn(() => Promise.resolve('abc'));
    const p = plan(() => Promise.reject(new Error('race: no usable candidates')), { fallback });
    await startFilm(p);
    expect(p.start).toHaveBeenCalledTimes(1);
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("reports the failsafe's own failure when that fails too", async () => {
    const p = plan(() => Promise.reject(unreachable()), { fallback: () => Promise.reject(new Error('No such torrent')) });
    await expect(startFilm(p)).rejects.toThrow('No such torrent');
    expect(p.log).toHaveBeenCalledWith('start: the failsafe failed too: No such torrent');
  });

  it('says the engine did not answer when the failsafe could not reach it either', async () => {
    const p = plan(() => Promise.reject(unreachable()), { fallback: () => Promise.reject(unreachable()) });
    await expect(startFilm(p)).rejects.toThrow('The BingeIt engine did not answer after 3 tries.');
  });

  it('once cancelled (the viewer went back), tries nothing more and falls back to nothing', async () => {
    let gone = false;
    const fallback = vi.fn(() => Promise.resolve());
    const p = plan(() => Promise.reject(unreachable()), { fallback, cancelled: () => gone, sleep: vi.fn(async () => void (gone = true)) });
    await expect(startFilm(p)).resolves.toBeUndefined(); // no problem to show: nobody is waiting for it
    expect(p.start).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('cancelled while the failsafe fails: resolves quietly', async () => {
    let gone = false;
    const fallback = vi.fn(() => ((gone = true), Promise.reject(unreachable())));
    const p = plan(() => Promise.reject(new Error('not a magnet link')), { fallback, cancelled: () => gone });
    await expect(startFilm(p)).resolves.toBeUndefined();
  });

  it('cancelled while the last try fails: no fallback either', async () => {
    let gone = false;
    const fallback = vi.fn(() => Promise.resolve());
    const p = plan(() => ((gone = true), Promise.reject(new Error('not a magnet link'))), { fallback, cancelled: () => gone });
    await expect(startFilm(p)).resolves.toBeUndefined();
    expect(fallback).not.toHaveBeenCalled();
  });

  it('takes its number of tries and wait from the options', async () => {
    const p = plan(() => Promise.reject(unreachable()));
    await expect(startFilm(p, { attempts: 2, backoffMs: 5 })).rejects.toThrow('after 2 tries');
    expect(p.start).toHaveBeenCalledTimes(2);
    expect(p.sleep).toHaveBeenCalledWith(5);
  });
});
