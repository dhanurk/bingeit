import http from 'http';
import { afterEach, describe, expect, it } from 'vitest';
import { createService, type Service } from './service';

const options = { port: 0, host: '127.0.0.1', version: '1.0.0', runtime: 'test', uptimeSeconds: () => 1 };

function request(port: number, method: string, path: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

let service: Service | undefined;
afterEach(async () => {
  await service?.stop();
  service = undefined;
});

describe('createService', () => {
  it('serves health as JSON with an open CORS header, ignoring the query string', async () => {
    service = createService(options);
    const port = await service.start();
    const res = await request(port, 'GET', '/api/health?x=1');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/json');
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(JSON.parse(res.body)).toMatchObject({ app: 'bingeit', version: '1.0.0' });
  });

  it('serves the trailer page as HTML, for the screens to embed', async () => {
    service = createService(options);
    const port = await service.start();
    const res = await request(port, 'GET', '/trailer.html?v=abc&mode=preview');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.body).toContain('iframe_api');
  });

  it('passes images through for the screens, only from the catalogue\'s image hosts', async () => {
    service = createService(options);
    const port = await service.start();
    expect((await request(port, 'GET', `/img?u=${encodeURIComponent('https://evil.example/x.jpg')}`)).status).toBe(403);
    expect((await request(port, 'GET', '/img')).status).toBe(403);
  });

  it('answers a CORS preflight with 204', async () => {
    service = createService(options);
    const port = await service.start();
    const res = await request(port, 'OPTIONS', '/api/health');
    expect(res.status).toBe(204);
    expect(res.body).toBe('');
  });

  it('rejects start when the port stays taken', async () => {
    service = createService(options);
    const port = await service.start();
    const second = createService({ ...options, port, listenRetries: 2, listenRetryMs: 5 });
    await expect(second.start()).rejects.toThrow(/EADDRINUSE/);
  });

  it('waits for a port an engine still being stopped holds, then takes it', async () => {
    const old = createService(options);
    const port = await old.start();
    service = createService({ ...options, port, listenRetryMs: 20 });
    const starting = service.start();
    setTimeout(() => void old.stop(), 60);
    await expect(starting).resolves.toBe(port);
    expect((await request(port, 'GET', '/api/health')).status).toBe(200);
  });

  it('stopped while it waits for the port, gives up: it never takes the port afterwards', async () => {
    const old = createService(options);
    const port = await old.start();
    const late = createService({ ...options, port, listenRetryMs: 20 });
    const starting = late.start();
    const settled = starting.catch((error: Error) => error);
    await new Promise((r) => setTimeout(r, 30));
    await late.stop(); // the TV stops this instance while the old one still holds the port
    await old.stop(); // the port is free now
    expect(String(await settled)).toMatch(/stopped/);
    await new Promise((r) => setTimeout(r, 60)); // several retry intervals: none may run
    await expect(request(port, 'GET', '/api/health')).rejects.toThrow(/ECONNREFUSED/);
  });

  it('waits half a second between tries by default', async () => {
    service = createService(options);
    const port = await service.start();
    const second = createService({ ...options, port, listenRetries: 1 });
    const started = Date.now();
    await expect(second.start()).rejects.toThrow(/EADDRINUSE/);
    expect(Date.now() - started).toBeGreaterThanOrEqual(450);
  });

  it('does not retry other listen errors', async () => {
    const bad = createService({ ...options, host: '256.0.0.1' });
    await expect(bad.start()).rejects.toThrow();
  });

  it('stops cleanly, and stopping twice or before starting is harmless', async () => {
    const idle = createService(options);
    await idle.stop();
    service = createService(options);
    const port = await service.start();
    await service.stop();
    await service.stop();
    await expect(request(port, 'GET', '/api/health')).rejects.toThrow(/ECONNREFUSED/);
  });
});
