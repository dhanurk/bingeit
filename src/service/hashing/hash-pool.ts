// Verifies torrent pieces with the built-in SHA-1 (OpenSSL) in worker threads,
// so the main thread, which feeds the video, stays free. Measured on the TV:
// 4 threads check 3-4x faster than one core (docs/tv-runtime.md).
//
// Pieces reach the workers through one SharedArrayBuffer allocated at start:
// each piece is copied into a free range of it and checked in place. Handing
// each piece over as its own buffer made the TV's service grow until the TV
// killed it, as workers held on to the buffers between garbage collections.
import { createHash } from 'crypto';
import { Worker } from 'worker_threads';
import { RangeAllocator } from './arena';
import { hashWorker, sha1Matches, type HashJob, type HashReply } from './hash-worker';

export interface WorkerLike {
  postMessage(message: unknown): void;
  on(event: 'message' | 'error' | 'exit', listener: (...args: any[]) => void): unknown;
  terminate(): Promise<number>;
}

export interface HashPoolOptions {
  /** Worker threads; 0 hashes every piece on the main thread and allocates no arena (a TV short of memory). */
  workers: number;
  /** The shared arena; a piece larger than this is checked on the main thread. */
  arenaBytes?: number;
  /** How many crashed workers may be replaced before hashing moves to the main thread. */
  maxRestarts?: number;
  spawn?: (arena: SharedArrayBuffer) => WorkerLike;
}

export interface HashPoolStats {
  workers: number;
  queued: number;
  verified: number;
  /** Pieces hashed on the main thread because no worker was left or the piece did not fit. */
  inline: number;
  restarts: number;
  perWorker: number[];
}

export interface HashPool {
  verify(data: Uint8Array, expected: Uint8Array): Promise<boolean>;
  stats(): HashPoolStats;
  close(): Promise<void>;
}

const IN_FLIGHT_PER_WORKER = 2;
const ARENA_BYTES = 24 * 1048576;

const WORKER_SOURCE = `(${hashWorker.toString()})(require('worker_threads').parentPort, require('crypto').createHash, require('worker_threads').workerData.arena);`;

// On Node 12.16 a heap too small for start-up aborts the whole service, so
// never lower these; they only cap a runaway worker.
const spawnThread = (arena: SharedArrayBuffer): WorkerLike =>
  new Worker(WORKER_SOURCE, { eval: true, workerData: { arena }, resourceLimits: { maxOldGenerationSizeMb: 24, maxYoungGenerationSizeMb: 4 } });

interface Job {
  id: number;
  data: Uint8Array;
  expected: Uint8Array;
  resolve(ok: boolean): void;
  reject(error: Error): void;
  /** Where its bytes sit in the arena while a worker has it. */
  offset?: number;
}

interface Slot {
  index: number;
  worker: WorkerLike;
  inFlight: Map<number, Job>;
}

export function createHashPool({ workers, arenaBytes = ARENA_BYTES, maxRestarts = 8, spawn = spawnThread }: HashPoolOptions): HashPool {
  if (!Number.isInteger(workers) || workers < 0 || workers > 16) throw new RangeError('workers must be an integer from 0 to 16');

  // No workers, no arena: the 24 MiB it would take is the scarcest thing on a small TV.
  const arena = new SharedArrayBuffer(workers > 0 ? arenaBytes : 0);
  const arenaView = new Uint8Array(arena);
  const ranges = new RangeAllocator(workers > 0 ? arenaBytes : 0);
  const slots: Slot[] = [];
  const queue: Job[] = [];
  const perWorker = new Array<number>(workers).fill(0);
  let nextId = 0;
  let verified = 0;
  let inline = 0;
  let restarts = 0;
  let closed = false;

  function start(index: number): void {
    let worker: WorkerLike;
    try {
      worker = spawn(arena);
    } catch {
      return; // no thread: the work runs on the main thread instead
    }
    const slot: Slot = { index, worker, inFlight: new Map() };
    worker.on('message', (message: unknown) => onReply(slot, message as HashReply | null));
    worker.on('error', () => onCrash(slot));
    worker.on('exit', () => onCrash(slot));
    slots.push(slot);
  }

  function settle(job: Job): void {
    ranges.release(job.offset as number, job.data.length);
    delete job.offset;
  }

  function onReply(slot: Slot, reply: HashReply | null): void {
    const job = reply === null ? undefined : slot.inFlight.get(reply.id);
    if (job === undefined || reply === null) return;
    slot.inFlight.delete(reply.id);
    settle(job);
    if ('error' in reply) {
      job.reject(new Error(`hash worker failed: ${reply.error}`));
    } else {
      verified++;
      perWorker[slot.index]!++;
      job.resolve(reply.ok);
    }
    pump();
  }

  function onCrash(slot: Slot): void {
    const at = slots.indexOf(slot);
    if (at < 0 || closed) return; // 'error' is followed by 'exit'; terminate() also ends in 'exit'
    slots.splice(at, 1);
    const lost = [...slot.inFlight.values()];
    lost.forEach(settle);
    queue.unshift(...lost); // hashing is idempotent: run them again
    slot.inFlight.clear();
    if (restarts < maxRestarts) {
      restarts++;
      start(slot.index);
    }
    pump();
  }

  function runInline(job: Job): void {
    inline++;
    verified++;
    job.resolve(sha1Matches(createHash, job.data, job.expected));
  }

  function leastBusy(): Slot | undefined {
    let best: Slot | undefined;
    for (const slot of slots) if (best === undefined || slot.inFlight.size < best.inFlight.size) best = slot;
    return best !== undefined && best.inFlight.size < IN_FLIGHT_PER_WORKER ? best : undefined;
  }

  function pump(): void {
    if (slots.length === 0) {
      for (let job = queue.shift(); job !== undefined; job = queue.shift()) runInline(job);
      return;
    }
    for (let slot = leastBusy(); slot !== undefined && queue.length > 0; slot = leastBusy()) {
      const job = queue[0] as Job;
      if (job.data.length > arenaBytes) {
        queue.shift();
        runInline(job); // too big for the arena
        continue;
      }
      const offset = ranges.alloc(job.data.length);
      if (offset === undefined) return; // the arena is full: a finishing piece frees room
      queue.shift();
      arenaView.set(job.data, offset);
      job.offset = offset;
      slot.inFlight.set(job.id, job);
      const message: HashJob = { id: job.id, offset, length: job.data.length, expected: job.expected };
      slot.worker.postMessage(message);
    }
  }

  for (let index = 0; index < workers; index++) start(index);

  return {
    verify(data, expected) {
      if (closed) return Promise.reject(new Error('hash pool closed'));
      if (!ArrayBuffer.isView(data) || !ArrayBuffer.isView(expected)) {
        return Promise.reject(new TypeError('pieces and digests must be Uint8Arrays'));
      }
      return new Promise((resolve, reject) => {
        // The digest is 20 bytes: copied, so the caller may reuse its buffer.
        queue.push({ id: nextId++, data, expected: Uint8Array.from(expected), resolve, reject });
        pump();
      });
    },
    stats() {
      return { workers: slots.length, queued: queue.length, verified, inline, restarts, perWorker: perWorker.slice() };
    },
    async close() {
      if (closed) return;
      closed = true;
      const error = new Error('hash pool closed');
      for (const job of queue.splice(0)) job.reject(error);
      for (const slot of slots) for (const job of slot.inFlight.values()) job.reject(error);
      await Promise.all(slots.splice(0).map((slot) => slot.worker.terminate()));
    },
  };
}
