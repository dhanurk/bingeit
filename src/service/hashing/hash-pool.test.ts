import { createHash } from 'crypto';
import { EventEmitter } from 'events';
import { afterEach, describe, expect, it } from 'vitest';
import { createHashPool, type HashPool, type WorkerLike } from './hash-pool';
import { hashWorker, sha1Matches } from './hash-worker';

const sha1 = (data: Uint8Array) => createHash('sha1').update(data).digest();
const piece = (n: number, size = 16384) => Buffer.alloc(size, n);

/** An in-process stand-in for a worker thread that runs the real worker code. */
class FakeWorker extends EventEmitter implements WorkerLike {
  readonly parent = new EventEmitter();
  posted = 0;
  hold = false;
  held: unknown[] = [];
  terminated = false;
  constructor(arena: SharedArrayBuffer, hasher: typeof createHash = createHash) {
    super();
    hashWorker({ on: (e, cb) => this.parent.on(e, cb), postMessage: (m) => setImmediate(() => this.emit('message', m)) }, hasher, arena);
  }
  postMessage(message: unknown): void {
    this.posted++;
    if (this.hold) this.held.push(message);
    else setImmediate(() => this.parent.emit('message', message));
  }
  release(): void {
    this.hold = false;
    for (const m of this.held.splice(0)) this.parent.emit('message', m);
  }
  terminate(): Promise<number> {
    this.terminated = true;
    return Promise.resolve(0);
  }
  crash(): void {
    this.emit('error', new Error('boom'));
    this.emit('exit', 1);
  }
}

let pool: HashPool | undefined;
afterEach(async () => {
  await pool?.close();
  pool = undefined;
});

describe('sha1Matches', () => {
  it('compares the SHA-1 of the data with a 20-byte digest', () => {
    expect(sha1Matches(createHash, piece(1), sha1(piece(1)))).toBe(true);
    expect(sha1Matches(createHash, piece(1), sha1(piece(2)))).toBe(false);
  });

  it('never matches a digest of the wrong length', () => {
    expect(sha1Matches(createHash, piece(1), sha1(piece(1)).subarray(0, 19))).toBe(false);
  });
});

describe('createHashPool with real worker threads', () => {
  it('verifies pieces off the main thread and spreads them over the workers', async () => {
    pool = createHashPool({ workers: 4 });
    const pieces = Array.from({ length: 64 }, (_, i) => piece(i));
    const verdicts = await Promise.all(pieces.map((p, i) => pool!.verify(p, sha1(i === 7 ? piece(99) : p))));
    expect(verdicts.filter((v) => !v)).toHaveLength(1);
    expect(verdicts[7]).toBe(false);
    const stats = pool.stats();
    expect(stats.verified).toBe(64);
    expect(stats.perWorker.filter((n) => n > 0).length).toBeGreaterThan(1);
    expect(stats.inline).toBe(0);
  });
});

