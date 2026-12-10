import { describe, expect, it } from 'vitest';
import { BLOCK_SIZE, Picker } from './picker';

// 4 pieces of 2 blocks each, the last piece one short block.
const layout = { pieceLength: 2 * BLOCK_SIZE, pieceCount: 4, lastPieceLength: 100 };
const all = () => true;
const block = (n: number, size = BLOCK_SIZE) => Buffer.alloc(size, n);

describe('Picker', () => {
  it('requests blocks in priority order, skipping pieces we have or the peer lacks', () => {
    const picker = new Picker(layout);
    const picks = picker.pick('a', { order: [2, 0, 1, 3], peerHas: (p) => p !== 0, have: (p) => p === 1, max: 10 });
    expect(picks).toEqual([
      { piece: 2, offset: 0, length: BLOCK_SIZE },
      { piece: 2, offset: BLOCK_SIZE, length: BLOCK_SIZE },
      { piece: 3, offset: 0, length: 100 },
    ]);
  });

  it('gives each block to one peer, up to the max requests asked for', () => {
    const picker = new Picker(layout);
    expect(picker.pick('a', { order: [0, 1], peerHas: all, have: () => false, max: 3 })).toHaveLength(3);
    expect(picker.pick('b', { order: [0, 1], peerHas: all, have: () => false, max: 3 })).toEqual([
      { piece: 1, offset: BLOCK_SIZE, length: BLOCK_SIZE },
    ]);
  });

  it('assembles a piece from its blocks and hands it over once complete', () => {
    const picker = new Picker(layout);
    picker.pick('a', { order: [0], peerHas: all, have: () => false, max: 2 });
    expect(picker.receive('a', 0, 0, block(1))).toEqual({ complete: undefined, alsoRequestedBy: [] });
    const done = picker.receive('a', 0, BLOCK_SIZE, block(2));
    expect(done.complete).toEqual(Buffer.concat([block(1), block(2)]));
    expect(picker.active()).toEqual([]);
  });

  it('ignores blocks nobody asked for, duplicates and wrong sizes', () => {
    const picker = new Picker(layout);
    expect(picker.receive('a', 0, 0, block(1)).complete).toBeUndefined();
    picker.pick('a', { order: [0], peerHas: all, have: () => false, max: 2 });
    expect(picker.receive('a', 0, 0, block(1, 10)).complete).toBeUndefined();
    expect(picker.receive('a', 0, 3, block(1)).complete).toBeUndefined();
    picker.receive('a', 0, 0, block(1));
    expect(picker.receive('a', 0, 0, block(1)).complete).toBeUndefined();
    expect(picker.receive('a', 0, BLOCK_SIZE, block(2)).complete).toBeDefined();
  });

  it('frees a peer\'s requests when it leaves or chokes us, so others take them', () => {
    const picker = new Picker(layout);
    picker.pick('a', { order: [0], peerHas: all, have: () => false, max: 2 });
    picker.release('a');
    expect(picker.pick('b', { order: [0], peerHas: all, have: () => false, max: 2 })).toHaveLength(2);
  });

  it('with urgentWaitMs, asks a second peer for an urgent block only once it has waited that long', () => {
    const picker = new Picker(layout);
    picker.pick('slow', { order: [0, 1, 2, 3], peerHas: all, have: () => false, max: 10, now: 0 });
    const early = { order: [0, 1, 2, 3], peerHas: all, have: () => false, max: 10, urgent: 1, urgentWaitMs: 1000 };
    expect(picker.pick('fast', { ...early, now: 999 })).toEqual([]);
    expect(picker.pick('fast', { ...early, now: 1000 })).toEqual([
      { piece: 0, offset: 0, length: BLOCK_SIZE },
      { piece: 0, offset: BLOCK_SIZE, length: BLOCK_SIZE },
    ]);
  });

  it('in the urgent window, asks a second peer for blocks a slow peer still holds', () => {
    const picker = new Picker(layout);
    picker.pick('slow', { order: [0, 1, 2, 3], peerHas: all, have: () => false, max: 10 });
    const dup = picker.pick('fast', { order: [0, 1, 2, 3], peerHas: all, have: () => false, max: 10, urgent: 1 });
    expect(dup).toEqual([
      { piece: 0, offset: 0, length: BLOCK_SIZE },
      { piece: 0, offset: BLOCK_SIZE, length: BLOCK_SIZE },
    ]);
    // never a third copy, and never twice to the same peer
    expect(picker.pick('third', { order: [0], peerHas: all, have: () => false, max: 10, urgent: 1 })).toEqual([]);
    expect(picker.pick('fast', { order: [0], peerHas: all, have: () => false, max: 10, urgent: 1 })).toEqual([]);
    // the first copy to arrive wins; the other holder is told to cancel
    expect(picker.receive('fast', 0, 0, block(1)).alsoRequestedBy).toEqual(['slow']);
    expect(picker.receive('slow', 0, 0, block(1)).complete).toBeUndefined();
  });

  it('asks a second peer for a stuck block start-up needs before any fresh block, once it has waited long enough', () => {
    const picker = new Picker(layout);
    picker.pick('slow', { order: [0], peerHas: all, have: () => false, max: 2, now: 0 });
    const next = (now: number) => picker.pick('fast', { order: [0, 1], peerHas: all, have: () => false, max: 1, soon: 1, now, stuckAfterMs: 2000 });
    // Not stuck yet: a fresh block, as usual.
    expect(next(1000)).toEqual([{ piece: 1, offset: 0, length: BLOCK_SIZE }]);
    // Stuck: the urgent block comes first, even with fresh blocks left and room for only one.
    expect(next(2500)).toEqual([{ piece: 0, offset: 0, length: BLOCK_SIZE }]);
    expect(next(2600)).toEqual([{ piece: 0, offset: BLOCK_SIZE, length: BLOCK_SIZE }]);
    expect(next(2700)).toEqual([{ piece: 1, offset: BLOCK_SIZE, length: BLOCK_SIZE }]);
  });

  it('stops at max even with pieces left, and skips urgent pieces that are not active, owned or offered', () => {
    const picker = new Picker(layout);
    expect(picker.pick('a', { order: [0, 1, 2], peerHas: all, have: () => false, max: 2 })).toHaveLength(2);
    expect(picker.active()).toEqual([0]);
    const urgent = (o: Partial<Parameters<Picker['pick']>[1]>) =>
      picker.pick('b', { order: [3, 0], peerHas: all, have: () => false, max: 0, urgent: 2, ...o });
    expect(urgent({})).toEqual([]); // max 0
    expect(picker.pick('b', { order: [3, 0], peerHas: (p) => p !== 0, have: () => false, max: 5, urgent: 2 })).toEqual([
      { piece: 3, offset: 0, length: 100 },
    ]);
    expect(picker.pick('c', { order: [0], peerHas: all, have: (p) => p === 0, max: 5, urgent: 1 })).toEqual([]);
    expect(picker.pick('c', { order: [2], peerHas: all, have: () => false, max: 0, urgent: 1 })).toEqual([]);
  });

  it('frees one block when its request fails, leaving the peer\'s others', () => {
    const picker = new Picker(layout);
    picker.pick('a', { order: [0], peerHas: all, have: () => false, max: 2 });
    picker.forget('a', 0, BLOCK_SIZE);
    picker.forget('a', 3, 0); // not active: harmless
    expect(picker.pick('b', { order: [0], peerHas: all, have: () => false, max: 2 })).toEqual([
      { piece: 0, offset: BLOCK_SIZE, length: BLOCK_SIZE },
    ]);
  });

  it('starts a piece over after it fails its hash check', () => {
    const picker = new Picker(layout);
    picker.pick('a', { order: [0], peerHas: all, have: () => false, max: 2 });
    picker.receive('a', 0, 0, block(1));
    picker.receive('a', 0, BLOCK_SIZE, block(2));
    picker.reset(0);
    expect(picker.pick('b', { order: [0], peerHas: all, have: () => false, max: 2 })).toHaveLength(2);
    picker.reset(3); // not active: harmless
  });

  it('starts at most maxNew new pieces in one pick, while still filling started ones', () => {
    const picker = new Picker(layout);
    expect(picker.pick('a', { order: [0, 1, 2], peerHas: all, have: () => false, max: 1, maxNew: 1 })).toHaveLength(1);
    expect(picker.pick('a', { order: [0, 1, 2], peerHas: all, have: () => false, max: 10, maxNew: 0 })).toEqual([{ piece: 0, offset: BLOCK_SIZE, length: BLOCK_SIZE }]);
    expect(picker.active()).toEqual([0]);
  });

  it('caps how many pieces are being assembled at once', () => {
    const picker = new Picker({ ...layout, maxActive: 1 });
    expect(picker.pick('a', { order: [0, 1], peerHas: all, have: () => false, max: 10 })).toHaveLength(2);
    expect(picker.active()).toEqual([0]);
  });
});
