import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_TITLES, createCompanion, parseReport } from './companion';

describe('a report of what the Search tab found', () => {
  it('keeps what a poster and its caption need, and the id that opens it', () => {
    const body = JSON.stringify({ query: 'dune', titles: [{ id: 'tt1', kind: 'movie', name: 'Dune', year: '2021', poster: 'https://p/1', extra: 'x' }, { id: 'tt2', name: 'Dune 2' }] });
    expect(parseReport(body)).toEqual({ query: 'dune', titles: [{ id: 'tt1', kind: 'movie', name: 'Dune', year: '2021', poster: 'https://p/1' }, { id: 'tt2', kind: 'movie', name: 'Dune 2' }] });
  });

  it('leaves out titles without an id or a name, and keeps at most 30, with words of at most 300 characters', () => {
    const titles = [null, { id: 'a' }, { name: 'b' }, { id: 5, name: 'c' }, ...Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, name: 'n'.repeat(500) }))];
    const report = parseReport(JSON.stringify({ query: 'q', titles }));
    expect(report?.titles).toHaveLength(MAX_TITLES - 4); // the first 30 entries, four of them unusable
    expect(report?.titles[0]?.name).toHaveLength(300);
  });

  it('is not a report without a query and a list of titles, or as anything but JSON', () => {
    expect(parseReport('not json')).toBeUndefined();
    expect(parseReport('null')).toBeUndefined();
    expect(parseReport(JSON.stringify({ titles: [] }))).toBeUndefined();
    expect(parseReport(JSON.stringify({ query: '', titles: [] }))).toBeUndefined();
    expect(parseReport(JSON.stringify({ query: 'q', titles: 'x' }))).toBeUndefined();
  });
});

describe('the latest results, for search pages', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('answers at once with results newer than the page has; else when they come, to every page waiting', () => {
    const c = createCompanion(20_000);
    const first = c.report('dune', []);
    expect(first.n).toBe(1);
    const now = vi.fn();
    c.next(0, 20_000, now);
    expect(now).toHaveBeenCalledWith({ n: 1, query: 'dune', titles: [] });
    const phone = vi.fn();
    const laptop = vi.fn();
    c.next(1, 20_000, phone);
    c.next(1, 20_000, laptop);
    expect(phone).not.toHaveBeenCalled();
    c.report('blade', [{ id: 'b', kind: 'movie', name: 'Blade' }]);
    expect(phone).toHaveBeenCalledWith(expect.objectContaining({ n: 2, query: 'blade' }));
    expect(laptop).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    expect(phone).toHaveBeenCalledTimes(1); // its timer was cleared
  });

  it('answers with what it has once the page has waited long enough, never longer than its own limit', () => {
    const c = createCompanion(1000);
    const page = vi.fn();
    c.next(0, 60_000, page); // asks to wait a minute: held 1 s
    vi.advanceTimersByTime(999);
    expect(page).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(page).toHaveBeenCalledWith({ n: 0, query: '', titles: [] });
    const other = vi.fn();
    c.next(0, -5, other); // no wait at all
    vi.advanceTimersByTime(0);
    expect(other).toHaveBeenCalledTimes(1);
    c.report('x', []); // nobody waiting now: nothing answered twice
    expect(page).toHaveBeenCalledTimes(1);
  });
});