describe('createHashPool scheduling and failures', () => {
  it('rejects a worker count outside 0-16', () => {
    expect(() => createHashPool({ workers: -1 })).toThrow('workers must be an integer from 0 to 16');
    expect(() => createHashPool({ workers: 17 })).toThrow('workers must be an integer from 0 to 16');
    expect(() => createHashPool({ workers: 2.5 })).toThrow();
  });

  it('with no workers hashes every piece on the main thread and starts no thread', async () => {
    let spawned = 0;
    pool = createHashPool({ workers: 0, spawn: (a) => (spawned++, new FakeWorker(a)) });
    await expect(pool.verify(piece(1), sha1(piece(1)))).resolves.toBe(true);
    await expect(pool.verify(piece(2), sha1(piece(1)))).resolves.toBe(false);
    expect(spawned).toBe(0);
    expect(pool.stats()).toMatchObject({ workers: 0, verified: 2, inline: 2 });
  });

  it('keeps at most two pieces in flight per worker and queues the rest', async () => {
    const fakes: FakeWorker[] = [];
    pool = createHashPool({ workers: 2, spawn: (a) => { const w = new FakeWorker(a); w.hold = true; fakes.push(w); return w; } });
    const jobs = Array.from({ length: 6 }, (_, i) => pool!.verify(piece(i), sha1(piece(i))));
    expect(fakes.map((f) => f.posted)).toEqual([2, 2]);
    expect(pool.stats().queued).toBe(2);
    fakes.forEach((f) => f.release());
    expect(await Promise.all(jobs)).toEqual([true, true, true, true, true, true]);
  });

  it('re-runs the pieces of a crashed worker on its replacement', async () => {
    const fakes: FakeWorker[] = [];
    pool = createHashPool({ workers: 1, spawn: (a) => { const w = new FakeWorker(a); fakes.push(w); return w; } });
    fakes[0]!.hold = true;
    const job = pool.verify(piece(3), sha1(piece(3)));
    fakes[0]!.crash();
    expect(await job).toBe(true);
    expect(fakes).toHaveLength(2);
    expect(pool.stats().restarts).toBe(1);
  });

  it('hashes on the main thread once workers keep crashing', async () => {
    const fakes: FakeWorker[] = [];
    pool = createHashPool({ workers: 1, maxRestarts: 1, spawn: (a) => { const w = new FakeWorker(a); w.hold = true; fakes.push(w); return w; } });
    const job = pool.verify(piece(4), sha1(piece(4)));
    fakes[0]!.crash();
    fakes[1]!.crash();
    expect(await job).toBe(true);
    expect(await pool.verify(piece(5), sha1(piece(6)))).toBe(false);
    expect(pool.stats()).toMatchObject({ workers: 0, restarts: 1, inline: 2 });
  });

  it('falls back to the main thread when a worker cannot even be created', async () => {
    pool = createHashPool({ workers: 2, spawn: () => { throw new Error('no threads'); } });
    expect(await pool.verify(piece(1), sha1(piece(1)))).toBe(true);
    expect(pool.stats()).toMatchObject({ workers: 0, inline: 1 });
  });

  it('rejects the piece a worker failed to hash, and keeps going', async () => {
    let fail = true;
    const flaky = ((algorithm: string) => {
      if (fail) throw new Error('digest unavailable');
      return createHash(algorithm);
    }) as typeof createHash;
    pool = createHashPool({ workers: 1, spawn: (a) => new FakeWorker(a, flaky) });
    await expect(pool.verify(piece(1), sha1(piece(1)))).rejects.toThrow('hash worker failed: Error: digest unavailable');
    fail = false;
    expect(await pool.verify(piece(1), sha1(piece(1)))).toBe(true);
  });

  it('waits for room in the shared arena, and checks a piece too big for it on the main thread', async () => {
    const fakes: FakeWorker[] = [];
    pool = createHashPool({ workers: 2, arenaBytes: 40000, spawn: (a) => { const w = new FakeWorker(a); w.hold = true; fakes.push(w); return w; } });
    const a = pool.verify(piece(1), sha1(piece(1)));
    const b = pool.verify(piece(2), sha1(piece(2)));
    const c = pool.verify(piece(3), sha1(piece(3))); // no room until one finishes
    expect(fakes.map((f) => f.posted)).toEqual([1, 1]);
    expect(pool.stats().queued).toBe(1);
    fakes[0]!.release();
    expect(await a).toBe(true);
    fakes.forEach((f) => { f.hold = false; f.release(); });
    expect(await Promise.all([b, c])).toEqual([true, true]);
    expect(await pool.verify(piece(4, 50000), sha1(piece(4, 50000)))).toBe(true);
    expect(pool.stats().inline).toBe(1);
  });

  it('rejects input that is not bytes', async () => {
    pool = createHashPool({ workers: 1, spawn: (a) => new FakeWorker(a) });
    await expect(pool.verify('abc' as unknown as Uint8Array, sha1(piece(1)))).rejects.toThrow('pieces and digests must be Uint8Arrays');
    await expect(pool.verify(piece(1), null as unknown as Uint8Array)).rejects.toThrow(TypeError);
  });

  it('ignores replies it is not waiting for', async () => {
    let fake!: FakeWorker;
    pool = createHashPool({ workers: 1, spawn: (a) => (fake = new FakeWorker(a)) });
    fake.emit('message', { id: 12345, ok: true });
    fake.emit('message', null);
    expect(await pool.verify(piece(1), sha1(piece(1)))).toBe(true);
  });

  it('close rejects waiting pieces, terminates workers, and is idempotent', async () => {
    let fake!: FakeWorker;
    pool = createHashPool({ workers: 1, spawn: (a) => { fake = new FakeWorker(a); fake.hold = true; return fake; } });
    const inFlight = pool.verify(piece(1), sha1(piece(1)));
    const second = pool.verify(piece(2), sha1(piece(2)));
    const queued = pool.verify(piece(3), sha1(piece(3)));
    await pool.close();
    await pool.close();
    await expect(inFlight).rejects.toThrow('hash pool closed');
    await expect(second).rejects.toThrow('hash pool closed');
    await expect(queued).rejects.toThrow('hash pool closed');
    expect(fake.terminated).toBe(true);
    fake.emit('exit', 1); // the exit that follows terminate() is not a crash
    expect(pool.stats().restarts).toBe(0);
    await expect(pool.verify(piece(1), sha1(piece(1)))).rejects.toThrow('hash pool closed');
  });
});
