import { promises as fs } from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEngine, type Engine, type EngineOptions, type EngineStatus } from './engine';

type Playing = Extract<EngineStatus, { phase: 'finding' | 'ready' | 'failed' }>;
const playing = (e: Engine) => e.status() as Playing;
import { createHashPool, type HashPool } from './hashing/hash-pool';
import { openPieceStore } from './storage/piece-store';
import { makeTorrent, randomData, Seeder } from './torrent/testing/seeder';

const PIECE = 32768;
let pool: HashPool;
let root: string;
let engine: Engine | undefined;
const seeders: Seeder[] = [];

beforeAll(() => {
  pool = createHashPool({ workers: 2 });
});
afterAll(() => pool.close());
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bingeit-engine-'));
});
afterEach(async () => {
  await engine?.stop();
  engine = undefined;
  await Promise.all(seeders.splice(0).map((s) => s.stop()));
  await fs.rm(root, { recursive: true, force: true });
});

async function seeded(files: Array<{ name: string; data: Buffer }>) {
  const t = await makeTorrent(files, PIECE);
  const seeder = new Seeder(t.info, t.data);
  seeders.push(seeder);
  return { ...t, address: await seeder.start() };
}

let clock = 0;
function make(overrides: Partial<EngineOptions> = {}): Engine {
  const announced: string[][] = [];
  engine = createEngine({
    cacheRoot: root,
    titleCacheBytes: 64 * PIECE,
    cacheBudgetBytes: 1 << 30,
    maxAgeMs: 7 * 86_400_000,
    hashPool: pool,
    port: 6881,
    trackers: ['udp://extra.tracker:1337'],
    connect: (address) => net.connect(Number(address.split(':')[1]), '127.0.0.1'),
    discover: (o) => {
      announced.push(o.announce);
      return { on: (_e, cb) => (peerMap[o.infoHash] ?? peers).forEach(cb), destroy: () => {} };
    },
    raceClock: () => clock,
    raceTickMs: 10,
    ...overrides,
  });
  Object.assign(engine, { announced });
  return engine;
}
let peers: string[] = [];
/** Peers per torrent, for races between versions. */
let peerMap: Record<string, string[]> = {};
afterEach(() => {
  peerMap = {};
  clock = 0;
});
const until = async (check: () => boolean) => {
  for (let i = 0; i < 300 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
};

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function untilReady(e: Engine) {
  for (let i = 0; i < 200; i++) {
    const status = e.status();
    if (status.phase === 'ready') return status;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('never ready');
}

describe('createEngine races versions', () => {
  it('opens several versions at once, keeps the best and drops the rest with their cache', async () => {
    const good = await seeded([{ name: 'good.mkv', data: randomData(4 * PIECE, 40) }]);
    const dead = 'd'.repeat(40);
    peerMap = { [good.info.infoHash]: [good.address], [dead]: [] };
    const e = make();
    await e.race([
      { source: { magnet: `magnet:?xt=urn:btih:${dead}` }, bitrateBps: 1000, height: 2160, label: '2160p' },
      { source: { torrent: good.torrent }, bitrateBps: 1000, height: 1080, label: '1080p' },
    ]);
    const racing = e.status() as Extract<EngineStatus, { phase: 'racing' }>;
    expect(racing.phase).toBe('racing');
    expect(racing.candidates.map((c) => c.label)).toEqual(['2160p', '1080p']);
    expect(racing.candidates.map((c) => [c.id, c.neededBps])).toEqual([[dead, 187.5], [good.info.infoHash, 187.5]]); // 1000 bit/s = 125 B/s, x1.5
    await until(() => (e.status() as { candidates?: Array<{ metadata: boolean }> }).candidates?.[1]?.metadata === true);
    clock = 10_000; // the deadline: the 2160p never answered
    await until(() => e.status().phase === 'ready');
    expect(playing(e)).toMatchObject({ phase: 'ready', id: good.info.infoHash, fileIndex: 0 });
    await until(() => playing(e).bufferedBytes === 4 * PIECE);
    expect(await fs.readdir(root)).toEqual([good.info.infoHash]);
  });

  it('says so when nobody shares any version, and a race can be stopped', async () => {
    const e = make();
    peerMap = {};
    peers = [];
    await e.race([{ source: { magnet: `magnet:?xt=urn:btih:${'a'.repeat(40)}` }, bitrateBps: 1, height: 1080, label: 'x' }]);
    clock = 25_000;
    await until(() => e.status().phase === 'failed');
    expect(e.status()).toMatchObject({ phase: 'failed', error: 'Nobody is sharing this title right now. Try again later or pick another version.', raced: ['a'.repeat(40)] });
    await e.race([{ source: { magnet: `magnet:?xt=urn:btih:${'b'.repeat(40)}` }, bitrateBps: 1, height: 1080, label: 'y' }]);
    expect(e.status().phase).toBe('racing');
    await e.stop();
    expect(e.status()).toEqual({ phase: 'idle' });
    await e.race([{ source: { magnet: 'nope' }, bitrateBps: 1, height: 1, label: 'z' }]).catch((error: Error) => expect(error.message).toBe('not a magnet link'));
  });
});

describe('createEngine', () => {
  it('start cleans the cache: titles past the age limit are deleted', async () => {
    await fs.mkdir(path.join(root, 'old'));
    await fs.writeFile(path.join(root, 'old', 'used.json'), JSON.stringify({ lastUsed: 0 }));
    const result = await make().start();
    expect(result.deleted).toEqual(['old']);
  });

  it('races and plays within the low-memory limits, assembling no more than they allow', async () => {
    const good = await seeded([{ name: 'good.mkv', data: randomData(4 * PIECE, 41) }]);
    peerMap = { [good.info.infoHash]: [good.address] };
    // As memoryProfile('low') sets them, scaled to this test's small pieces.
    const memory = { trial: { maxPeers: 2, maxPendingBytes: PIECE }, winner: { maxPeers: 4, maxPendingBytes: 2 * PIECE }, assemblyBytes: 2 * PIECE, minPieces: 2, playheadFirst: true, urgentWaitMs: 1000 };
    const e = make({ memory });
    await e.race([
      { source: { torrent: good.torrent }, bitrateBps: 1000, height: 1080, label: '1080p' },
      { source: { magnet: `magnet:?xt=urn:btih:${'e'.repeat(40)}` }, bitrateBps: 1000, height: 720, label: '720p' },
    ]);
    await until(() => (e.status() as { candidates?: Array<{ metadata: boolean }> }).candidates?.[0]?.metadata === true);
    clock = 10_000;
    await until(() => e.status().phase === 'ready');
    await until(() => playing(e).bufferedBytes === 4 * PIECE);
    expect(playing(e).bufferedBytes).toBe(4 * PIECE);
    // One torrent on its own gets the playing version's limits too.
    peers = [good.address];
    const { id } = await e.play({ torrent: good.torrent, fileIndex: 0 });
    expect(id).toBe(good.info.infoHash);
  });

  it('plays a magnet link: finds peers with the extra trackers, picks the film, streams it', async () => {
    const t = await seeded([{ name: 'sample.mkv', data: randomData(PIECE, 1) }, { name: 'film.mkv', data: randomData(4 * PIECE, 2) }]);
    peers = [t.address];
    const e = make();
    const { id } = await e.play({ magnet: `magnet:?xt=urn:btih:${t.info.infoHash}&tr=udp%3A%2F%2Fown%3A1` });
    expect(id).toBe(t.info.infoHash);
    expect(e.status()).toMatchObject({ phase: 'finding', id });
    const status = await untilReady(e);
    expect(status).toMatchObject({ phase: 'ready', name: 'Test', fileIndex: 1, fileLength: 4 * PIECE });
    // The film starts downloading before anything reads it.
    for (let i = 0; i < 200 && playing(e).bufferedBytes !== 4 * PIECE; i++) await new Promise((r) => setTimeout(r, 10));
    expect(playing(e).bufferedBytes).toBe(4 * PIECE);
    expect(playing(e).cached).toEqual([[0, 1]]);
    expect(playing(e).aheadBytes).toBe(4 * PIECE);
    expect(status.files).toEqual([
      { index: 0, name: 'sample.mkv', length: PIECE },
      { index: 1, name: 'film.mkv', length: 4 * PIECE },
    ]);
    expect((e as unknown as { announced: string[][] }).announced[0]).toEqual(['udp://own:1', 'udp://extra.tracker:1337']);
    const opened = e.open(id);
    expect(opened?.file.name).toBe('film.mkv');
    const data = await readAll(opened!.session.createReadStream(opened!.file));
    expect(data.equals(t.data.subarray(PIECE))).toBe(true);
    expect(playing(e).stats?.verifiedPieces).toBeGreaterThan(0);
  });

  it('frees the other titles when the disk fills up', async () => {
    await fs.mkdir(path.join(root, 'old-title'));
    await fs.writeFile(path.join(root, 'old-title', 'used.json'), JSON.stringify({ lastUsed: Date.now() }));
    const t = await seeded([{ name: 'film.mkv', data: randomData(2 * PIECE, 41) }]);
    peers = [t.address];
    let full = 1;
    const e = make({
      cacheBudgetBytes: 1 << 30,
      openStore: async (o) => {
        const real = await openPieceStore(o);
        return { ...real, write: (p, d) => (full-- > 0 ? Promise.reject(Object.assign(new Error('x'), { code: 'ENOSPC' })) : real.write(p, d)) };
      },
    });
    await e.play({ torrent: t.torrent });
    await until(() => playing(e).bufferedBytes === 2 * PIECE);
    for (let i = 0; i < 100 && (await fs.readdir(root)).length > 1; i++) await new Promise((r) => setTimeout(r, 10));
    expect((await fs.readdir(root)).sort()).toEqual([t.info.infoHash]);
  });

  it('starts fetching where the player is about to seek', async () => {
    const t = await seeded([{ name: 'film.mkv', data: randomData(8 * PIECE, 30) }]);
    peers = [t.address];
    const e = make();
    e.seekHint(0.25, true); // before anything plays: forgotten by the next play
    await e.play({ torrent: t.torrent });
    e.seekHint(0.5, true); // a resume, not ready yet: remembered, and the download starts there
    await untilReady(e);
    for (let i = 0; i < 100 && playing(e).stats?.playhead !== 4; i++) await new Promise((r) => setTimeout(r, 10));
    expect(playing(e).stats?.playhead).toBe(4);
    e.seekHint(0.75);
    expect(playing(e).stats?.playhead).toBe(6);
    e.seekHint(7); // clamped to the end
    expect(playing(e).stats?.playhead).toBe(7);
  });

  it('a seek in the player moves the download, but is not where the next file of the title starts', async () => {
    const t = await seeded([
      { name: 'e1.mkv', data: randomData(4 * PIECE, 31) },
      { name: 'e2.mkv', data: randomData(4 * PIECE, 32) },
    ]);
    peers = [t.address];
    const e = make();
    await e.play({ torrent: t.torrent, fileIndex: 0 });
    await untilReady(e);
    e.seekHint(0.5); // a seek within episode 1
    expect(playing(e).stats?.playhead).toBe(2);
    await e.play({ torrent: t.torrent, fileIndex: 1 }); // episode 2, from its start
    expect(playing(e).stats?.playhead).toBe(4);
    e.seekHint(0.5, true); // a resume of episode 2
    expect(playing(e).stats?.playhead).toBe(6);
    await e.play({ torrent: t.torrent, fileIndex: 0 }); // back to episode 1: its start, the resume forgotten
    expect(playing(e).stats?.playhead).toBe(0);
  });

  it('resuming during a race: every version, and so the winner, starts downloading at the resume point', async () => {
    const good = await seeded([{ name: 'good.mkv', data: randomData(8 * PIECE, 42) }]);
    peerMap = { [good.info.infoHash]: [good.address] };
    const e = make();
    await e.race([
      { source: { torrent: good.torrent }, bitrateBps: 1000, height: 1080, label: '1080p' },
      { source: { magnet: `magnet:?xt=urn:btih:${'f'.repeat(40)}` }, bitrateBps: 1000, height: 720, label: '720p' },
    ]);
    await until(() => (e.status() as { candidates?: Array<{ metadata: boolean }> }).candidates?.[0]?.metadata === true);
    e.seekHint(0.5, true); // the version with metadata moves now; the other would start there once it has it
    clock = 10_000;
    await until(() => e.status().phase === 'ready');
    expect(playing(e).stats?.playhead).toBe(4);
    // A new race starts from the beginning again unless told otherwise.
    await e.race([{ source: { torrent: good.torrent }, bitrateBps: 1000, height: 1080, label: '1080p' }]);
    clock = 20_000;
    await until(() => e.status().phase === 'ready');
    expect(playing(e).stats?.playhead).toBe(0);
  });

  it('keeps the same title when asked to play it again, and closes the old one for a new title', async () => {
    const a = await seeded([{ name: 'a.mp4', data: randomData(2 * PIECE, 3) }]);
    const b = await seeded([{ name: 'b.mp4', data: randomData(2 * PIECE, 4) }]);
    peers = [a.address, b.address];
    const e = make();
    const first = await e.play({ torrent: a.torrent });
    expect(await e.play({ torrent: a.torrent })).toEqual(first);
    await untilReady(e);
    const opened = e.open(first.id);
    expect(opened).toBeDefined();
    await e.play({ torrent: b.torrent });
    expect(e.open(first.id)).toBeUndefined();
    expect(() => opened!.session.createReadStream(opened!.file)).toThrow('session closed');
    expect(playing(e).id).toBe(b.info.infoHash);
    expect((await e.start()).deleted).toEqual([]); // the title playing is never cleaned away
    expect((await fs.readdir(root)).sort()).toEqual([a.info.infoHash, b.info.infoHash].sort());
  });

  it('plays the file asked for, such as one episode of a season pack, and switches file without restarting', async () => {
    const t = await seeded([{ name: 'e01.mkv', data: randomData(2 * PIECE, 6) }, { name: 'e02.mkv', data: randomData(3 * PIECE, 7) }]);
    peers = [t.address];
    const e = make();
    const { id } = await e.play({ torrent: t.torrent, fileIndex: 0 });
    expect((await untilReady(e)).fileIndex).toBe(0);
    await e.play({ torrent: t.torrent, fileIndex: 1 });
    expect(playing(e).fileIndex).toBe(1);
    expect(e.open(id)?.file.name).toBe('e02.mkv');
    await e.play({ torrent: t.torrent, fileIndex: 9 }); // no such file: keep the current one
    expect(playing(e).fileIndex).toBe(1);
  });

  it('remembers the file asked for while metadata is still coming, and falls back to the largest video for a bad index', async () => {
    const t = await seeded([{ name: 'e01.mkv', data: randomData(2 * PIECE, 8) }, { name: 'e02.mkv', data: randomData(3 * PIECE, 9) }]);
    peers = [t.address];
    const e = make();
    await e.play({ magnet: `magnet:?xt=urn:btih:${t.info.infoHash}`, fileIndex: 7 });
    await e.play({ magnet: `magnet:?xt=urn:btih:${t.info.infoHash}`, fileIndex: 0 });
    expect((await untilReady(e)).fileIndex).toBe(0);
    await e.stop();
    await e.play({ magnet: `magnet:?xt=urn:btih:${t.info.infoHash}`, fileIndex: 7 });
    expect((await untilReady(e)).fileIndex).toBe(1);
  });

  it('reports a title with no video file, and stops back to idle', async () => {
    const t = await seeded([{ name: 'notes.txt', data: randomData(PIECE, 5) }]);
    peers = [t.address];
    const e = make();
    const { id } = await e.play({ torrent: t.torrent });
    await untilReady(e);
    expect(playing(e).fileIndex).toBeUndefined();
    expect(e.open(id)).toBeUndefined();
    await e.stop();
    expect(e.status()).toEqual({ phase: 'idle' });
    expect(e.open(id)).toBeUndefined();
  });

  it('reports a title whose metadata never arrives, and rejects what is not a torrent', async () => {
    peers = [];
    const e = make({ discover: undefined });
    await e.play({ magnet: `magnet:?xt=urn:btih:${'c'.repeat(40)}` });
    expect(e.status().phase).toBe('finding');
    await expect(e.play({ magnet: 'http://x' })).rejects.toThrow('not a magnet link');
  });

  it('reports a title that fails to start', async () => {
    const e = make({ discover: () => { throw new Error('no network'); } });
    await e.play({ magnet: `magnet:?xt=urn:btih:${'d'.repeat(40)}` });
    await new Promise((r) => setTimeout(r, 20));
    expect(e.status()).toMatchObject({ phase: 'failed', error: 'no network' });
  });
});
