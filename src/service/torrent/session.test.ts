import { promises as fs } from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import Protocol from 'bittorrent-protocol';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHashPool, type HashPool } from '../hashing/hash-pool';
import type { PieceStore, PieceStoreOptions } from '../storage/piece-store';
import { openPieceStore } from '../storage/piece-store';
import { openSession, type Session, type SessionOptions } from './session';
import { makeTorrent, randomData, Seeder } from './testing/seeder';

const PIECE = 32768; // 2 blocks per piece
let pool: HashPool;
let root: string;
const sessions: Session[] = [];
const seeders: Seeder[] = [];

beforeAll(() => {
  pool = createHashPool({ workers: 2 });
});
afterAll(() => pool.close());
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'bingeit-session-'));
});
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  await Promise.all(seeders.splice(0).map((s) => s.stop()));
  await fs.rm(root, { recursive: true, force: true });
});

const connect = (address: string) => {
  const [host, port] = address.split(':');
  return net.connect(Number(port), host);
};

function open(overrides: Partial<SessionOptions> & Pick<SessionOptions, 'source'>): Session {
  const session = openSession({ cacheRoot: root, cacheBytes: 64 * PIECE, hashPool: pool, connect, port: 6881, ...overrides });
  sessions.push(session);
  return session;
}

async function seed(info: Parameters<typeof makeTorrent> extends never ? never : Awaited<ReturnType<typeof makeTorrent>>, options = {}) {
  const seeder = new Seeder(info.info, info.data, options);
  seeders.push(seeder);
  return seeder.start();
}

/** Peers that accept a connection and never answer: each would hold an attempt until the handshake timeout. */
async function silentPeers(n: number): Promise<Array<{ server: net.Server; address: string; connections(): number }>> {
  return Promise.all(
    Array.from({ length: n }, async () => {
      let count = 0;
      const server = net.createServer(() => void count++);
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return { server, address: `127.0.0.1:${(server.address() as net.AddressInfo).port}`, connections: () => count };
    }),
  );
}

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Compares bytes without asking the test runner to diff megabytes on failure. */
function expectBytes(actual: Buffer, expected: Buffer): void {
  let first = -1;
  for (let i = 0; i < Math.max(actual.length, expected.length); i++) if (actual[i] !== expected[i]) { first = i; break; }
  expect({ length: actual.length, firstDifference: first }).toEqual({ length: expected.length, firstDifference: -1 });
}

/** A peer that accepts the connection and then never speaks, or speaks garbage. */
async function oddPeer(garbage: boolean): Promise<string> {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    if (garbage) socket.write(Buffer.alloc(200, 0x42));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  seeders.push({ stop: () => new Promise<void>((resolve) => server.close(() => resolve())) } as unknown as Seeder);
  server.on('connection', (socket) => sockets.push(socket));
  return `127.0.0.1:${(server.address() as net.AddressInfo).port}`;
}
const sockets: net.Socket[] = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
});

