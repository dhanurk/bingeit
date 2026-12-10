// The streaming engine: one title at a time (a TV plays one film), a shared
// pool of hash workers, and a cache that is cleaned before each new title.
import type { Duplex } from 'stream';
import type { HashPool } from './hashing/hash-pool';
import { HEADROOM, judgeRace } from './race/judge';
import { cleanCache, freeAllBut, type CleanupResult } from './storage/cleanup';
import { fromMagnet, fromTorrentFile, pickVideoFile, type TorrentFileEntry, type TorrentInfo } from './torrent/metadata';
import { openSession, type Session, type SessionOptions, type SessionStats } from './torrent/session';

/** `fileIndex` picks one file of a multi-file torrent (an episode in a season pack); otherwise the largest video plays. */
export type Source = ({ magnet: string } | { torrent: Buffer }) & { fileIndex?: number };

export interface EngineOptions {
  cacheRoot: string;
  /** The rolling window for the title playing now. */
  titleCacheBytes: number;
  /** All titles together, enforced before each new title starts. */
  cacheBudgetBytes: number;
  maxAgeMs: number;
  hashPool: HashPool;
  port: number;
  /** Public trackers added to every magnet link, as Popcorn Time does. */
  trackers: string[];
  connect(address: string): Duplex;
  discover?: SessionOptions['discover'];
  now?: () => number;
  /** Tests: a store that fails as a full disk would. */
  openStore?: SessionOptions['openStore'];
  /**
   * RAM limits for a TV with little to spare (config.ts, memoryProfile): connections and pieces in RAM for a
   * version on trial, for the one playing, and pieces being assembled. Unset: the defaults below.
   */
  memory?: MemoryLimits | undefined;
  /** The start-up race's clock and how often it judges (tests shorten these). */
  raceClock?: () => number;
  raceTickMs?: number;
}

export interface Limits {
  maxPeers: number;
  maxPendingBytes: number;
}

export interface MemoryLimits {
  trial: Limits;
  winner: Limits;
  assemblyBytes: number;
  /** For a slow link and little RAM (session.ts): pieces always allowed, the urgent wait, the playhead first. */
  minPieces?: number;
  urgentWaitMs?: number;
  playheadFirst?: boolean;
  /** Peer connections (session.ts): attempts in flight apart from the cap, the handshake timeout, newest first. */
  maxConnecting?: number;
  handshakeTimeoutMs?: number;
  newestFirst?: boolean;
}

/** One version in the start-up race. */
export interface Candidate {
  source: Source;
  /** What it needs to play without stalling, in bytes per second (size / runtime); 0 if unknown. */
  bitrateBps: number;
  height: number;
  label: string;
  /** Played last time: wins as soon as it is healthy. */
  preferred?: boolean;
}

export interface RaceEntry {
  /** The torrent's id (info hash): the winner's is the id the status carries once the race is over. */
  id: string;
  label: string;
  /** The speed it must keep to play smoothly (its bitrate with headroom); 0 when unknown. */
  neededBps: number;
  height: number;
  metadata: boolean;
  peers: number;
  downloadBps: number;
}

export interface TitleFile {
  index: number;
  name: string;
  length: number;
}

export type EngineStatus =
  | { phase: 'idle' }
  | { phase: 'racing'; id: string; candidates: RaceEntry[] }
  | {
      phase: 'finding' | 'ready' | 'failed';
      id: string;
      name?: string;
      files?: TitleFile[];
      /** The file to play: the largest video. */
      fileIndex?: number;
      /** Of that file: its size, and how much from its start is downloaded. */
      fileLength?: number;
      bufferedBytes?: number;
      /** Downloaded parts of that file as [start, end) fractions of its length, for the player's bar. */
      cached?: Array<[number, number]>;
      /** Bytes ready in one run from where the player is reading. */
      aheadBytes?: number;
      stats?: SessionStats;
      error?: string;
      /** A failed race: the versions that raced (their ids), so a screen can tell it is about its own start. */
      raced?: string[];
    };

export interface Engine {
  start(): Promise<CleanupResult>;
  play(source: Source): Promise<{ id: string }>;
  /** Opens several versions at once and keeps the highest quality that turns out healthy. */
  race(candidates: Candidate[]): Promise<void>;
  status(): EngineStatus;
  /**
   * The player is about to seek to `fraction` (0-1) of the film: start fetching there now. With `resume`, the
   * film is about to start there (a resume): the versions racing and the file played next start there too,
   * header first, until the next play or race.
   */
  seekHint(fraction: number, resume?: boolean): void;
  /** The session and file to stream, once the title `id` is ready to play. */
  open(id: string): { session: Session; file: TorrentFileEntry } | undefined;
  stop(): Promise<void>;
}

