// One torrent being streamed: finds peers, fetches metadata for a magnet
// link, downloads blocks in streaming order, verifies each piece off the
// main thread, keeps it in the rolling cache, and serves reads of any byte
// range of a file, waiting for pieces as they arrive.
//
// Download-only, by product decision: we never
// unchoke a peer, so nothing is ever uploaded. A test guards this.
import { randomBytes } from 'crypto';
import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import path from 'path';
import { Readable, type Duplex } from 'stream';
import BitField from 'bitfield';
import Protocol from 'bittorrent-protocol';
import utMetadata from 'ut_metadata';
import utPex from 'ut_pex';
import { deferred } from '../../shared/deferred';
import type { HashPool } from '../hashing/hash-pool';
import { touch } from '../storage/cleanup';
import { openPieceStore, removeDir, type PieceStore, type PieceStoreOptions } from '../storage/piece-store';
import { fromInfoDictionary, fromMagnet, fromTorrentFile, type TorrentFileEntry, type TorrentInfo } from './metadata';
import { streamingOrder } from './order';
import { Picker } from './picker';
import { PREBUFFER_BYTES } from '../../shared/streaming';


export interface DiscoveryLike {
  on(event: 'peer', listener: (address: string) => void): void;
  destroy(): void;
}

export interface SessionOptions {
  source: { magnet: string } | { torrent: Buffer };
  /** Each title gets a folder here, named by its info hash. */
  cacheRoot: string;
  cacheBytes: number;
  hashPool: HashPool;
  connect(address: string): Duplex;
  /** The port announced to trackers and the DHT. */
  port: number;
  discover?: (options: { infoHash: string; peerId: string; announce: string[]; port: number }) => DiscoveryLike;
  openStore?: (options: PieceStoreOptions) => Promise<PieceStore>;
  /** Connections at once; more discovered peers wait their turn. */
  maxPeers?: number;
  /** Block requests in flight per peer. */
  pipeline?: number;
  /** A connected peer that has not completed the handshake by then is dropped. */
  handshakeTimeoutMs?: number;
  /** See PENDING_BYTES. */
  maxPendingBytes?: number;
  /** See ASSEMBLY_BYTES. */
  maxAssemblyBytes?: number;
  /** New pieces may always start while fewer than this many are in RAM, whatever maxPendingBytes says (default 1). */
  minPieces?: number | undefined;
  /** See PickOptions.urgentWaitMs (default 0). */
  urgentWaitMs?: number | undefined;
  /**
   * The piece at the playhead before the file's last piece (its index, for MKV), rather than after it. With
   * large pieces on a slow link the last piece alone could hold up the first picture by a minute.
   */
  playheadFirst?: boolean | undefined;
  /**
   * Connection attempts in flight at once, apart from the connected cap: a dead address no longer holds one of
   * `maxPeers` for the connect and handshake timeouts. Unset: attempts count against `maxPeers`, as before.
   */
  maxConnecting?: number | undefined;
  /** Try the most recently heard-of addresses first (trackers and peer exchange, fresher than old DHT ones). */
  newestFirst?: boolean | undefined;
  /** A peer that leaves a request unanswered this long is dropped, freeing its blocks. */
  requestTimeoutMs?: number;
  /** A block the player will soon need, held this long by one peer, is asked of a second (see STUCK_AFTER_MS). */
  stuckAfterMs?: number;
  /** The disk is full: the session has shrunk its own cache; the engine should free other space. */
  onDiskFull?: () => void;
  now?: () => number;
}

export interface SessionStats {
  peers: number;
  /** Every peer address heard of, connected or not. */
  discovered: number;
  verifiedPieces: number;
  badPieces: number;
  evictedPieces: number;
  downloadedBytes: number;
  /** Bytes per second over the last few seconds. */
  downloadBps: number;
  errors: number;
  /** Internals, for diagnosing a stalled download. */
  pendingBytes?: number;
  assembling?: number;
  requests?: number;
  playhead?: number;
  wanted?: number;
}

