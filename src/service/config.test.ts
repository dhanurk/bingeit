import { describe, expect, it } from 'vitest';
import { memoryProfile } from './config';

const MiB = 1048576;

describe('memoryProfile', () => {
  it('keeps the engine defaults and 3 hash workers unless asked for low memory', () => {
    expect(memoryProfile(undefined)).toEqual({ hashWorkers: 3, blackboxMs: 1000 });
    expect(memoryProfile('default')).toEqual({ hashWorkers: 3, blackboxMs: 1000 });
  });

  it('for a TV short of memory: smaller buffers, hashing on the main thread, the playhead first', () => {
    const low = memoryProfile('low');
    // No hash workers: no threads and no 24 MiB arena.
    expect(low.hashWorkers).toBe(0);
    expect(low.blackboxMs).toBe(5000);
    expect(low.memory).toEqual({
      trial: { maxPeers: 10, maxPendingBytes: 3 * MiB },
      winner: { maxPeers: 40, maxPendingBytes: 10 * MiB },
      assemblyBytes: 12 * MiB,
      minPieces: 2,
      playheadFirst: true,
      urgentWaitMs: 1000,
      maxConnecting: 20,
      handshakeTimeoutMs: 5000,
      newestFirst: true,
    });
    expect((low.memory!.winner.maxPendingBytes + low.memory!.assemblyBytes) / MiB).toBe(22);
  });
});