interface Title {
  id: string;
  session: Session;
  phase: 'finding' | 'ready' | 'failed';
  info?: TorrentInfo;
  fileIndex?: number;
  /** Asked for before the metadata said how many files there are. */
  wanted?: number;
  error?: string;
  /** The race's other versions, best first: where to turn if this one fails later. */
  runnersUp?: Candidate[];
}

const MiB = 1048576;
/** A version on trial gets a small share; the winner gets the session defaults. */
const TRIAL_LIMITS = { maxPeers: 15, maxPendingBytes: 4 * MiB };
const WINNER_LIMITS = { maxPeers: 60, maxPendingBytes: 16 * MiB };
const NOBODY = 'Nobody is sharing this title right now. Try again later or pick another version.';

/** The asked-for file if it exists, else the largest video. */
function chooseFile(info: TorrentInfo, wanted: number | undefined): number | undefined {
  if (wanted !== undefined && wanted >= 0 && wanted < info.files.length) return wanted;
  const video = pickVideoFile(info.files);
  return video ? info.files.indexOf(video) : undefined;
}

function fileStatus(session: Session, file: TorrentFileEntry, fileIndex: number) {
  return {
    fileIndex,
    fileLength: file.length,
    bufferedBytes: session.buffered(file),
    cached: session.cachedRanges(file).map(([a, b]): [number, number] => [a / file.length, b / file.length]),
    aheadBytes: session.readyAhead(file),
  };
}

function idOf(source: Source): string {
  return 'torrent' in source ? fromTorrentFile(source.torrent).infoHash : fromMagnet(source.magnet).infoHash;
}