export interface Session {
  ready(): Promise<TorrentInfo>;
  addPeer(address: string): void;
  createReadStream(file: TorrentFileEntry, range?: { start?: number; end?: number }): Readable;
  /**
   * Starts downloading a file before the player asks, so playback starts
   * sooner: from `atByte` within it (a seek target) or its beginning. Its last
   * piece comes first too: MKV keeps the index seeking needs at the end. With `resume`, the player has not
   * read the file yet and starts at `atByte`: its first piece (the header) comes first as well.
   */
  prefetch(file: TorrentFileEntry, atByte?: number, resume?: boolean): void;
  /** Bytes from the start of the file that are downloaded and verified, in one run. */
  buffered(file: TorrentFileEntry): number;
  /** The file's downloaded parts, as [start, end) byte ranges within the file. */
  cachedRanges(file: TorrentFileEntry): Array<[number, number]>;
  /** Bytes downloaded in one run from where the player is reading. */
  readyAhead(file: TorrentFileEntry): number;
  stats(): SessionStats;
  /** Raises or lowers the connection and RAM limits, e.g. for the winner of the start-up race. */
  setLimits(limits: { maxPeers?: number; maxPendingBytes?: number }): void;
  close(): Promise<void>;
  /** Closes and deletes what was cached: a version that lost the start-up race. */
  discard(): Promise<void>;
}

interface Peer {
  id: string;
  wire: Protocol;
  socket: Duplex;
  handshaken: boolean;
  inFlight: number;
  handshakeTimer: ReturnType<typeof setTimeout>;
}

// Pieces assembled in RAM at once, in bytes: bounded whatever the piece size.
const ASSEMBLY_BYTES = 24 * 1048576;
/**
 * A block in the start-up buffer or just ahead of the player, held this long by one peer, is
 * asked of a second one too. Measured on the TV (2026-11-27): one such block kept the first
 * picture waiting 20 s, until the request timeout, while the rest arrived at 2 MB/s.
 */
export const STUCK_AFTER_MS = 2000;
/**
 * Pieces in RAM, being assembled or waiting for their hash check and the disk, in bytes. The
 * TV's flash writes at ~9-25 MiB/s, slower than a good swarm downloads; past
 * this, no new blocks are requested, so RAM stays bounded (the TV kills a
 * service that grows: it did at ~537 MB).
 */
const PENDING_BYTES = 16 * 1048576;
/** Download speed is measured over this window. */
const SPEED_WINDOW_MS = 5000;

function parseSource(source: SessionOptions['source']): { infoHash: string; announce: string[]; known?: TorrentInfo } {
  if ('torrent' in source) {
    const known = fromTorrentFile(source.torrent);
    return { infoHash: known.infoHash, announce: known.announce, known };
  }
  return fromMagnet(source.magnet);
}

