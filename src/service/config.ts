// Engine settings for the TV (docs/tv-runtime.md explains the numbers).
import { APP, PACKAGE_ID } from '../shared/protocol';
import type { MemoryLimits } from './engine';

const MiB = 1048576;

/**
 * RAM for a TV with little to spare, chosen when the engine is built (BINGEIT_MEMORY=low). A 2021 TU700D had
 * 14-76 MB free with the engine idle (blackbox, 2026-12-07); the default limits allow ~42 MiB of pieces in RAM.
 * The session always lets one piece in whatever the limit, so a large piece cannot stall it.
 */
export function memoryProfile(name: string | undefined): { hashWorkers: number; memory?: MemoryLimits; blackboxMs: number } {
  if (name !== 'low') return { hashWorkers: 3, blackboxMs: 1000 };
  return {
    // The flight record written every 5 s, not every second: a synchronous write to slow flash each time.
    blackboxMs: 5000,
    // Hashing on the main thread: no workers and no 24 MiB arena. At a few MB/s SHA-1 takes a few % of a core.
    hashWorkers: 0,
    memory: {
      trial: { maxPeers: 10, maxPendingBytes: 3 * MiB },
      winner: { maxPeers: 40, maxPendingBytes: 10 * MiB },
      assemblyBytes: 12 * MiB,
      // Paid for by the arena: the first piece and the last (an MKV's index) build together, the first first.
      minPieces: 2,
      playheadFirst: true,
      // A second peer for the most urgent blocks only once one has waited a second.
      urgentWaitMs: 1000,
      // Peers: up to 20 attempts at once apart from those connected, 5 s to finish a handshake, newest first.
      maxConnecting: 20,
      handshakeTimeoutMs: 5000,
      newestFirst: true,
    },
  };
}

const profile = memoryProfile(process.env.BINGEIT_MEMORY);

export const CONFIG = {
  /** The app's own flash folder; Tizen deletes it on uninstall. /tmp is RAM on the TV. */
  dataDir: `/opt/usr/home/owner/apps_rw/${PACKAGE_ID}/data`,
  /**
   * Rolling window for the title playing, and all titles together. The TV
   * shares a few GB of flash with every app: 1 GiB + 1.5 GiB filled it
   * ("Insufficient storage space"). 512 MiB is ~8 min of 1080p ahead.
   */
  titleCacheBytes: 512 * MiB,
  /**
   * Only the title playing is kept: every other title's cache is deleted when
   * the app starts and when another title starts. Resuming later downloads
   * again from where it stopped (history remembers the torrent).
   */
  cacheBudgetBytes: 0,
  maxAgeMs: 7 * 24 * 3600 * 1000,
  /**
   * 4 threads verify 3-4x faster than one core, but the TV also decodes video
   * and draws the screens: 3 leave a core for them (docs/tv-runtime.md). None on a TV short of memory
   * (BINGEIT_MEMORY=low): pieces are hashed on the main thread, with no shared arena.
   */
  hashWorkers: profile.hashWorkers,
  /** RAM limits: unset, the engine's defaults. */
  memory: profile.memory,
  /** How often the flight recorder writes (blackbox.ts). */
  blackboxMs: profile.blackboxMs,
  /** Its own per installed app (src/shared/identity.ts), so two engines can run at once. */
  peerPort: APP.peerPort,
  trackers: [
    'udp://tracker.opentrackr.org:1337/announce',
    'udp://open.stealth.si:80/announce',
    'udp://tracker.torrent.eu.org:451/announce',
    'udp://explodie.org:6969/announce',
    'udp://tracker.openbittorrent.com:6969/announce',
    'udp://exodus.desync.com:6969/announce',
  ],
};