export function createEngine(options: EngineOptions): Engine {
  const { cacheRoot, hashPool, port, connect, discover, now = Date.now, raceClock = Date.now, raceTickMs = 1000 } = options;
  let current: Title | undefined;
  let race: { titles: Title[]; candidates: Candidate[]; startedAt: number; timer: ReturnType<typeof setInterval> } | undefined;
  /**
   * Where the player will start, as a fraction of the file: a resume. Downloads begin there rather than at the
   * file's start, for the racing versions too. Set by a resume's seekHint, reset by each play (another file of
   * the same title included) and race; a seek in the player does not change it.
   */
  let startFraction = 0;
  const startByte = (file: TorrentFileEntry) => Math.round(Math.min(1, Math.max(0, startFraction)) * file.length);
  /** Why the last race found nobody, and the versions it raced. */
  let raceFailure: { error: string; raced: string[] } | undefined;

  const clean = (active: string[]) =>
    cleanCache(cacheRoot, { budgetBytes: options.cacheBudgetBytes, maxAgeMs: options.maxAgeMs, now: now(), active: new Set(active) });

  function withTrackers(source: Source): Source {
    if ('torrent' in source) return { torrent: source.torrent };
    return { magnet: source.magnet + options.trackers.map((t) => `&tr=${encodeURIComponent(t)}`).join('') };
  }

  async function stop(): Promise<void> {
    const title = current;
    const racing = race;
    current = undefined;
    race = undefined;
    raceFailure = undefined;
    if (racing) {
      clearInterval(racing.timer);
      await Promise.all(racing.titles.map((t) => t.session.discard()));
    }
    await title?.session.close();
  }

  /** Opens a session for one version; it reports in `title` as it goes. */
  function openTitle(id: string, source: Source, limits?: Limits): Title {
    const session = openSession({
      source: withTrackers(source),
      cacheRoot,
      cacheBytes: options.titleCacheBytes,
      hashPool,
      connect,
      port,
      ...(discover ? { discover } : {}),
      ...limits,
      ...(options.memory
        ? {
            maxAssemblyBytes: options.memory.assemblyBytes,
            minPieces: options.memory.minPieces,
            urgentWaitMs: options.memory.urgentWaitMs,
            playheadFirst: options.memory.playheadFirst,
            maxConnecting: options.memory.maxConnecting,
            handshakeTimeoutMs: options.memory.handshakeTimeoutMs,
            newestFirst: options.memory.newestFirst,
          }
        : {}),
      // A full disk: everything but what plays goes, whatever the budget says.
      onDiskFull: () => void freeAllBut(cacheRoot, id, { maxAgeMs: options.maxAgeMs, now: now() }),
      ...(options.openStore ? { openStore: options.openStore } : {}),
    });
    const title: Title = { id, session, phase: 'finding' };
    if (source.fileIndex !== undefined) title.wanted = source.fileIndex;
    session.ready().then(
      (info) => {
        title.info = info;
        const file = chooseFile(info, title.wanted);
        if (file !== undefined) {
          title.fileIndex = file;
          const f = info.files[file] as TorrentFileEntry;
          session.prefetch(f, startByte(f), startFraction > 0); // start downloading before the player asks, where it will start
        }
        title.phase = 'ready';
      },
      (error: Error) => {
        title.phase = 'failed';
        title.error = error.message;
      },
    );
    return title;
  }

  function judge(): void {
    const r = race as NonNullable<typeof race>;
    const samples = r.titles.map((t, i) => {
      const stats = t.session.stats();
      const c = r.candidates[i] as Candidate;
      return { metadata: t.info !== undefined, peers: stats.peers, rateBps: stats.downloadBps, bitrateBps: c.bitrateBps, height: c.height, preferred: c.preferred === true };
    });
    const verdict = judgeRace(samples, raceClock() - r.startedAt);
    if (verdict.decision === 'wait') return;
    clearInterval(r.timer);
    race = undefined;
    if (verdict.decision === 'nobody') {
      raceFailure = { error: NOBODY, raced: r.titles.map((t) => t.id) };
      for (const t of r.titles) void t.session.discard();
      return;
    }
    const winner = r.titles[verdict.winner] as Title;
    winner.session.setLimits(options.memory?.winner ?? WINNER_LIMITS);
    winner.runnersUp = verdict.order.filter((i) => i !== verdict.winner).map((i) => r.candidates[i] as Candidate);
    for (const t of r.titles) if (t !== winner) void t.session.discard();
    current = winner;
  }

  return {
    start: () => clean(current ? [current.id] : []),
    async play(source) {
      const id = idOf(source);
      if (current?.id === id) {
        const title = current;
        startFraction = 0; // another file of the title (the next episode) starts at its beginning unless resumed
        if (source.fileIndex !== undefined) {
          if (title.info === undefined) title.wanted = source.fileIndex;
          else if (source.fileIndex < title.info.files.length) {
            title.fileIndex = source.fileIndex;
            const f = title.info.files[source.fileIndex] as TorrentFileEntry;
            title.session.prefetch(f, startByte(f));
          }
        }
        return { id };
      }
      await stop();
      await clean([id]);
      startFraction = 0;
      current = openTitle(id, source, options.memory?.winner);
      return { id };
    },
    async race(candidates) {
      const ids = candidates.map((c) => idOf(c.source));
      await stop();
      await clean(ids);
      startFraction = 0;
      const titles = candidates.map((c, i) => openTitle(ids[i] as string, c.source, options.memory?.trial ?? TRIAL_LIMITS));
      race = { titles, candidates, startedAt: raceClock(), timer: setInterval(judge, raceTickMs) };
    },
    status() {
      if (race) {
        const r = race;
        return {
          phase: 'racing',
          id: 'race',
          candidates: r.titles.map((t, i) => {
            const stats = t.session.stats();
            const c = r.candidates[i] as Candidate;
            return { id: t.id, label: c.label, neededBps: (c.bitrateBps / 8) * HEADROOM, height: c.height, metadata: t.info !== undefined, peers: stats.peers, downloadBps: stats.downloadBps };
          }),
        };
      }
      if (raceFailure) return { phase: 'failed', id: 'race', error: raceFailure.error, raced: raceFailure.raced };
      if (current === undefined) return { phase: 'idle' };
      const { id, phase, info, fileIndex, error } = current;
      return {
        phase,
        id,
        stats: current.session.stats(),
        ...(info ? { name: info.name, files: info.files.map((f, index) => ({ index, name: f.name, length: f.length })) } : {}),
        ...(fileIndex === undefined || info === undefined
          ? {}
          : fileStatus(current.session, info.files[fileIndex] as TorrentFileEntry, fileIndex)),
        ...(error === undefined ? {} : { error }),
      };
    },
    seekHint(fraction, resume = false) {
      const at = (file: TorrentFileEntry) => Math.round(Math.min(1, Math.max(0, fraction)) * file.length);
      if (resume) startFraction = fraction;
      // A resume while versions race: each starts there; a version still without metadata starts there once it has it.
      const titles = resume && race ? race.titles : current ? [current] : [];
      for (const t of titles) {
        if (t.info === undefined || t.fileIndex === undefined) continue;
        const file = t.info.files[t.fileIndex] as TorrentFileEntry;
        t.session.prefetch(file, at(file), resume);
      }
    },
    open(id) {
      if (current?.id !== id || current.info === undefined || current.fileIndex === undefined) return undefined;
      return { session: current.session, file: current.info.files[current.fileIndex] as TorrentFileEntry };
    },
    stop,
  };
}