export function openSession(options: SessionOptions): Session {
  const { cacheRoot, cacheBytes, hashPool, connect, port, pipeline = 32, handshakeTimeoutMs = 15_000, requestTimeoutMs = 20_000, stuckAfterMs = STUCK_AFTER_MS, openStore = openPieceStore, now = Date.now } = options;
  let pendingBytes = 0;
  // Changeable: a version on trial in the start-up race gets less until it wins.
  let maxPeers = options.maxPeers ?? 60;
  let maxPendingBytes = options.maxPendingBytes ?? PENDING_BYTES;
  const arrivals: Array<{ at: number; bytes: number }> = [];
  const peerId = Buffer.concat([Buffer.from('-BI0100-'), randomBytes(12)]).toString('hex');
  const events = new EventEmitter();
  events.setMaxListeners(0);
  const peers = new Map<string, Peer>();
  // Discovery hands over hundreds of peers at once; they wait here for a free connection.
  const candidates: string[] = [];
  const known = new Set<string>();
  const verifying = new Set<number>();
  let info: TorrentInfo | undefined;
  let store: PieceStore | undefined;
  let picker: Picker | undefined;
  let window = 1;
  let playhead = 0;
  let focusLast = -1;
  let rescueTimer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  let verifiedPieces = 0;
  let badPieces = 0;
  let downloadedBytes = 0;
  let errors = 0;
  let discovery: DiscoveryLike | undefined;
  const metadata = deferred<TorrentInfo>(); // from the first peer, for a magnet link
  metadata.promise.catch(() => {}); // only awaited when the source is a magnet link

  let parsed: ReturnType<typeof parseSource> | undefined;
  let parseError: Error | undefined;
  try {
    parsed = parseSource(options.source);
  } catch (error) {
    parseError = error as Error;
  }

  const has = (piece: number) => (store as PieceStore).has(piece) || verifying.has(piece);

  /** Pieces fetched before the streaming order, such as a file's index at its end. */
  let first: number[] = [];

  function order(): number[] {
    if (focusLast < 0) return [];
    const stream = streamingOrder({ playhead, lastPiece: focusLast, have: has, window });
    first = first.filter((p) => !has(p));
    const rest = stream.filter((p) => !first.includes(p));
    if (options.playheadFirst && rest.length > 0) return [rest[0] as number, ...first, ...rest.slice(1)];
    return [...first, ...rest];
  }

  function fill(peer: Peer): void {
    if (picker === undefined || peers.get(peer.id) !== peer || !peer.handshaken || peer.wire.peerChoking) return;
    // Pieces in RAM (being assembled, checked or written) stay within budget: past it, only
    // pieces already started get more blocks, and the disk catches up. One piece always may.
    // Peers that stall are dropped after requestTimeoutMs, freeing what they held.
    const { pieceLength } = info as TorrentInfo;
    const wanted = order();
    // Half-built pieces the player has moved past are dropped, so they stop holding RAM.
    const keep = new Set(wanted);
    for (const piece of picker.active()) if (!keep.has(piece)) picker.reset(piece);
    const inRam = pendingBytes + picker.active().length * pieceLength;
    const room = Math.floor((maxPendingBytes - inRam) / pieceLength);
    const picks = picker.pick(peer.id, {
      // `minPieces` may start whatever the budget: one by default, so a piece larger than it can never stall.
      maxNew: Math.max(room, (options.minPieces ?? 1) - Math.ceil(inRam / pieceLength)),
      order: wanted,
      peerHas: (piece) => peer.wire.peerPieces.get(piece),
      have: has,
      max: pipeline - peer.inFlight,
      // The next two pieces at once; the rest of what start-up needs (the file's index and the first
      // PREBUFFER_BYTES from the playhead) once a block has waited stuckAfterMs.
      urgent: 2,
      soon: first.length + Math.ceil(PREBUFFER_BYTES / pieceLength),
      now: now(),
      stuckAfterMs,
      urgentWaitMs: options.urgentWaitMs ?? 0,
    });
    for (const pick of picks) {
      peer.inFlight++;
      peer.wire.request(pick.piece, pick.offset, pick.length, (error, block) => {
        peer.inFlight--;
        onBlock(peer, pick.piece, pick.offset, error, block);
      });
    }
  }

  const fillAll = () => {
    for (const peer of peers.values()) fill(peer);
  };

  function onBlock(peer: Peer, piece: number, offset: number, error: Error | null, block: Buffer): void {
    const p = picker as Picker;
    if (error) {
      p.forget(peer.id, piece, offset);
    } else {
      downloadedBytes += block.length;
      arrivals.push({ at: now(), bytes: block.length });
      const received = p.receive(peer.id, piece, offset, block);
      for (const other of received.alsoRequestedBy) peers.get(other)?.wire.cancel(piece, offset, block.length);
      if (received.complete) void complete(piece, received.complete);
    }
    fill(peer);
  }

  async function complete(piece: number, data: Buffer): Promise<void> {
    const t = info as TorrentInfo;
    verifying.add(piece);
    pendingBytes += data.length;
    try {
      const ok = await hashPool.verify(data, t.pieceHashes[piece] as Buffer);
      if (ok) {
        await (store as PieceStore).write(piece, data);
        verifiedPieces++;
        for (const peer of peers.values()) if (peer.handshaken) peer.wire.have(piece);
        events.emit('piece', piece);
      } else {
        badPieces++;
      }
    } catch (error) {
      errors++; // the piece is simply fetched again
      if ((error as { code?: string }).code === 'ENOSPC') await diskFull();
    } finally {
      verifying.delete(piece);
      pendingBytes -= data.length;
    }
    fillAll();
  }

  /** Halve the cache (keeping room for what plays next), fetch less ahead, and let the engine free the rest. */
  async function diskFull(): Promise<void> {
    const s = store as PieceStore;
    await s.shrink(3);
    window = Math.max(1, s.stats().capacityPieces - 2);
    options.onDiskFull?.();
  }

  function greet(peer: Peer, early: boolean): void {
    const s = store as PieceStore;
    if (early) {
      for (const piece of s.stored()) peer.wire.have(piece);
    } else {
      const bitfield = new BitField((info as TorrentInfo).pieceCount);
      for (const piece of s.stored()) bitfield.set(piece, true);
      peer.wire.bitfield(bitfield);
    }
    peer.wire.interested();
    fill(peer);
  }

  function drop(peer: Peer): void {
    if (peers.get(peer.id) !== peer) return;
    peers.delete(peer.id);
    clearTimeout(peer.handshakeTimer);
    picker?.release(peer.id);
    peer.wire.destroy();
    peer.socket.destroy();
    connectMore();
    fillAll();
  }

  function addPeer(address: string): void {
    if (closed || parsed === undefined || known.has(address)) return;
    known.add(address);
    candidates.push(address);
    connectMore();
  }

  function connectMore(): void {
    const next = () => (options.newestFirst ? candidates.pop() : candidates.shift()) as string;
    if (options.maxConnecting === undefined) {
      while (!closed && peers.size < maxPeers && candidates.length > 0) connectPeer(next());
      return;
    }
    let connected = 0;
    for (const p of peers.values()) if (p.handshaken) connected++;
    let connecting = peers.size - connected;
    while (!closed && connecting < options.maxConnecting && connected < maxPeers && candidates.length > 0) {
      connectPeer(next());
      connecting++;
    }
  }

  function connectPeer(address: string): void {
    const { infoHash } = parsed as NonNullable<typeof parsed>;
    const socket = connect(address);
    const wire = new Protocol();
    const peer: Peer = { id: address, wire, socket, handshaken: false, inFlight: 0, handshakeTimer: setTimeout(() => drop(peer), handshakeTimeoutMs) };
    peers.set(address, peer);
    const lost = () => drop(peer);
    socket.on('error', lost);
    socket.on('close', lost);
    wire.on('error', lost); // a protocol violation
    socket.pipe(wire).pipe(socket);
    wire.use(utMetadata(info?.infoDictionary));
    wire.use(utPex()); // connected peers tell us about others
    wire.ut_pex.on('peer', addPeer);
    wire.setKeepAlive(true);
    wire.setTimeout(requestTimeoutMs, true);
    wire.on('timeout', lost);
    wire.on('handshake', (theirs: string) => {
      if (theirs !== infoHash) return drop(peer);
      peer.handshaken = true;
      clearTimeout(peer.handshakeTimer);
      if (options.maxConnecting !== undefined) {
        // Attempts run past the room left, to get by dead addresses quickly; one that answers once the room is
        // full is let go, its address kept for when a place frees, so the limit holds.
        let held = 0;
        for (const p of peers.values()) if (p.handshaken) held++;
        if (held > maxPeers) {
          candidates.push(address);
          return drop(peer);
        }
        connectMore(); // one attempt fewer in flight: room for the next
      }
      if (store !== undefined) return greet(peer, false);
      if (info === undefined) wire.ut_metadata.fetch();
    });
    // ut_metadata checks the dictionary against the info hash, then hands it over wrapped as a .torrent.
    wire.ut_metadata.on('metadata', (torrent) => metadata.resolve({ ...fromTorrentFile(torrent), announce: parsed!.announce }));
    wire.on('unchoke', () => fill(peer));
    wire.on('choke', () => picker?.release(peer.id));
    wire.on('have', () => fill(peer));
    wire.on('bitfield', () => fill(peer));
    wire.handshake(infoHash, peerId, { dht: true });
  }

  async function loadSaved(dir: string, announce: string[]): Promise<TorrentInfo | undefined> {
    try {
      return fromInfoDictionary(await fs.readFile(path.join(dir, 'info.dat')), announce);
    } catch {
      return undefined;
    }
  }

  async function setUp(t: TorrentInfo, dir: string): Promise<void> {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'info.dat'), t.infoDictionary);
    await touch(dir, Date.now());
    const capacity = Math.max(1, Math.floor(cacheBytes / t.pieceLength));
    window = Math.max(1, capacity - 2);
    const s = await openStore({
      dir,
      pieceLength: t.pieceLength,
      pieceCount: t.pieceCount,
      lastPieceLength: t.lastPieceLength,
      capacityBytes: cacheBytes,
      readAhead: window,
    });
    // After a crash the saved slot map may be stale: trust nothing unverified.
    for (const piece of s.stored()) {
      if (await hashPool.verify(await s.read(piece), t.pieceHashes[piece] as Buffer)) {
        verifiedPieces++;
      } else {
        s.discard(piece);
        badPieces++;
      }
    }
    picker = new Picker({ ...t, maxActive: Math.max(2, Math.floor((options.maxAssemblyBytes ?? ASSEMBLY_BYTES) / t.pieceLength)) });
    // A block only counts as stuck after a while: look again now and then, or a peer that found
    // nothing to take would not be asked until some other event.
    rescueTimer = setInterval(fillAll, Math.max(50, Math.floor(stuckAfterMs / 2)));
    rescueTimer.unref?.();
    store = s;
    for (const peer of peers.values()) {
      if (peer.handshaken) {
        peer.wire.ut_metadata.setMetadata(t.infoDictionary);
        greet(peer, true);
      }
    }
  }

  const init = (async (): Promise<TorrentInfo> => {
    if (parsed === undefined) throw parseError as Error;
    const { infoHash, announce } = parsed;
    const dir = path.join(cacheRoot, infoHash);
    if (options.discover) {
      discovery = options.discover({ infoHash, peerId, announce, port });
      discovery.on('peer', addPeer);
    }
    info = parsed.known ?? (await loadSaved(dir, announce)) ?? (await metadata.promise);
    await setUp(info, dir);
    return info;
  })();
  init.catch(() => {}); // surfaced through ready()

  function waitFor(piece: number): Promise<void> {
    return new Promise((resolve, reject) => {
      if (closed) return reject(new Error('session closed'));
      const onPiece = (arrived: number) => {
        if (arrived !== piece) return;
        events.off('piece', onPiece);
        events.off('closed', onClosed);
        resolve();
      };
      const onClosed = () => {
        events.off('piece', onPiece);
        reject(new Error('session closed'));
      };
      events.on('piece', onPiece);
      events.once('closed', onClosed);
    });
  }

  function focusOn(piece: number, lastPiece: number): void {
    playhead = piece;
    focusLast = lastPiece;
    (store as PieceStore).setPlayhead(piece);
    fillAll();
  }

  const firstPiece = (file: TorrentFileEntry) => Math.floor(file.offset / (info as TorrentInfo).pieceLength);
  const lastPieceOf = (file: TorrentFileEntry) => Math.floor((file.offset + file.length - 1) / (info as TorrentInfo).pieceLength);

  async function* read(file: TorrentFileEntry, start: number, end: number): AsyncGenerator<Buffer> {
    const t = await init;
    const s = store as PieceStore;
    const lastPiece = lastPieceOf(file);
    let position = file.offset + start;
    const stop = file.offset + end + 1;
    while (position < stop) {
      const piece = Math.floor(position / t.pieceLength);
      const offset = position - piece * t.pieceLength;
      const pieceSize = piece === t.pieceCount - 1 ? t.lastPieceLength : t.pieceLength;
      const length = Math.min(stop - position, pieceSize - offset);
      focusOn(piece, lastPiece);
      while (!s.has(piece)) await waitFor(piece);
      const chunk = await s.read(piece, offset, length);
      position += length;
      yield chunk;
    }
  }

  return {
    ready: () => init,
    addPeer,
    createReadStream(file, range = {}) {
      if (closed) throw new Error('session closed');
      return Readable.from(read(file, range.start ?? 0, range.end ?? file.length - 1));
    },
    prefetch(file, atByte = 0, resume = false) {
      const at = Math.min(Math.max(0, atByte), file.length - 1);
      // A resume: the player reads the file's header (its first piece) and, for MKV, its index (the last) before
      // it jumps to the resume point, so both come first. A seek in a film already playing needs neither header
      // nor a second urgent slot spent on it: the index, then the seek target.
      first = resume && at > 0 ? [firstPiece(file), lastPieceOf(file)] : [lastPieceOf(file)];
      focusOn(Math.floor((file.offset + at) / (info as TorrentInfo).pieceLength), lastPieceOf(file));
    },
    buffered(file) {
      const s = store as PieceStore;
      const { pieceLength } = info as TorrentInfo;
      let piece = firstPiece(file);
      while (piece <= lastPieceOf(file) && s.has(piece)) piece++;
      return Math.max(0, Math.min(file.length, piece * pieceLength - file.offset));
    },
    cachedRanges(file) {
      const s = store as PieceStore;
      const { pieceLength } = info as TorrentInfo;
      const ranges: Array<[number, number]> = [];
      for (let piece = firstPiece(file); piece <= lastPieceOf(file); piece++) {
        if (!s.has(piece)) continue;
        const start = Math.max(0, piece * pieceLength - file.offset);
        const end = Math.min(file.length, (piece + 1) * pieceLength - file.offset);
        const last = ranges[ranges.length - 1];
        if (last && last[1] === start) last[1] = end;
        else ranges.push([start, end]);
      }
      return ranges;
    },
    readyAhead(file) {
      const s = store as PieceStore;
      const { pieceLength } = info as TorrentInfo;
      const from = Math.max(playhead, firstPiece(file));
      let piece = from;
      while (piece <= lastPieceOf(file) && s.has(piece)) piece++;
      return Math.max(0, Math.min(file.length, piece * pieceLength - file.offset) - Math.max(0, from * pieceLength - file.offset));
    },
    stats() {
      let handshaken = 0;
      for (const peer of peers.values()) if (peer.handshaken) handshaken++;
      const evictedPieces = store === undefined ? 0 : store.stats().evicted;
      const since = now() - SPEED_WINDOW_MS;
      while (arrivals.length > 0 && (arrivals[0] as { at: number }).at < since) arrivals.shift();
      const recent = arrivals.reduce((sum, a) => sum + a.bytes, 0);
      const downloadBps = Math.round(recent / (SPEED_WINDOW_MS / 1000));
      let requests = 0;
      for (const peer of peers.values()) requests += peer.inFlight;
      return {
        peers: handshaken, discovered: known.size, verifiedPieces, badPieces, evictedPieces, downloadedBytes, downloadBps, errors,
        pendingBytes, assembling: picker === undefined ? 0 : picker.active().length, requests, playhead,
        wanted: store === undefined ? 0 : order().length,
      };
    },
    setLimits(limits) {
      if (limits.maxPeers !== undefined) maxPeers = limits.maxPeers;
      if (limits.maxPendingBytes !== undefined) maxPendingBytes = limits.maxPendingBytes;
      connectMore();
      fillAll();
    },
    async discard() {
      await this.close();
      try {
        await removeDir(path.join(cacheRoot, (parsed as NonNullable<typeof parsed>).infoHash));
      } catch {
        // never got as far as making its folder
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(rescueTimer);
      events.emit('closed');
      metadata.reject(new Error('session closed'));
      discovery?.destroy();
      for (const peer of [...peers.values()]) drop(peer);
      await init.then(
        () => undefined,
        () => undefined,
      );
      await store?.close();
    },
  };
}
