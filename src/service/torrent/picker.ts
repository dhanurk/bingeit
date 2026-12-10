// Decides which 16 KiB blocks to ask each peer for, and assembles the blocks
// into pieces. Streaming needs the pieces right after the playhead first, so
// the caller passes the pieces in priority order rather than rarest-first.

export const BLOCK_SIZE = 16384;

export interface Layout {
  pieceLength: number;
  pieceCount: number;
  lastPieceLength: number;
  /** Pieces assembled in memory at once; bounds RAM to about maxActive x pieceLength. */
  maxActive?: number;
}

export interface BlockRequest {
  piece: number;
  offset: number;
  length: number;
}

export interface PickOptions {
  /** Pieces in priority order, most urgent first. */
  order: readonly number[];
  peerHas(piece: number): boolean;
  have(piece: number): boolean;
  /** How many new requests this peer can take. */
  max: number;
  /** The first `urgent` pieces of `order` may be asked of a second peer at once if another holds them. */
  urgent?: number;
  /** The first `soon` pieces of `order` may be asked of a second peer once one has held a block `stuckAfterMs`. */
  soon?: number;
  /** The time now (ms). */
  now?: number;
  stuckAfterMs?: number;
  /**
   * How long a block of the `urgent` pieces waits with one peer before a second is asked: 0 by default (at once).
   * On a slow link asking twice at once can double the bytes of the most important pieces.
   */
  urgentWaitMs?: number;
  /** How many pieces not yet started this pick may start (to bound RAM). */
  maxNew?: number;
}

export interface Received {
  /** The whole piece, once its last block arrived. */
  complete: Buffer | undefined;
  /** Other peers asked for this block too; their requests can be cancelled. */
  alsoRequestedBy: string[];
}

interface Assembly {
  data: Buffer;
  received: boolean[];
  /** Per block: the peers asked for it, and when. */
  holders: Array<Map<string, number>>;
  missing: number;
}

const NOTHING: Received = { complete: undefined, alsoRequestedBy: [] };

export class Picker {
  private readonly assemblies = new Map<number, Assembly>();
  private readonly maxActive: number;

  constructor(private readonly layout: Layout) {
    this.maxActive = layout.maxActive ?? 16;
  }

  private size(piece: number): number {
    return piece === this.layout.pieceCount - 1 ? this.layout.lastPieceLength : this.layout.pieceLength;
  }

  private blockLength(piece: number, block: number): number {
    return Math.min(BLOCK_SIZE, this.size(piece) - block * BLOCK_SIZE);
  }

  private assembly(piece: number, mayStart: boolean): Assembly | undefined {
    const existing = this.assemblies.get(piece);
    if (existing !== undefined || !mayStart || this.assemblies.size >= this.maxActive) return existing;
    const length = this.size(piece);
    const blocks = Math.ceil(length / BLOCK_SIZE);
    const started: Assembly = {
      data: Buffer.alloc(length),
      received: new Array<boolean>(blocks).fill(false),
      holders: Array.from({ length: blocks }, () => new Map<string, number>()),
      missing: blocks,
    };
    this.assemblies.set(piece, started);
    return started;
  }

  pick(peer: string, { order, peerHas, have, max, urgent = 0, soon = 0, now = 0, stuckAfterMs = 0, urgentWaitMs = 0, maxNew = Infinity }: PickOptions): BlockRequest[] {
    const out: BlockRequest[] = [];
    let started = 0;
    const take = (piece: number, a: Assembly, block: number) => {
      a.holders[block]!.set(peer, now);
      out.push({ piece, offset: block * BLOCK_SIZE, length: this.blockLength(piece, block) });
    };
    // First, pieces the player is about to need: a second copy of a block one other peer holds (the most
    // urgent at once, the rest of what start-up needs once it has waited). It comes before fresh blocks: a
    // peer that just delivered usually has room for one more request only, and a fresh block would always
    // take it, leaving the stuck one to the request timeout.
    const rescue = order.slice(0, Math.max(urgent, soon));
    rescue.forEach((piece, i) => {
      const a = this.assemblies.get(piece);
      if (a === undefined || have(piece) || !peerHas(piece)) return;
      const wait = i < urgent ? urgentWaitMs : stuckAfterMs;
      for (let b = 0; b < a.received.length && out.length < max; b++) {
        const holders = a.holders[b]!;
        const [asked] = [...holders.values()];
        if (!a.received[b] && holders.size === 1 && !holders.has(peer) && now - (asked as number) >= wait) take(piece, a, b);
      }
    });
    for (const piece of order) {
      if (out.length >= max) return out;
      if (have(piece) || !peerHas(piece)) continue;
      const fresh = !this.assemblies.has(piece);
      const a = this.assembly(piece, started < maxNew);
      if (a === undefined) continue;
      if (fresh) started++;
      for (let b = 0; b < a.received.length && out.length < max; b++) {
        if (!a.received[b] && a.holders[b]!.size === 0) take(piece, a, b);
      }
    }
    return out;
  }

  receive(peer: string, piece: number, offset: number, data: Uint8Array): Received {
    const a = this.assemblies.get(piece);
    const block = offset / BLOCK_SIZE;
    if (a === undefined || !Number.isInteger(block) || block >= a.received.length) return NOTHING;
    const holders = a.holders[block]!;
    if (a.received[block] || !holders.has(peer) || data.length !== this.blockLength(piece, block)) return NOTHING;
    a.data.set(data, offset);
    a.received[block] = true;
    holders.delete(peer);
    const alsoRequestedBy = [...holders.keys()];
    holders.clear();
    a.missing--;
    if (a.missing > 0) return { complete: undefined, alsoRequestedBy };
    this.assemblies.delete(piece);
    return { complete: a.data, alsoRequestedBy };
  }

  /** The peer left or choked us: its blocks are free for others. */
  release(peer: string): void {
    for (const a of this.assemblies.values()) for (const holders of a.holders) holders.delete(peer);
  }

  /** One request failed (timeout, cancelled): only that block is free again. */
  forget(peer: string, piece: number, offset: number): void {
    this.assemblies.get(piece)?.holders[offset / BLOCK_SIZE]?.delete(peer);
  }

  /** The piece failed its hash check: start it over. */
  reset(piece: number): void {
    this.assemblies.delete(piece);
  }

  active(): number[] {
    return [...this.assemblies.keys()];
  }
}
