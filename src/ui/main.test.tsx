import { afterEach, describe, expect, it, vi } from 'vitest';
import { SCRIPT_MAX_MS, SCRIPT_STILL_MS } from './later-script';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('screens entry point', () => {
  it('takes key presses from a laptop in a development build', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    vi.stubEnv('BINGEIT_DEV', true as unknown as string);
    let remote = true;
    // The first poll asks to mute the TV; nothing else answers.
    // The first poll asks to mute the TV and brings a search typed on the laptop; nothing else answers.
    const fetch = vi.fn((url: string, _init?: RequestInit) => (url.endsWith('/api/remote') && remote ? ((remote = false), Promise.resolve(new Response('[{"code":900001,"at":1},{"code":900002,"at":1,"text":"dune"},{"code":900003,"at":1,"text":"tt1"}]'))) : new Promise(() => {})));
    vi.stubGlobal('fetch', fetch);
    const setMute = vi.fn();
    vi.stubGlobal('tizen', { tvaudiocontrol: { setMute, isMute: () => true, setVolume: vi.fn(), getVolume: () => 7 } });
    await import('./main');
    expect(fetch.mock.calls.some(([url]) => url.endsWith('/api/remote'))).toBe(true);
    await vi.waitFor(() => expect(setMute).toHaveBeenCalledWith(true));
    await vi.waitFor(() => expect(fetch.mock.calls.some(([u, init]) => u.endsWith('/api/log') && init?.body === 'dev: search "dune"')).toBe(true));
    await vi.waitFor(() => expect(fetch.mock.calls.some(([u, init]) => u.endsWith('/api/log') && init?.body === 'dev: open tt1')).toBe(true));
    // A key starts the frame probe, which times frames from the browser's own clock.
    const frame = vi.fn();
    vi.stubGlobal('requestAnimationFrame', frame);
    document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 39, bubbles: true })); // keys bubble up to the window
    expect(frame).toHaveBeenCalled();
  });

  it('leaves frame timing to the worker over the WebGL screens (the page asks for no frames)', async () => {
    document.body.innerHTML = '<div id="root"></div>';
    vi.stubEnv('BINGEIT_DEV', true as unknown as string);
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const { boot } = await import('./boot');
    const surface = { show: vi.fn(), hide: vi.fn(), drop: vi.fn(), answer: vi.fn(), previewing: vi.fn(), film: vi.fn(), say: vi.fn(), on: vi.fn(() => () => {}) };
    boot(surface as never);
    const frame = vi.fn();
    vi.stubGlobal('requestAnimationFrame', frame);
    document.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 39, bubbles: true }));
    expect(frame).not.toHaveBeenCalled();
  });

  it('over the WebGL screens on the TV, reads Samsung\'s player API once the remote is still, unless it is there', async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="root"></div>';
    document.head.innerHTML = '';
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    vi.stubGlobal('tizen', { tvinputdevice: { registerKey: vi.fn() }, application: { launch: vi.fn() } });
    const { boot, WEBAPIS } = await import('./boot');
    const surface = { show: vi.fn(), hide: vi.fn(), drop: vi.fn(), answer: vi.fn(), previewing: vi.fn(), film: vi.fn(), say: vi.fn(), on: vi.fn(() => () => {}) };
    boot(surface as never);
    // AVPlay's element, which the page does not hold, comes with it: first in the page, as the DOM build's.
    expect(document.getElementById('av-player')).toBeNull();
    await vi.advanceTimersByTimeAsync(SCRIPT_STILL_MS);
    expect([...document.head.querySelectorAll('script')].map((s) => s.getAttribute('src'))).toContain(WEBAPIS);
    expect(document.body.firstElementChild?.id).toBe('av-player');
    document.head.innerHTML = '';
    document.getElementById('av-player')?.remove();
    vi.stubGlobal('webapis', { avplay: {} });
    boot(surface as never);
    await vi.advanceTimersByTimeAsync(SCRIPT_MAX_MS);
    expect(document.head.querySelectorAll('script')).toHaveLength(0);
    expect(document.getElementById('av-player')).toBeNull();
    vi.useRealTimers();
  });

  it.each([
    ['a development build tells the engine which web engine the TV has, once it answers', true, ['ui started: test-agent']],
    ['a release build does not', false, []],
  ])('%s', async (_, dev, expected) => {
    document.body.innerHTML = '<div id="root"></div>';
    vi.stubEnv('BINGEIT_DEV', (dev || '') as unknown as string); // env values become strings: "false" is on
    vi.stubGlobal('navigator', { ...navigator, userAgent: 'test-agent' });
    const health = { app: 'bingeit', version: '0', runtime: 'node v12.4.0', uptimeSeconds: 1 };
    const fetch = vi.fn((url: string) => (url.endsWith('/api/health') ? Promise.resolve(new Response(JSON.stringify(health))) : new Promise(() => {})));
    vi.stubGlobal('fetch', fetch);
    const { boot } = await import('./boot');
    boot();
    const started = () => fetch.mock.calls.filter(([u]) => u.endsWith('/api/log')).map((call) => (call as unknown as [string, RequestInit])[1].body).filter((b) => String(b).startsWith('ui started'));
    await vi.waitFor(() => expect(fetch.mock.calls.some(([u]) => u.endsWith('/api/health'))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(started()).toEqual(expected);
  });

  it('renders the app, registers media keys and starts connecting', async () => {
    document.body.innerHTML = '<div id="root"><div id="boot-splash" class="splash"></div></div>'; // as the page's HTML holds it
    vi.stubGlobal('bootFrame', performance.now() - 5000); // on the screen a while already: its minimum is up
    const registerKey = vi.fn();
    const launch = vi.fn();
    vi.stubGlobal('tizen', { tvinputdevice: { registerKey }, application: { launch } });
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    await import('./main');
    // The launch screen the page drew is kept, not drawn again: one, until Home is ready.
    expect(document.querySelectorAll('#root .splash')).toHaveLength(1);
    expect(document.getElementById('boot-splash')).not.toBeNull();
    expect(registerKey).toHaveBeenCalled();
    expect(launch).toHaveBeenCalled();
    window.dispatchEvent(new ErrorEvent('error', { message: 'boom' }));
    const rejection = new Event('unhandledrejection') as Event & { reason: unknown };
    rejection.reason = new Error('nope');
    window.dispatchEvent(rejection);
    const posted = (fetch as unknown as { mock: { calls: Array<[string, RequestInit?]> } }).mock.calls.filter(([u]) => u.endsWith('/api/log')).map(([, init]) => init?.body);
    // Listeners from the first test's module copy still fire too: each message at least once.
    expect(new Set(posted)).toEqual(new Set(['ui error: boom', 'ui rejection: Error: nope']));
    vi.unstubAllGlobals();
  });
});
