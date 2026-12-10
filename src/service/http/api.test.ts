import { promises as fs } from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createEngine, type Engine } from '../engine';
import { createHashPool, type HashPool } from '../hashing/hash-pool';
import { createService, type Service } from '../service';
import { makeTorrent, randomData, Seeder } from '../torrent/testing/seeder';
import { DEV_OPEN, DEV_SEARCH } from '../../shared/dev-search';

const PIECE = 32768;
let pool: HashPool;
let root: string;
let engine: Engine;
let service: Service;
let port: number;
let seeder: Seeder;
let t: Awaited<ReturnType<typeof makeTorrent>>;

beforeAll(async () => {
  pool = createHashPool({ workers: 2 });
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bingeit-api-'));
  t = await makeTorrent([{ name: 'film.mkv', data: randomData(5 * PIECE + 100, 1) }], PIECE);
  seeder = new Seeder(t.info, t.data);
  const address = await seeder.start();
  engine = createEngine({
    cacheRoot: root,
    titleCacheBytes: 64 * PIECE,
    cacheBudgetBytes: 1 << 30,
    maxAgeMs: 86_400_000,
    hashPool: pool,
    port: 6881,
    trackers: [],
    connect: (a) => net.connect(Number(a.split(':')[1]), '127.0.0.1'),
    discover: () => ({ on: (_e, cb) => cb(address), destroy: () => {} }),
  });
  service = createService({ port: 0, host: '127.0.0.1', version: '1', runtime: 'test', uptimeSeconds: () => 0, engine, devRemote: true });
  port = await service.start();
});
afterAll(async () => {
  await service.stop();
  await engine.stop();
  await seeder.stop();
  await pool.close();
  await fs.rm(root, { recursive: true, force: true });
});
afterEach(() => engine.stop());

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}
function call(method: string, path: string, body?: string, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const json = (r: Res) => JSON.parse(r.body.toString()) as Record<string, unknown>;
const magnet = () => `magnet:?xt=urn:btih:${t.info.infoHash}`;

async function playReady(): Promise<string> {
  const { id } = json(await call('POST', '/api/play', JSON.stringify({ magnet: magnet() }))) as { id: string };
  for (let i = 0; i < 200 && json(await call('GET', '/api/status')).phase !== 'ready'; i++) await new Promise((r) => setTimeout(r, 10));
  return id;
}

describe('engine API', () => {
  it('starts a title, reports its status, and stops it', async () => {
    const id = await playReady();
    expect(id).toBe(t.info.infoHash);
    expect(json(await call('GET', '/api/status'))).toMatchObject({ phase: 'ready', id, fileIndex: 0 });
    expect((await call('POST', '/api/stop')).status).toBe(204);
    expect(json(await call('GET', '/api/status'))).toEqual({ phase: 'idle' });
  });

  it('passes the file to play on to the engine', async () => {
    await call('POST', '/api/play', JSON.stringify({ magnet: magnet(), fileIndex: 0 }));
    for (let i = 0; i < 200 && json(await call('GET', '/api/status')).phase !== 'ready'; i++) await new Promise((r) => setTimeout(r, 10));
    expect(json(await call('GET', '/api/status')).fileIndex).toBe(0);
  });

  it('races versions, and refuses races without candidates or with bad ones', async () => {
    const c = { magnet: magnet(), fileIndex: 0, bitrateBps: 100, height: 1080, label: '1080p' };
    expect((await call('POST', '/api/race', JSON.stringify({ candidates: [c, { magnet: `magnet:?xt=urn:btih:${'9'.repeat(40)}` }] }))).status).toBe(204);
    expect(json(await call('GET', '/api/status')).phase).toBe('racing');
    expect((await call('POST', '/api/race', JSON.stringify({ candidates: [] }))).status).toBe(400);
    expect((await call('POST', '/api/race', JSON.stringify({}))).status).toBe(400);
    expect((await call('POST', '/api/race', JSON.stringify({ candidates: [{ label: 'x' }] }))).status).toBe(400);
    expect((await call('POST', '/api/race', 'not json')).status).toBe(400);
    expect(json(await call('POST', '/api/race', JSON.stringify({ candidates: [{ magnet: 'nope' }] })))).toEqual({ error: 'not a magnet link' });
  });

  it('takes a hint of where the player is about to seek', async () => {
    await playReady();
    expect((await call('POST', '/api/seek', JSON.stringify({ fraction: 0.5 }))).status).toBe(204);
    expect((json(await call('GET', '/api/status')).stats as { playhead: number }).playhead).toBe(2);
    expect((await call('POST', '/api/seek', JSON.stringify({ fraction: 0.25, resume: true }))).status).toBe(204); // a resume
    expect((json(await call('GET', '/api/status')).stats as { playhead: number }).playhead).toBe(1);
    expect((await call('POST', '/api/seek', JSON.stringify({}))).status).toBe(400);
    expect((await call('POST', '/api/seek', '')).status).toBe(400);
    expect((await call('POST', '/api/seek', 'not json')).status).toBe(400);
  });

  it('streams the whole film, a range, a suffix, and answers HEAD', async () => {
    const id = await playReady();
    const whole = await call('GET', `/stream/${id}`);
    expect(whole.status).toBe(200);
    expect(whole.headers).toMatchObject({ 'accept-ranges': 'bytes', 'content-type': 'video/x-matroska', 'content-length': String(t.data.length) });
    expect(whole.body.equals(t.data)).toBe(true);

    const range = await call('GET', `/stream/${id}`, undefined, { range: 'bytes=40000-70000' });
    expect(range.status).toBe(206);
    expect(range.headers['content-range']).toBe(`bytes 40000-70000/${t.data.length}`);
    expect(range.body.equals(t.data.subarray(40000, 70001))).toBe(true);

    const head = await call('HEAD', `/stream/${id}`, undefined, { range: 'bytes=-10' });
    expect(head.status).toBe(206);
    expect(head.headers['content-length']).toBe('10');
    expect(head.body.length).toBe(0);
  });

  it('refuses ranges past the end, streams for titles not playing, and bad requests', async () => {
    const id = await playReady();
    const past = await call('GET', `/stream/${id}`, undefined, { range: `bytes=${t.data.length}-` });
    expect(past.status).toBe(416);
    expect(past.headers['content-range']).toBe(`bytes */${t.data.length}`);
    expect((await call('GET', `/stream/${'0'.repeat(40)}`)).status).toBe(404);
    expect((await call('POST', '/api/play', '{not json')).status).toBe(400);
    expect(json(await call('POST', '/api/play', JSON.stringify({ magnet: 'http://x' })))).toEqual({ error: 'not a magnet link' });
    expect((await call('POST', '/api/play', JSON.stringify({}))).status).toBe(400);
    expect((await call('POST', '/api/play', 'x'.repeat(70000))).status).toBe(413);
    expect((await call('GET', '/api/nothing')).status).toBe(404);
  });

  it('passes key presses from a laptop to the screens in development builds, each with when it came', async () => {
    const before = Date.now();
    expect(json(await call('POST', '/api/remote', '13,40,x,-1'))).toEqual({ queued: 2 });
    const keys = JSON.parse((await call('GET', '/api/remote')).body.toString()) as Array<{ code: number; at: number }>;
    expect(keys.map((k) => k.code)).toEqual([13, 40]);
    expect(keys[0]!.at).toBeGreaterThanOrEqual(before);
    // None waiting: the request is held until one comes, then answered at once.
    const held = call('GET', '/api/remote');
    await new Promise((r) => setTimeout(r, 20));
    await call('POST', '/api/remote', '39');
    expect(JSON.parse((await held).body.toString()).map((k: { code: number }) => k.code)).toEqual([39]);
    // Or until it has been held long enough; a newer request replaces one held.
    expect(JSON.parse((await call('GET', '/api/remote?hold=10')).body.toString())).toEqual([]);
    const replaced = call('GET', '/api/remote?hold=5000');
    await new Promise((r) => setTimeout(r, 20));
    const newer = call('GET', '/api/remote?hold=10');
    expect(JSON.parse((await replaced).body.toString())).toEqual([]);
    expect(JSON.parse((await newer).body.toString())).toEqual([]);
    expect(json(await call('POST', '/api/remote', 'x'.repeat(70000)))).toEqual({ queued: 0 });
  });

  it('serves a page to search from a phone or laptop, which sends its words as a laptop search', async () => {
    const page = await call('GET', '/search');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    const html = page.body.toString();
    expect(html).toContain('<input id="q" type="search"');
    expect(html).toContain("fetch('/api/remote', { method: 'POST', body })");
    expect(html).toContain("post('search:' + words)");
    expect((await call('POST', '/search')).status).toBe(404); // the page only
  });

  it('passes a title to open, chosen on the search page, to the screens among the keys', async () => {
    expect(json(await call('POST', '/api/remote', 'open: tt0816692 '))).toEqual({ queued: 1 });
    expect(json(await call('POST', '/api/remote', 'open:'))).toEqual({ queued: 0 });
    expect(JSON.parse((await call('GET', '/api/remote')).body.toString())).toMatchObject([{ code: DEV_OPEN, text: 'tt0816692' }]);
    const held = call('GET', '/api/remote'); // a screen waiting hears of it at once
    await new Promise((r) => setTimeout(r, 20));
    await call('POST', '/api/remote', 'open:kitsu:1');
    expect(JSON.parse((await held).body.toString())).toMatchObject([{ code: DEV_OPEN, text: 'kitsu:1' }]);
  });

  it('takes what the Search tab found from the screens and gives it to search pages, newer ones as they come', async () => {
    const before = JSON.parse((await call('GET', '/api/companion?hold=0')).body.toString()) as { n: number };
    const waiting = call('GET', `/api/companion?after=${before.n}&hold=5000`);
    await new Promise((r) => setTimeout(r, 20));
    const report = { query: 'dune', titles: [{ id: 'tt1', kind: 'movie', name: 'Dune', poster: 'https://p/1' }] };
    expect(json(await call('POST', '/api/companion', JSON.stringify(report)))).toEqual({ n: before.n + 1 });
    expect(JSON.parse((await waiting).body.toString())).toEqual({ n: before.n + 1, ...report });
    expect(JSON.parse((await call('GET', '/api/companion?after=junk&hold=0')).body.toString())).toMatchObject({ query: 'dune' });
    expect(JSON.parse((await call('GET', '/api/companion')).body.toString())).toMatchObject({ query: 'dune' }); // newer than none: at once
    expect((await call('POST', '/api/companion', '{"titles":[]}')).status).toBe(400);
    expect((await call('POST', '/api/companion', 'x'.repeat(70000))).status).toBe(400);
  });

  it('passes a search typed on a laptop to the screens, with its words, among the keys', async () => {
    expect(json(await call('POST', '/api/remote', 'search:  Dune Part Two  '))).toEqual({ queued: 1 });
    expect(json(await call('POST', '/api/remote', 'search:   '))).toEqual({ queued: 0 }); // no words: nothing
    expect(json(await call('POST', '/api/remote', `search:${'a'.repeat(300)}`))).toEqual({ queued: 1 });
    // A form, as an Apple Shortcut sends it (for Siri).
    expect(json(await call('POST', '/api/remote', 'search=the+matrix%20reloaded', { 'Content-Type': 'application/x-www-form-urlencoded' }))).toEqual({ queued: 1 });
    const keys = JSON.parse((await call('GET', '/api/remote')).body.toString()) as Array<{ code: number; text?: string }>;
    expect(keys.map((k) => [k.code, k.text?.length === 100 ? 'a x 100' : k.text])).toEqual([
      [DEV_SEARCH, 'Dune Part Two'],
      [DEV_SEARCH, 'a x 100'],
      [DEV_SEARCH, 'the matrix reloaded'],
    ]);
    // A screen waiting for keys hears of it at once.
    const held = call('GET', '/api/remote');
    await new Promise((r) => setTimeout(r, 20));
    await call('POST', '/api/remote', 'search:blade runner');
    expect(JSON.parse((await held).body.toString())).toMatchObject([{ code: DEV_SEARCH, text: 'blade runner' }]);
  });

  it('keeps the last messages the screens report', async () => {
    for (let i = 0; i < 205; i++) await call('POST', '/api/log', `event ${i}`);
    const log = JSON.parse((await call('GET', '/api/log')).body.toString()) as Array<{ message: string }>;
    expect(log).toHaveLength(200);
    expect(log[199]!.message).toBe('event 204');
    expect((await call('POST', '/api/log', 'x'.repeat(70000))).status).toBe(413);
  });

  it('stops sending when the player hangs up mid-stream', async () => {
    const id = await playReady();
    await new Promise<void>((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path: `/stream/${id}` }, (res) => {
        res.once('data', () => {
          req.destroy();
          resolve();
        });
      });
      req.on('error', () => {});
    });
    expect(json(await call('GET', '/api/status')).phase).toBe('ready'); // the service carries on
  });
});
