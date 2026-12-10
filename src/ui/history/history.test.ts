import { describe, expect, it } from 'vitest';
import { createHistory, type Storage } from './history';

function memory(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}
const card = (id: string) => ({ id, kind: 'movie' as const, name: `Film ${id}` });

describe('createHistory', () => {
  it('remembers where each title was stopped and offers to resume it', () => {
    const history = createHistory(memory(), () => 1000);
    history.save({ card: card('a'), playKey: 'a', positionMs: 600_000, durationMs: 6_000_000 });
    expect(history.resumeAt('a')).toBe(600_000);
    expect(history.resumeAt('b')).toBe(0);
    expect(history.durationOf('a')).toBeGreaterThan(0);
    expect(history.durationOf('never played')).toBe(0);
  });

  it('does not offer to resume the first minute or the end credits', () => {
    const history = createHistory(memory(), () => 1000);
    history.save({ card: card('a'), playKey: 'a', positionMs: 30_000, durationMs: 6_000_000 });
    expect(history.resumeAt('a')).toBe(0);
    history.save({ card: card('b'), playKey: 'b', positionMs: 5_800_000, durationMs: 6_000_000 });
    expect(history.resumeAt('b')).toBe(0);
    expect(history.continueWatching().map((e) => e.card.id)).toEqual([]);
  });

  it('lists what is half-watched, most recent first, at most 20', () => {
    let now = 0;
    const history = createHistory(memory(), () => ++now);
    for (let i = 0; i < 25; i++) history.save({ card: card(String(i)), playKey: String(i), positionMs: 120_000, durationMs: 6_000_000 });
    history.save({ card: card('3'), playKey: '3', positionMs: 240_000, durationMs: 6_000_000 });
    const list = history.continueWatching();
    expect(list).toHaveLength(20);
    expect(list[0]).toMatchObject({ card: { id: '3' }, positionMs: 240_000 });
    expect(list[1]!.card.id).toBe('24');
  });

  it('keeps one entry per series, the episode watched last', () => {
    const history = createHistory(memory(), () => 1);
    const show = { id: 'tt2', kind: 'series' as const, name: 'The Office' };
    history.save({ card: show, playKey: 'tt2:1:1', positionMs: 300_000, durationMs: 1_300_000, episodeTitle: 'S1 E1' });
    history.save({ card: show, playKey: 'tt2:1:2', positionMs: 400_000, durationMs: 1_300_000, episodeTitle: 'S1 E2' });
    expect(history.continueWatching()).toHaveLength(1);
    expect(history.continueWatching()[0]).toMatchObject({ playKey: 'tt2:1:2', episodeTitle: 'S1 E2' });
    expect(history.resumeAt('tt2:1:2')).toBe(400_000);
  });

  it('remembers the torrent each title last played from', () => {
    const history = createHistory(memory(), () => 1);
    history.save({ card: card('a'), playKey: 'a', positionMs: 600_000, durationMs: 6_000_000, source: { magnet: 'magnet:?xt=urn:btih:x', release: 'R', height: 1080 } });
    expect(history.lastSource('a')).toEqual({ magnet: 'magnet:?xt=urn:btih:x', release: 'R', height: 1080 });
    expect(history.lastSource('b')).toBeUndefined();
  });

  it('survives a restart, and starts empty from missing, broken or blocked storage', () => {
    const store = memory();
    createHistory(store, () => 1).save({ card: card('a'), playKey: 'a', positionMs: 600_000, durationMs: 6_000_000 });
    expect(createHistory(store, () => 2).resumeAt('a')).toBe(600_000);
    store.data.set('bingeit.history', '{oops');
    expect(createHistory(store, () => 2).continueWatching()).toEqual([]);
    const blocked: Storage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    const h = createHistory(blocked, () => 1);
    expect(() => h.save({ card: card('a'), playKey: 'a', positionMs: 600_000, durationMs: 6_000_000 })).not.toThrow();
    expect(h.resumeAt('a')).toBe(600_000); // still works for this session
  });
});
