import { describe, expect, it, vi } from 'vitest';
import { SERVICE_APP_ID, SERVICE_PORT, type Health } from '../shared/protocol';
import { browserDeps, connect, engineClient, jsonFetcher, launchService, textFetcher } from './service-client';

const health: Health = { app: 'bingeit', version: '1.0.0', runtime: 'node v12.16.3', uptimeSeconds: 3 };
const ok = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response);

function deps(responses: Array<() => Promise<Response>>) {
  return {
    fetch: vi.fn((_url: string) => (responses.shift() ?? (() => Promise.reject(new Error('down'))))()),
    launch: vi.fn(),
    sleep: vi.fn(() => Promise.resolve()),
  };
}

describe('connect', () => {
  it('launches the service, then returns its health from the loopback port', async () => {
    const d = deps([() => ok(health)]);
    await expect(connect(d)).resolves.toEqual(health);
    expect(d.launch).toHaveBeenCalledTimes(1);
    expect(d.fetch).toHaveBeenCalledWith(`http://127.0.0.1:${SERVICE_PORT}/api/health`);
    expect(d.sleep).not.toHaveBeenCalled();
  });

  it('retries while the service is starting: refused, not ok, or not BingeIt', async () => {
    const d = deps([
      () => Promise.reject(new Error('refused')),
      () => Promise.resolve({ ok: false } as Response),
      () => ok({ app: 'something-else' }),
      () => ok(health),
    ]);
    await expect(connect(d, { attempts: 4, delayMs: 250 })).resolves.toEqual(health);
    expect(d.sleep).toHaveBeenCalledTimes(3);
    expect(d.sleep).toHaveBeenCalledWith(250);
  });

  it('gives up after the last attempt', async () => {
    const d = deps([]);
    await expect(connect(d, { attempts: 3, delayMs: 1 })).rejects.toThrow('The BingeIt engine did not start');
    expect(d.fetch).toHaveBeenCalledTimes(3);
    expect(d.sleep).toHaveBeenCalledTimes(2);
  });

  it('waits up to a minute by default, asking the TV again every two seconds', async () => {
    const d = deps([]);
    await expect(connect(d)).rejects.toThrow('The BingeIt engine did not start');
    expect(d.fetch).toHaveBeenCalledTimes(240);
    expect(d.sleep).toHaveBeenCalledWith(250);
    // Once at the start, then after every 8th attempt but the last: 1 + 29.
    expect(d.launch).toHaveBeenCalledTimes(30);
  });

  it('says why when the TV refused to start the engine', async () => {
    const d = { ...deps([]), launchError: () => 'NotFoundError' };
    await expect(connect(d, { attempts: 2, delayMs: 1 })).rejects.toThrow('The BingeIt engine did not start (NotFoundError)');
  });
});

describe('launchService', () => {
  it('asks Tizen to launch the background service', () => {
    const launch = vi.fn();
    launchService({ application: { launch } });
    expect(launch).toHaveBeenCalledWith(SERVICE_APP_ID, expect.any(Function), expect.any(Function));
    // Neither callback throws: a failed launch shows up as connect() giving up.
    const [, onLaunched, onFailed] = launch.mock.calls[0] as [string, () => void, (e: Error) => void];
    onLaunched();
    onFailed(new Error('no'));
  });

  it('does nothing outside a TV (a desktop browser during development)', () => {
    expect(() => launchService(undefined)).not.toThrow();
  });
});