/** A peer that only wants to download from us: records whether we ever unchoke it or send a piece. */
async function leecher(infoHash: string) {
  const seen = { handshake: false, unchoke: 0, pieces: 0 };
  const server = net.createServer((socket) => {
    sockets.push(socket);
    socket.on('error', () => {});
    const wire = new Protocol();
    socket.pipe(wire).pipe(socket);
    wire.on('handshake', () => {
      seen.handshake = true;
      wire.handshake(infoHash, randomData(20, 98).toString('hex'), { dht: false });
      wire.interested();
    });
    wire.on('unchoke', () => {
      seen.unchoke++;
      wire.request(0, 0, 16384, () => {});
    });
    wire.on('piece', () => seen.pieces++);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  seeders.push({ stop: () => new Promise<void>((resolve) => server.close(() => resolve())) } as unknown as Seeder);
  return { address: `127.0.0.1:${(server.address() as net.AddressInfo).port}`, seen };
}

const magnetOf = (infoHash: string) => `magnet:?xt=urn:btih:${infoHash}&dn=Test`;

describe('openSession', () => {
  it('never uploads: a peer that wants our pieces is never unchoked and gets nothing (product rule)', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(4 * PIECE, 35) }], PIECE);
    const session = open({ source: { torrent: t.torrent } });
    session.addPeer(await seed(t));
    expectBytes(await readAll(session.createReadStream((await session.ready()).files[0]!)), t.data);
    const peer = await leecher(t.info.infoHash);
    session.addPeer(peer.address);
    for (let i = 0; i < 50 && !peer.seen.handshake; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 300));
    expect(peer.seen).toEqual({ handshake: true, unchoke: 0, pieces: 0 });
  });

  it('fetches metadata for a magnet link from a peer, then streams the file', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(10 * PIECE + 500, 1) }], PIECE);
    const session = open({ source: { magnet: magnetOf(t.info.infoHash) } });
    expect(session.stats()).toMatchObject({ peers: 0, evictedPieces: 0 });
    session.addPeer(await oddPeer(false)); // still connecting when metadata and pieces arrive
    session.addPeer(await seed(t));
    const info = await session.ready();
    expect(info.files[0]!.name).toBe('film.mp4');
    const file = info.files[0]!;
    expectBytes(await readAll(session.createReadStream(file)), t.data);
    expect(session.stats()).toMatchObject({ verifiedPieces: 11, badPieces: 0, peers: 1 });
  });

  it('streams a byte range of one file in a multi-file torrent', async () => {
    const t = await makeTorrent(
      [{ name: 'a.srt', data: randomData(5000, 2) }, { name: 'film.mkv', data: randomData(6 * PIECE, 3) }],
      PIECE,
    );
    const session = open({ source: { torrent: t.torrent } });
    session.addPeer(await seed(t));
    const info = await session.ready();
    const film = info.files[1]!;
    const range = await readAll(session.createReadStream(film, { start: PIECE - 10, end: 3 * PIECE + 20 }));
    expectBytes(range, t.data.subarray(film.offset + PIECE - 10, film.offset + 3 * PIECE + 21));
  });

  it('throws away a corrupt piece and downloads it again', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(4 * PIECE, 4) }], PIECE);
    const session = open({ source: { torrent: t.torrent } });
    session.addPeer(await seed(t, { corruptOnce: [2] }));
    const info = await session.ready();
    expectBytes(await readAll(session.createReadStream(info.files[0]!)), t.data);
    expect(session.stats().badPieces).toBe(1);
  });

  it('carries on from another peer when one disconnects mid-download', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(8 * PIECE, 5) }], PIECE);
    const session = open({ source: { torrent: t.torrent } });
    session.addPeer(await seed(t, { dieAfterBlocks: 3 }));
    const info = await session.ready();
    const reading = readAll(session.createReadStream(info.files[0]!));
    setTimeout(async () => session.addPeer(await seed(t)), 50);
    expectBytes(await reading, t.data);
  });

  it('plays a film bigger than its cache, evicting what was watched', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(20 * PIECE, 6) }], PIECE);
    const session = open({ source: { torrent: t.torrent }, cacheBytes: 6 * PIECE });
    session.addPeer(await seed(t));
    const info = await session.ready();
    expectBytes(await readAll(session.createReadStream(info.files[0]!)), t.data);
    expect(session.stats().evictedPieces).toBeGreaterThan(10);
    const bin = await fs.stat(path.join(root, t.info.infoHash, 'pieces.bin'));
    expect(bin.size).toBeLessThanOrEqual(6 * PIECE);
  });

  it('resumes from the cache with no peers: metadata and verified pieces survive a restart', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(4 * PIECE, 7) }], PIECE);
    const first = open({ source: { magnet: magnetOf(t.info.infoHash) } });
    first.addPeer(await seed(t));
    const info = await first.ready();
    await readAll(first.createReadStream(info.files[0]!));
    await first.close();
    await Promise.all(seeders.splice(0).map((s) => s.stop()));

    const second = open({ source: { magnet: magnetOf(t.info.infoHash) } });
    second.addPeer(await seed(t)); // handshakes while the cache is re-checked: told what we have
    const again = await second.ready();
    expectBytes(await readAll(second.createReadStream(again.files[0]!)), t.data);
    expect(second.stats().verifiedPieces).toBe(4); // re-checked on open
  });

  it('drops a cached piece that fails its re-check on open', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(4 * PIECE, 8) }], PIECE);
    const first = open({ source: { torrent: t.torrent } });
    first.addPeer(await seed(t));
    await readAll(first.createReadStream((await first.ready()).files[0]!));
    await first.close();
    const bin = path.join(root, t.info.infoHash, 'pieces.bin');
    const bytes = await fs.readFile(bin);
    bytes[5] = bytes[5]! ^ 1; // whichever piece sits in slot 0 is now bad
    await fs.writeFile(bin, bytes);
    const second = open({ source: { torrent: t.torrent } });
    await second.ready();
    expect(second.stats()).toMatchObject({ verifiedPieces: 3, badPieces: 1 });
  });

  it('ignores a peer that answers for a different torrent', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(2 * PIECE, 9) }], PIECE);
    const session = open({ source: { torrent: t.torrent } });
    session.addPeer(await seed(t, { wrongInfoHash: true }));
    await session.ready();
    await new Promise((r) => setTimeout(r, 100));
    expect(session.stats().peers).toBe(0);
  });

  it('adds each discovered peer once, and a peer that cannot be reached is dropped', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(2 * PIECE, 10) }], PIECE);
    const found: Array<(address: string) => void> = [];
    let destroyed = false;
    const session = open({
      source: { torrent: t.torrent },
      discover: (o) => {
        expect(o).toMatchObject({ infoHash: t.info.infoHash, port: 6881 });
        return { on: (_e, cb) => found.push(cb), destroy: () => (destroyed = true) };
      },
    });
    await session.ready();
    const address = await seed(t);
    found[0]!('127.0.0.1:1'); // refused
    found[0]!(address);
    found[0]!(address);
    expectBytes(await readAll(session.createReadStream((await session.ready()).files[0]!)), t.data);
    expect(session.stats()).toMatchObject({ peers: 1, discovered: 2 });
    await session.close();
    expect(destroyed).toBe(true);
  });

  it('close ends waiting reads with an error and is idempotent', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(2 * PIECE, 11) }], PIECE);
    const session = open({ source: { torrent: t.torrent } });
    const info = await session.ready();
    const reading = readAll(session.createReadStream(info.files[0]!, { start: 0, end: 0 }));
    const waiting = expect(reading).rejects.toThrow('session closed');
    await new Promise((r) => setTimeout(r, 20)); // the read is now waiting for its piece
    const failed = expect(readAll(session.createReadStream(info.files[0]!))).rejects.toThrow('session closed');
    await session.close();
    await session.close();
    await failed;
    await waiting;
    expect(() => session.createReadStream(info.files[0]!)).toThrow('session closed');
    session.addPeer('127.0.0.1:2'); // ignored after close
  });

  it('shrinks its cache and tells the engine when the disk is full, then carries on', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(4 * PIECE, 33) }], PIECE);
    let full = 1;
    let shrunk = 0;
    const tight = async (o: PieceStoreOptions): Promise<PieceStore> => {
      const real = await openPieceStore(o);
      return {
        ...real,
        write: (piece, data) => (full-- > 0 ? Promise.reject(Object.assign(new Error('no space'), { code: 'ENOSPC' })) : real.write(piece, data)),
        shrink: async (min) => {
          shrunk++;
          await real.shrink(min);
        },
      };
    };
    let told = 0;
    const session = open({ source: { torrent: t.torrent }, openStore: tight, onDiskFull: () => told++ });
    session.addPeer(await seed(t));
    expectBytes(await readAll(session.createReadStream((await session.ready()).files[0]!)), t.data);
    expect({ shrunk, told }).toEqual({ shrunk: 1, told: 1 });
  });

  it('shrinks quietly when nobody is listening for a full disk', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(2 * PIECE, 34) }], PIECE);
    let full = 1;
    const tight = async (o: PieceStoreOptions): Promise<PieceStore> => {
      const real = await openPieceStore(o);
      return { ...real, write: (p, d) => (full-- > 0 ? Promise.reject(Object.assign(new Error('x'), { code: 'ENOSPC' })) : real.write(p, d)) };
    };
    const session = open({ source: { torrent: t.torrent }, openStore: tight });
    session.addPeer(await seed(t));
    expectBytes(await readAll(session.createReadStream((await session.ready()).files[0]!)), t.data);
  });

  it('asks a fast peer for blocks a slow peer is still holding, and cancels the slow copy', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(3 * PIECE, 15) }], PIECE);
    const session = open({ source: { torrent: t.torrent }, stuckAfterMs: 100 });
    const slow = new Seeder(t.info, t.data, { delayMs: 400 });
    seeders.push(slow);
    session.addPeer(await slow.start());
    const info = await session.ready();
    const reading = readAll(session.createReadStream(info.files[0]!));
    await new Promise((r) => setTimeout(r, 50));
    const fast = new Seeder(t.info, t.data);
    seeders.push(fast);
    session.addPeer(await fast.start());
    const started = Date.now();
    expectBytes(await reading, t.data);
    expect(Date.now() - started).toBeLessThan(400);
    expect(fast.served.length).toBeGreaterThan(0);
  });

  it('rescues a stuck block anywhere in the start-up buffer, not only in its first pieces', async () => {
    // Measured on the TV: one piece in the first 8 MiB, held by a slow peer, kept playback waiting 20 s
    // (the request timeout) while the rest downloaded at 2 MB/s.
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(6 * PIECE, 16) }], PIECE);
    const session = open({ source: { torrent: t.torrent }, stuckAfterMs: 100 });
    const slow = new Seeder(t.info, t.data, { delayMs: 3000 });
    seeders.push(slow);
    session.addPeer(await slow.start());
    const info = await session.ready();
    const reading = readAll(session.createReadStream(info.files[0]!));
    await new Promise((r) => setTimeout(r, 50));
    const fast = new Seeder(t.info, t.data);
    seeders.push(fast);
    session.addPeer(await fast.start());
    const started = Date.now();
    expectBytes(await reading, t.data);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('downloads nothing until something reads, and takes pieces a peer announces later', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(3 * PIECE, 12) }], PIECE);
    const session = open({ source: { torrent: t.torrent } });
    const address = await seed(t, { lateHave: [1] });
    session.addPeer(address);
    const info = await session.ready();
    await new Promise((r) => setTimeout(r, 60));
    expect(session.stats().downloadedBytes).toBe(0);
    expectBytes(await readAll(session.createReadStream(info.files[0]!)), t.data);
  });

  it('keeps trying discovered peers as earlier ones fail, beyond the connection limit', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(2 * PIECE, 16) }], PIECE);
    const session = open({ source: { torrent: t.torrent }, maxPeers: 1 });
    session.addPeer('127.0.0.1:1'); // refused
    session.addPeer('127.0.0.1:1'); // already known: ignored
    session.addPeer(await seed(t));
    const info = await session.ready();
    expectBytes(await readAll(session.createReadStream(info.files[0]!)), t.data);
  });

  it('gives up on a peer that connects but never completes the handshake', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(2 * PIECE, 17) }], PIECE);
    const session = open({ source: { torrent: t.torrent }, maxPeers: 1, handshakeTimeoutMs: 50 });
    session.addPeer(await oddPeer(false));
    session.addPeer(await seed(t));
    const info = await session.ready();
    expectBytes(await readAll(session.createReadStream(info.files[0]!)), t.data);
  });

  it('learns about more peers from connected ones (peer exchange)', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(2 * PIECE, 18) }], PIECE);
    const holder = await seed(t);
    const empty = await seed(t, { missing: [0, 1], pexPeers: [holder] });
    const session = open({ source: { torrent: t.torrent } });
    session.addPeer(empty);
    const info = await session.ready();
    expectBytes(await readAll(session.createReadStream(info.files[0]!)), t.data);
    expect(session.stats().discovered).toBe(2);
  });

  it('starts fetching the start of a file before anything reads, and reports how much is buffered', async () => {
    const t = await makeTorrent([{ name: 'a.srt', data: randomData(1000, 19) }, { name: 'film.mkv', data: randomData(3 * PIECE, 20) }], PIECE);
    const session = open({ source: { torrent: t.torrent } });
    const info = await session.ready();
    const film = info.files[1]!;
    expect(session.buffered(film)).toBe(0);
    session.prefetch(film);
    session.addPeer(await seed(t));
    for (let i = 0; i < 200 && session.buffered(film) < film.length; i++) await new Promise((r) => setTimeout(r, 10));
    expect(session.buffered(film)).toBe(film.length);
  });

  it('waits for slow disk writes instead of piling finished pieces up in RAM', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(12 * PIECE, 21) }], PIECE);
    let writing = 0;
    let most = 0;
    const slow = async (o: PieceStoreOptions): Promise<PieceStore> => {
      const real = await openPieceStore(o);
      return {
        ...real,
        async write(piece, data) {
          most = Math.max(most, ++writing);
          await new Promise((r) => setTimeout(r, 20));
          await real.write(piece, data);
          writing--;
        },
      };
    };
    const session = open({ source: { torrent: t.torrent }, openStore: slow, maxPendingBytes: 2 * PIECE });
    session.addPeer(await seed(t));
    const info = await session.ready();
    expectBytes(await readAll(session.createReadStream(info.files[0]!)), t.data);
    expect(most).toBeLessThanOrEqual(2);
  });

  it('measures download speed over the last five seconds', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(5 * PIECE, 22) }], PIECE);
    let clock = 1_000_000;
    const session = open({ source: { torrent: t.torrent }, now: () => clock });
    session.addPeer(await seed(t));
    const info = await session.ready();
    await readAll(session.createReadStream(info.files[0]!));
    expect(session.stats().downloadBps).toBe(Math.round((5 * PIECE) / 5));
    clock += 6000;
    expect(session.stats().downloadBps).toBe(0);
  });

  it('drops a peer that stops answering without disconnecting, so its blocks go to others', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(6 * PIECE, 23) }], PIECE);
    // One connection at a time: the good peer only gets in once the silent one is dropped.
    const session = open({ source: { torrent: t.torrent }, requestTimeoutMs: 100, maxPeers: 1 });
    session.addPeer(await seed(t, { stallAfterBlocks: 2 }));
    session.addPeer(await seed(t));
    const info = await session.ready();
    expectBytes(await readAll(session.createReadStream(info.files[0]!)), t.data);
  });

  it('always starts the pieces the player needs next, even with RAM full of stalled pieces elsewhere', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(8 * PIECE, 24) }], PIECE);
    const session = open({ source: { torrent: t.torrent }, maxPendingBytes: 2 * PIECE });
    const info = await session.ready();
    const film = info.files[0]!;
    session.addPeer(await seed(t, { stallAfterBlocks: 0 })); // takes pieces 0 and 1, never answers
    session.prefetch(film);
    await new Promise((r) => setTimeout(r, 50));
    session.addPeer(await seed(t));
    const tail = await readAll(session.createReadStream(film, { start: 5 * PIECE }));
    expectBytes(tail, t.data.subarray(5 * PIECE));
  });

  it('keeps downloading ahead while the player reads cached pieces, dropping pieces it moved past', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(10 * PIECE, 25) }], PIECE);
    // A first run caches pieces 3 and 4.
    const first = open({ source: { torrent: t.torrent } });
    first.addPeer(await seed(t, { missing: [0, 1, 2, 5, 6, 7, 8, 9] }));
    const film = (await first.ready()).files[0]!;
    await readAll(first.createReadStream(film, { start: 3 * PIECE, end: 5 * PIECE - 1 }));
    await first.close();
    await Promise.all(seeders.splice(0).map((s) => s.stop()));
    // Now a stalled peer holds pieces 0 and 1, filling the RAM budget, and the player reads from piece 3.
    const session = open({ source: { torrent: t.torrent }, maxPendingBytes: 2 * PIECE });
    await session.ready();
    session.addPeer(await seed(t, { stallAfterBlocks: 0 }));
    session.prefetch(film);
    await new Promise((r) => setTimeout(r, 50));
    session.addPeer(await seed(t));
    const stream = session.createReadStream(film, { start: 3 * PIECE });
    await new Promise<void>((resolve) => stream.once('data', () => resolve())); // piece 3, from the cache
    stream.pause();
    for (let i = 0; i < 100 && session.stats().downloadedBytes < 2 * PIECE; i++) await new Promise((r) => setTimeout(r, 10));
    expect(session.stats().downloadedBytes).toBeGreaterThanOrEqual(2 * PIECE); // pieces 5 and on keep coming
    stream.destroy();
  });

  it('reports the cached parts of a file and how much is ready ahead of the player', async () => {
    const t = await makeTorrent([{ name: 'a.srt', data: randomData(1000, 26) }, { name: 'film.mkv', data: randomData(6 * PIECE, 27) }], PIECE);
    const session = open({ source: { torrent: t.torrent } });
    session.addPeer(await seed(t, { missing: [3] }));
    const film = (await session.ready()).files[1]!;
    expect(session.cachedRanges(film)).toEqual([]);
    expect(session.readyAhead(film)).toBe(0);
    session.prefetch(film); // the player is at the start
    // Wait for every piece there is (7 in the torrent, piece 3 missing), not just for two ranges to appear: under load
    // the first two can show before the rest arrive.
    for (let i = 0; i < 300 && session.stats().verifiedPieces < 6; i++) await new Promise((r) => setTimeout(r, 10));
    const pieceEnd = (p: number) => (p + 1) * PIECE - 1000;
    // pieces 0-2 and 4-6 of the torrent; piece 3 is missing
    expect(session.cachedRanges(film)).toEqual([
      [0, pieceEnd(2)],
      [pieceEnd(3), 6 * PIECE],
    ]);
    expect(session.readyAhead(film)).toBe(pieceEnd(2));
    // Reading on, the player reaches the missing piece and waits: nothing is ready ahead of it.
    const stream = session.createReadStream(film);
    for (let i = 0; i < 200 && session.stats().playhead !== 3; i++) await new Promise((r) => setTimeout(r, 10));
    stream.resume();
    for (let i = 0; i < 200 && session.stats().playhead !== 3; i++) await new Promise((r) => setTimeout(r, 10));
    expect(session.readyAhead(film)).toBe(0);
    stream.destroy();
  });

  it('a seek: fetches the end of a file first (the index seeking needs), then from the seek target onward', async () => {
    const t = await makeTorrent([{ name: 'film.mkv', data: randomData(10 * PIECE, 28) }], PIECE);
    const session = open({ source: { torrent: t.torrent }, maxPendingBytes: PIECE });
    const film = (await session.ready()).files[0]!;
    const seeder = new Seeder(t.info, t.data);
    seeders.push(seeder);
    session.prefetch(film, 6 * PIECE + 100);
    session.addPeer(await seeder.start());
    for (let i = 0; i < 200 && session.stats().verifiedPieces < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(seeder.served.slice(0, 2)).toEqual([9, 9]); // the player has read the header already: the index first
    expect(seeder.served.slice(2, 4)).toEqual([6, 6]); // then the seek target, not the header again
  });

  it('a resume: fetches the header and the index first, then from the resume point onward', async () => {
    const t = await makeTorrent([{ name: 'film.mkv', data: randomData(10 * PIECE, 28) }], PIECE);
    const session = open({ source: { torrent: t.torrent }, maxPendingBytes: PIECE });
    const film = (await session.ready()).files[0]!;
    const seeder = new Seeder(t.info, t.data);
    seeders.push(seeder);
    session.prefetch(film, 6 * PIECE + 100, true);
    session.addPeer(await seeder.start());
    for (let i = 0; i < 200 && session.stats().verifiedPieces < 4; i++) await new Promise((r) => setTimeout(r, 10));
    expect(seeder.served.slice(0, 2)).toEqual([0, 0]); // starting mid-file: the header the player reads first
    expect(seeder.served.slice(2, 4)).toEqual([9, 9]); // then the last piece (the index seeking needs)
    expect(seeder.served.slice(4, 6)).toEqual([6, 6]); // then the seek target
    expect(session.stats().playhead).toBe(6);
    session.prefetch(film, -5); // a target before the start: the start
    expect(session.stats().playhead).toBe(0);
  });

  it('on a slow TV: the playhead piece first, the file\'s last piece beside it, two at once whatever the budget', async () => {
    const t = await makeTorrent([{ name: 'film.mkv', data: randomData(10 * PIECE, 29) }], PIECE);
    // A budget smaller than one piece, as with 16 MiB pieces against the low profile's 10 MiB.
    const session = open({ source: { torrent: t.torrent }, maxPendingBytes: 1, minPieces: 2, playheadFirst: true, urgentWaitMs: 1000 });
    const film = (await session.ready()).files[0]!;
    const seeder = new Seeder(t.info, t.data);
    seeders.push(seeder);
    session.prefetch(film, 6 * PIECE + 100, true);
    session.addPeer(await seeder.start());
    for (let i = 0; i < 200 && session.stats().verifiedPieces < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(seeder.served[0]).toBe(6); // the seek target leads
    expect(new Set(seeder.served.slice(0, 4))).toEqual(new Set([6, 0])); // the header builds alongside it, the index next
  });

  it('with its own budget for connection attempts, dead addresses do not hold up a live peer', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(4 * PIECE, 33) }], PIECE);
    const silent = await silentPeers(3);
    try {
      // One peer may be connected, four attempts may be in flight: the live one is tried beside the dead ones.
      const session = open({ source: { torrent: t.torrent }, maxPeers: 1, maxConnecting: 4, handshakeTimeoutMs: 60_000 });
      for (const s of silent) session.addPeer(s.address);
      session.addPeer(await seed(t));
      const film = (await session.ready()).files[0]!;
      expectBytes(await readAll(session.createReadStream(film)), t.data); // well within the test's 5 s, not 60
    } finally {
      for (const s of silent) s.server.close();
    }
  });

  it('newest first: after a dead address times out, the address heard of last is tried before older ones', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(2 * PIECE, 35) }], PIECE);
    const [first, older] = await silentPeers(2);
    try {
      const session = open({ source: { torrent: t.torrent }, maxPeers: 1, maxConnecting: 1, newestFirst: true, handshakeTimeoutMs: 200 });
      session.addPeer(first!.address); // tried at once, and holds the one attempt for 200 ms
      session.addPeer(older!.address);
      session.addPeer(await seed(t)); // heard of last
      const film = (await session.ready()).files[0]!;
      expectBytes(await readAll(session.createReadStream(film)), t.data);
      expect(older!.connections()).toBe(0);
    } finally {
      first!.server.close();
      older!.server.close();
    }
  });

  it('with its own budget for attempts, never holds more peers than its limit, however many answer at once', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(4 * PIECE, 36) }], PIECE);
    // Four attempts at a time for one place: the low profile's trial versions run 20 for 10.
    const session = open({ source: { torrent: t.torrent }, maxPeers: 1, maxConnecting: 4 });
    for (let i = 0; i < 4; i++) session.addPeer(await seed(t));
    const film = (await session.ready()).files[0]!;
    let most = 0;
    for (let i = 0; i < 30; i++) {
      most = Math.max(most, session.stats().peers);
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(most).toBe(1);
    expectBytes(await readAll(session.createReadStream(film)), t.data); // the one kept serves the film
  });

  it('frees an attempt slot once a peer has answered, so the next address is tried', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(2 * PIECE, 34) }], PIECE);
    const session = open({ source: { torrent: t.torrent }, maxPeers: 2, maxConnecting: 1 });
    session.addPeer(await seed(t));
    session.addPeer(await seed(t));
    await session.ready();
    for (let i = 0; i < 200 && session.stats().peers < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(session.stats().peers).toBe(2);
  });

  it('raises its limits when told, e.g. after winning the start-up race', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(4 * PIECE, 31) }], PIECE);
    const session = open({ source: { torrent: t.torrent }, maxPeers: 1, maxPendingBytes: PIECE });
    session.addPeer(await seed(t, { stallAfterBlocks: 0 }));
    const good = await seed(t);
    session.addPeer(good); // waits: one connection at a time
    const film = (await session.ready()).files[0]!;
    await new Promise((r) => setTimeout(r, 30));
    expect(session.stats().peers).toBe(1);
    session.setLimits({ maxPeers: 5 });
    session.setLimits({ maxPendingBytes: 4 * PIECE });
    expectBytes(await readAll(session.createReadStream(film)), t.data);
  });

  it('discard closes and deletes its cache folder, also before metadata arrived', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(2 * PIECE, 32) }], PIECE);
    const session = open({ source: { torrent: t.torrent } });
    session.addPeer(await seed(t));
    await readAll(session.createReadStream((await session.ready()).files[0]!));
    await session.discard();
    await expect(fs.stat(path.join(root, t.info.infoHash))).rejects.toMatchObject({ code: 'ENOENT' });
    const early = open({ source: { magnet: magnetOf('e'.repeat(40)) } });
    await early.discard();
  });

  it('drops a peer that sends garbage', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(PIECE, 13) }], PIECE);
    const session = open({ source: { torrent: t.torrent } });
    session.addPeer(await oddPeer(true));
    await session.ready();
    await new Promise((r) => setTimeout(r, 60));
    expect(session.stats().peers).toBe(0);
  });

  it('fetches a piece again when the cache fails to store it', async () => {
    const t = await makeTorrent([{ name: 'film.mp4', data: randomData(2 * PIECE, 14) }], PIECE);
    let failures = 1;
    const flaky = async (o: PieceStoreOptions): Promise<PieceStore> => {
      const real = await openPieceStore(o);
      return {
        ...real,
        write: (piece, data) => (failures-- > 0 ? Promise.reject(new Error('disk full')) : real.write(piece, data)),
      };
    };
    const session = open({ source: { torrent: t.torrent }, openStore: flaky });
    session.addPeer(await seed(t));
    const info = await session.ready();
    expectBytes(await readAll(session.createReadStream(info.files[0]!)), t.data);
    expect(session.stats().errors).toBe(1);
  });

  it('rejects ready() for a source that is not a torrent', async () => {
    const session = open({ source: { magnet: 'nope' } });
    await expect(session.ready()).rejects.toThrow('not a magnet link');
  });
});
