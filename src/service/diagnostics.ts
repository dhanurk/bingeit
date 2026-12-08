import os from 'os';
import v8 from 'v8';
import type { Engine } from './engine';
import type { HashPool } from './hashing/hash-pool';

const MiB = 1048576;

/** One flight-recorder beat. /proc/self is closed on the TV, so memory comes from getrusage and V8. */
export function sampleState(engine: Pick<Engine, 'status'>, hashPool: Pick<HashPool, 'stats'>): Record<string, unknown> {
  const status = engine.status();
  const stats = status.phase === 'idle' || status.phase === 'racing' ? undefined : status.stats;
  return {
    // process.resourceUsage arrived in Node 12.6; a 2021 TV's service runs 12.4.
    ...(typeof process.resourceUsage === 'function' ? { maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024) } : {}),
    heapMB: Math.round(v8.getHeapStatistics().used_heap_size / MiB),
    freeMB: Math.round(os.freemem() / MiB),
    phase: status.phase,
    ...(stats ? { peers: stats.peers, downloadedMB: Math.round(stats.downloadedBytes / MiB) } : {}),
    hashQueued: hashPool.stats().queued,
  };
}