describe('browserDeps', () => {
  it('wires fetch, the Tizen launch and a timer-based sleep', async () => {
    const launch = vi.fn();
    const fetchStub = vi.fn(() => Promise.resolve(new Response('{}')));
    vi.stubGlobal('fetch', fetchStub);
    const d = browserDeps({ application: { launch } });
    await d.fetch('http://x/');
    expect(fetchStub).toHaveBeenCalledWith('http://x/', undefined);
    d.launch();
    expect(launch).toHaveBeenCalledTimes(1);
    // A refused launch is remembered, for connect() to report.
    expect(d.launchError?.()).toBeUndefined();
    const onFailed = launch.mock.calls[0]![2] as (e: Error) => void;
    onFailed(new Error('UnknownError'));
    expect(d.launchError?.()).toBe('UnknownError');
    vi.useFakeTimers();
    const slept = d.sleep(100);
    vi.advanceTimersByTime(100);
    await expect(slept).resolves.toBeUndefined();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});

describe('engineClient', () => {
  const reply = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));

  it('starts a title and returns its id', async () => {
    const fetch = vi.fn(() => reply(200, { id: 'abc' }));
    expect(await engineClient({ fetch }).play('magnet:?xt=urn:btih:abc')).toBe('abc');
    expect(fetch).toHaveBeenCalledWith(`http://127.0.0.1:${SERVICE_PORT}/api/play`, { method: 'POST', body: '{"magnet":"magnet:?xt=urn:btih:abc"}' });
    await engineClient({ fetch }).play('m', 3);
    expect(fetch).toHaveBeenLastCalledWith(`http://127.0.0.1:${SERVICE_PORT}/api/play`, { method: 'POST', body: '{"magnet":"m","fileIndex":3}' });
  });

  it('passes on the engine\'s refusal', async () => {
    const fetch = vi.fn(() => reply(400, { error: 'not a magnet link' }));
    await expect(engineClient({ fetch }).play('x')).rejects.toThrow('not a magnet link');
  });

  it('starts a race, and passes on a refusal', async () => {
    const ok = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    const c = [{ magnet: 'm', bitrateBps: 1, height: 1080, label: 'x' }];
    await engineClient({ fetch: ok }).race(c);
    expect(ok).toHaveBeenCalledWith(`http://127.0.0.1:${SERVICE_PORT}/api/race`, { method: 'POST', body: JSON.stringify({ candidates: c }) });
    const no = vi.fn(() => reply(400, { error: 'not a magnet link' }));
    await expect(engineClient({ fetch: no }).race(c)).rejects.toThrow('not a magnet link');
  });

  it('reads status, stops, and builds stream addresses', async () => {
    const fetch = vi.fn((url: string) => (url.endsWith('stop') ? Promise.resolve(new Response(null, { status: 204 })) : reply(200, { phase: 'idle' })));
    const client = engineClient({ fetch });
    expect(await client.status()).toEqual({ phase: 'idle' });
    await client.stop();
    expect(fetch).toHaveBeenLastCalledWith(`http://127.0.0.1:${SERVICE_PORT}/api/stop`, { method: 'POST' });
    expect(client.streamUrl('abc')).toBe(`http://127.0.0.1:${SERVICE_PORT}/stream/abc`);
  });

  it('sends seek hints and ignores a failure to do so', async () => {
    const fetch = vi.fn(() => Promise.reject(new Error('down')));
    engineClient({ fetch }).seekHint(0.25);
    expect(fetch).toHaveBeenCalledWith(`http://127.0.0.1:${SERVICE_PORT}/api/seek`, { method: 'POST', body: '{"fraction":0.25}' });
    engineClient({ fetch }).seekHint(0.5, true); // a resume
    expect(fetch).toHaveBeenLastCalledWith(`http://127.0.0.1:${SERVICE_PORT}/api/seek`, { method: 'POST', body: '{"fraction":0.5,"resume":true}' });
    await Promise.resolve();
  });

  it('reports to the engine log and ignores a failure to do so', async () => {
    const fetch = vi.fn(() => Promise.reject(new Error('down')));
    engineClient({ fetch }).log('player: opened');
    expect(fetch).toHaveBeenCalledWith(`http://127.0.0.1:${SERVICE_PORT}/api/log`, { method: 'POST', body: 'player: opened' });
    await Promise.resolve();
  });
});

describe('jsonFetcher', () => {
  it('returns the parsed body, and fails on an HTTP error', async () => {
    const get = vi.fn((url: string) => Promise.resolve(new Response(JSON.stringify({ url }), { status: url.endsWith('bad') ? 500 : 200 })));
    expect(await jsonFetcher(get)('https://x/ok')).toEqual({ url: 'https://x/ok' });
    await expect(jsonFetcher(get)('https://x/bad')).rejects.toThrow('500 from https://x/bad');
  });
});

describe('textFetcher', () => {
  it('returns the body as text, and fails on an HTTP error', async () => {
    const get = vi.fn((url: string) => Promise.resolve(new Response('1\n', { status: url.endsWith('bad') ? 404 : 200 })));
    expect(await textFetcher(get)('https://s/ok')).toBe('1\n');
    await expect(textFetcher(get)('https://s/bad')).rejects.toThrow('404 from https://s/bad');
  });
});
