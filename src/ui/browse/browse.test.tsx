import { cleanup, render, screen } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TitleCard } from '../../shared/catalog/catalog';
import type { StreamOption } from '../../shared/catalog/streams';
import { LAYOUT, SIZE, u } from '../design/tokens';
import { AIM_MS, CALM_MS, WIDEN_MS } from '../design/motion';
import { BrowseTab, PREVIEW_REST_MS, REST_MS, type RowSpec } from './BrowseTab';
import { ROW_PATIENCE_MS } from './browse-state';
import { badgesFrom, runtimeText } from './meta';

const UP = 38, DOWN = 40, LEFT = 37, RIGHT = 39, OK = 13, BACK = 10009;
const press = (keyCode: number) => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode, cancelable: true }));
const card = (id: string, extra: Partial<TitleCard> = {}): TitleCard => ({ id, kind: 'movie', name: `Title ${id}`, poster: `p/${id}`, background: `b/${id}`, ...extra });
const focusedTile = () => document.querySelector('.tile.focused .fallback')?.textContent;
const hero = () => screen.getByTestId('hero');
const column = () => (document.querySelector('.column') as HTMLElement).style.transform;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount(rows: RowSpec[], extra: Partial<Parameters<typeof BrowseTab>[0]> = {}) {
  const onOpen = vi.fn();
  const onResume = vi.fn();
  const onUp = vi.fn();
  render(() => <BrowseTab rows={() => rows} onOpen={onOpen} onResume={onResume} onUp={onUp} {...extra} />);
  return { onOpen, onResume, onUp };
}

describe('BrowseTab', () => {
  it('shows the focused title at the top: kind, logo or name, meta, description', async () => {
    mount([{ id: 'a', title: 'Row A', items: [card('1', { logo: 'l/1', rating: 8.04, year: '2021', runtime: '155 min', genres: ['Action', 'Sci-Fi', 'Drama', 'War'], description: 'Spice' }), card('2', { kind: 'series' })] }]);
    expect(hero().querySelector('.kind')?.textContent).toBe('Film');
    expect(hero().querySelector('img.logo')?.getAttribute('src')).toBe('l/1');
    expect(hero().querySelector('.meta')?.textContent).toBe('8.020212 h 35 minAction · Sci-Fi · Drama');
    expect(hero().querySelector('.desc')?.textContent).toBe('Spice');
    press(RIGHT);
    vi.advanceTimersByTime(REST_MS); // the top section follows once focus rests
    expect(hero().querySelector('.title-text')?.textContent).toBe('Title 2'); // no logo: the name
    expect(hero().querySelector('.kind')?.textContent).toBe('Series');
  });

  it('widens the focused tile from the key that lands on it; the top section changes only once focus rests', () => {
    mount([{ id: 'a', title: 'Row A', items: [card('1'), card('2'), card('3'), card('4')] }]);
    const tiles = () => [...document.querySelectorAll('.tile')] as HTMLElement[];
    const at = () => tiles().map((t) => t.style.transform);
    const wide = () => tiles().map((t) => t.classList.contains('expanded'));
    const extra = SIZE.tileWideWidth - SIZE.tileWidth;
    expect(wide()).toEqual([true, false, false, false]);
    expect(at()).toEqual([0, 1, 2, 3].map((c) => `translateX(${u(c * LAYOUT.tileStep + (c > 0 ? extra : 0))})`));
    // Each key: the tile it lands on is wide at once, the tiles after it stand aside; the top section waits.
    press(RIGHT);
    expect(wide()).toEqual([false, true, false, false]);
    press(RIGHT);
    expect(focusedTile()).toBe('Title 3');
    expect(wide()).toEqual([false, false, true, false]);
    expect(at()).toEqual([0, 1, 2, 3].map((c) => `translateX(${u(c * LAYOUT.tileStep + (c > 2 ? extra : 0))})`));
    expect(hero().querySelector('.title-text')?.textContent).toBe('Title 1');
    vi.advanceTimersByTime(REST_MS - 1);
    expect(hero().querySelector('.title-text')?.textContent).toBe('Title 1');
    vi.advanceTimersByTime(1); // at rest
    expect(hero().querySelector('.title-text')?.textContent).toBe('Title 3');
  });

  it('closes the tile focus leaves as the next one opens, its picture staying until it has closed', () => {
    mount([{ id: 'a', title: 'Row A', items: [card('1'), card('2'), card('3')] }]);
    const tiles = () => [...document.querySelectorAll('.tile')] as HTMLElement[];
    const state = () => tiles().map((t) => [t.classList.contains('expanded'), t.classList.contains('closing'), !!t.querySelector('.wide')]);
    const still = [false, false, false]; // a tile that was not wide has nothing to close
    press(RIGHT);
    expect(state()).toEqual([[false, true, true], [true, false, true], still]);
    vi.advanceTimersByTime(WIDEN_MS);
    expect(state()).toEqual([still, [true, false, true], still]);
    press(LEFT);
    press(RIGHT); // back before it has closed: open again, not closing
    expect(state()).toEqual([[false, true, true], [true, false, true], still]);
    vi.advanceTimersByTime(WIDEN_MS);
    expect(state()).toEqual([still, [true, false, true], still]);
  });

  it('leaves the rows already drawn as they are when another row\'s titles arrive', async () => {
    let arrive: (list: TitleCard[]) => void = () => {};
    mount([
      { id: 'a', title: 'A', items: [card('1')] },
      { id: 'b', title: 'B', load: () => new Promise((done) => (arrive = done)) },
      { id: 'c', title: 'C', load: () => new Promise(() => undefined) },
    ]);
    const first = document.querySelector('.tile');
    arrive([card('2')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelectorAll('.tile').length).toBe(2);
    expect(document.querySelector('.tile')).toBe(first); // not made again: its image neither blanks nor reloads
  });

  it('fills from the top down: a row whose titles have come waits for the rows above it, and the top section never changes title', async () => {
    const arrive: Record<string, (list: TitleCard[]) => void> = {};
    const row = (id: string): RowSpec => ({ id, title: id, load: () => new Promise((done) => (arrive[id] = done)) });
    const onReady = vi.fn();
    mount([row('a'), row('b'), row('c')], { onReady });
    const shown = () => screen.getAllByTestId('row').map((r) => r.querySelectorAll('.tile').length);
    arrive.c?.([card('3')]);
    arrive.b?.([card('2')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(shown()).toEqual([0, 0, 0]); // both wait for the first row
    expect(screen.queryByTestId('hero')).toBeNull();
    expect(document.querySelector('.focus-ring')).toBeNull(); // nothing to ring on a row still loading
    expect(onReady).not.toHaveBeenCalled();
    arrive.a?.([card('1')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(shown()).toEqual([1, 1, 1]);
    expect(hero().querySelector('.title-text')?.textContent).toBe('Title 1');
    expect(document.querySelector('.focus-ring')).not.toBeNull();
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it('stops waiting for a row above that is late', async () => {
    mount([
      { id: 'a', title: 'A', load: () => new Promise(() => undefined) },
      { id: 'b', title: 'B', load: () => Promise.resolve([card('2')]) },
    ]);
    await vi.advanceTimersByTimeAsync(ROW_PATIENCE_MS - 1);
    expect(document.querySelector('.tile')).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(document.querySelectorAll('.tile').length).toBe(1);
    expect(hero().querySelector('.title-text')?.textContent).toBe('Title 2');
  });

  it('keeps a row drawn when its list is made again with the same titles, and draws it again when they or its heading change', () => {
    const [one, two, three] = [card('1'), card('2'), card('3')];
    const [rows, setRows] = createSignal<RowSpec[]>([{ id: 'a', title: 'A', items: [one, two] }]);
    render(() => <BrowseTab rows={rows} onOpen={() => {}} onUp={() => {}} />);
    const first = document.querySelector('.tile');
    setRows([{ id: 'a', title: 'A', items: [one, two] }]);
    expect(document.querySelector('.tile')).toBe(first);
    setRows([{ id: 'a', title: 'A', items: [one, three] }]);
    const second = document.querySelector('.tile');
    expect(second).not.toBe(first);
    setRows([{ id: 'a', title: 'Renamed', items: [one, three] }]);
    expect(document.querySelector('.row-title')?.textContent).toBe('Renamed');
    expect(document.querySelector('.tile')).not.toBe(second);
  });

  it('draws the focus ring once, still, where the focused tile sits; the row slides under it', () => {
    mount([
      { id: 'a', title: 'Row A', items: [card('1'), card('2'), card('3')] },
      { id: 'b', title: 'Row B', type: 'top10', items: [card('4'), card('5')] },
    ]);
    const rings = () => [...document.querySelectorAll('.focus-ring')] as HTMLElement[];
    expect(rings()).toHaveLength(1); // only in the focused row
    expect(rings()[0]?.closest('[data-testid="row"]')).toBe(screen.getAllByTestId('row')[0]);
    expect(rings()[0]?.classList.contains('widened')).toBe(true); // around the first tile, widened
    press(RIGHT);
    expect(rings()[0]?.style.transform).toBe(`translateX(${u(0)})`); // still: the strip moved instead
    expect(rings()[0]?.classList.contains('widened')).toBe(true); // and wide: the tile it lands on is wide at once
    press(DOWN); // a Top 10 row: the ring sits past the rank
    expect(rings()).toHaveLength(1);
    expect(rings()[0]?.closest('[data-testid="row"]')).toBe(screen.getAllByTestId('row')[1]);
    expect(rings()[0]?.style.transform).toBe(`translateX(${u(SIZE.rankWidth)})`);
  });

  it('moves the ring across a grid line, which does not slide', async () => {
    mount([{ id: 'g', title: 'Grid', type: 'grid', items: [card('1'), card('2'), card('3')] }]);
    await Promise.resolve();
    press(RIGHT); press(RIGHT);
    const ring = document.querySelector('.focus-ring') as HTMLElement;
    expect(ring.style.transform).toBe(`translateX(${u(2 * LAYOUT.tileStep)})`);
  });

  it('moves along a row and between rows, each row keeping its place, sliding rows under the top', () => {
    const { onOpen, onUp } = mount([
      { id: 'a', title: 'Row A', items: [card('1'), card('2'), card('3')] },
      { id: 'b', title: 'Row B', note: 'Because you watch Drama', items: [card('4'), card('5')] },
    ]);
    expect(focusedTile()).toBe('Title 1');
    expect(document.querySelector('.tile.focused')?.classList.contains('expanded')).toBe(true);
    press(RIGHT); press(RIGHT); press(RIGHT); // stops at the end
    expect(focusedTile()).toBe('Title 3');
    expect((document.querySelector('.strip') as HTMLElement).style.transform).toBe('translateX(calc(-632 * var(--u)))');
    press(DOWN);
    expect(focusedTile()).toBe('Title 4');
    expect(column()).toBe(`translateY(${u(-548)})`);
    expect(screen.getAllByTestId('row')[0]?.classList.contains('above')).toBe(true);
    expect(screen.getByText('Because you watch Drama')).toBeTruthy();
    press(LEFT); // already first
    press(DOWN); // already last
    press(UP);
    expect(focusedTile()).toBe('Title 3'); // remembered
    press(OK);
    expect(onOpen).toHaveBeenCalledWith(card('3'));
    press(UP);
    press(BACK);
    expect(onUp).toHaveBeenCalledTimes(2);
  });

  it('draws Top 10 ranks, Continue watching progress and kind chips; OK on Continue resumes', () => {
    const { onResume } = mount(
      [
        { id: 'c', title: 'Continue watching', type: 'continue', items: [card('9', { kind: 'series' })] },
        { id: 't', title: 'Top 10', type: 'top10', items: [card('1'), card('2', { kind: 'anime' })] },
      ],
      { kindChips: true, progressOf: (c) => (c.id === '9' ? { label: 'S1:E3 · 27 min left', fraction: 0.44 } : undefined) },
    );
    expect(document.querySelector('.cw')?.textContent).toBe('S1:E3 · 27 min left');
    expect((document.querySelector('.cw i') as HTMLElement).style.width).toBe('44%');
    press(OK);
    expect(onResume).toHaveBeenCalledWith(card('9', { kind: 'series' }));
    press(DOWN);
    expect([...document.querySelectorAll('.rank')].map((e) => e.textContent)).toEqual(['1', '2']);
    expect([...document.querySelectorAll('.kind-chip')].map((e) => e.textContent)).toEqual(['SERIES', 'ANIME']);
    press(RIGHT);
    expect((document.querySelectorAll('.strip')[1] as HTMLElement).style.transform).toBe('translateX(calc(-426 * var(--u)))');
  });

  it('opens Continue watching like any row when there is no resume', () => {
    const onOpen = vi.fn();
    render(() => <BrowseTab rows={() => [{ id: 'c', title: 'Continue', type: 'continue', items: [card('9')] }]} onOpen={onOpen} onUp={() => {}} />);
    press(OK);
    expect(onOpen).toHaveBeenCalled();
  });

  it('loads rows when shown, with skeletons meanwhile, leaving out rows that come back empty or fail', async () => {
    let finish: (l: TitleCard[]) => void = () => {};
    const load = vi.fn(() => new Promise<TitleCard[]>((r) => (finish = r)));
    mount([
      { id: 'a', title: 'Slow', load },
      { id: 'b', title: 'Empty', load: () => Promise.resolve([]) },
      { id: 'c', title: 'Broken', load: () => Promise.reject(new Error('offline')) },
      { id: 'd', title: 'Plain' },
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('hero')).toBeNull(); // nothing to show yet
    press(RIGHT); press(OK); // nothing loaded: nothing happens
    finish([card('1')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getAllByTestId('row').map((r) => r.querySelector('h3')?.textContent)).toEqual(['Slow', 'Plain']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shows the top section for the first loaded row while focus is on one still loading', async () => {
    mount([
      { id: 'a', title: 'Loading', load: () => new Promise(() => {}) },
      { id: 'b', title: 'Ready', items: [card('7')] },
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(hero().querySelector('.title-text')?.textContent).toBe('Title 7');
  });

  it('starts the trailer only after focus rests on a tile, and only there', async () => {
    const preview = vi.fn((c: TitleCard) => <i data-testid="preview">{c.id}</i>);
    mount([{ id: 'a', title: 'A', items: [card('1', { trailers: ['yt1'] }), card('2', { trailers: ['yt2'] }), card('3')] }], { preview });
    press(RIGHT);
    await vi.advanceTimersByTimeAsync(PREVIEW_REST_MS - 100);
    press(LEFT); // moved on before the rest: nothing loaded for tile 2
    await vi.advanceTimersByTimeAsync(PREVIEW_REST_MS);
    expect(screen.getByTestId('preview').textContent).toBe('1');
    expect(preview.mock.calls.map((c) => c[0].id)).toEqual(['1']);
    press(RIGHT); press(RIGHT); // tile 3 has no trailer
    await vi.advanceTimersByTimeAsync(PREVIEW_REST_MS);
    expect(screen.queryByTestId('preview')).toBeNull();
  });

  it('pauses a preview when focus moves on and removes it at the next rest, not on the key (on the TV that costs ~150 ms)', async () => {
    const actives: Array<() => boolean> = [];
    const preview = vi.fn((c: TitleCard, active: () => boolean) => {
      actives.push(active);
      return <i data-testid="preview">{c.id}</i>;
    });
    mount([{ id: 'a', title: 'A', items: [card('1', { trailers: ['yt1'] }), card('2', { trailers: ['yt2'] }), card('3')] }], { preview });
    await vi.advanceTimersByTimeAsync(PREVIEW_REST_MS);
    expect(screen.getByTestId('preview').textContent).toBe('1');
    expect(actives[0]?.()).toBe(true);
    press(RIGHT);
    expect(screen.getByTestId('preview').textContent).toBe('1'); // still there, paused, its tile no longer wide
    expect(actives[0]?.()).toBe(false);
    press(LEFT); // back before the next rest: the same preview plays on
    expect(actives[0]?.()).toBe(true);
    press(RIGHT);
    await vi.advanceTimersByTimeAsync(PREVIEW_REST_MS); // the next rest: tile 2's preview replaces it
    expect(screen.getAllByTestId('preview').map((e) => e.textContent)).toEqual(['2']);
  });

  it('adds quality badges to the top section once focus rests, ignoring a lookup that fails', async () => {
    const badgesOf = vi.fn((c: TitleCard) => (c.id === '1' ? Promise.resolve(['4K', 'HDR']) : Promise.reject(new Error('x'))));
    mount([{ id: 'a', title: 'A', items: [card('1'), card('2')] }], { badgesOf });
    await vi.advanceTimersByTimeAsync(800);
    expect([...hero().querySelectorAll('.badge')].map((b) => b.textContent)).toEqual(['4K', 'HDR']);
    press(RIGHT);
    await vi.advanceTimersByTimeAsync(800);
    expect(hero().querySelectorAll('.badge')).toHaveLength(0);
  });

  it('keeps the top section quiet without a badge lookup', async () => {
    mount([{ id: 'a', title: 'A', items: [card('1')] }]);
    await vi.advanceTimersByTimeAsync(800);
    expect(hero().querySelectorAll('.badge')).toHaveLength(0);
  });

  it('gives the keys to a header above the rows until Down, and Up returns to it', () => {
    const key = vi.fn((a: string) => a === 'right');
    const { onUp } = mount([{ id: 'a', title: 'A', items: [card('1')] }], {
      header: { height: 104, element: (focused) => <div data-testid="header">{focused() ? 'on' : 'off'}</div>, key },
    });
    expect(screen.getByTestId('header').textContent).toBe('on');
    expect(focusedTile()).toBeUndefined();
    press(RIGHT);
    expect(key).toHaveBeenCalledWith('right');
    press(DOWN);
    expect(screen.getByTestId('header').textContent).toBe('off');
    expect(column()).toBe('translateY(calc(-104 * var(--u)))');
    press(UP);
    expect(screen.getByTestId('header').textContent).toBe('on');
    press(UP);
    press(BACK);
    expect(onUp).toHaveBeenCalledTimes(2);
  });

  it('stays on the header when there are no rows to go down to', () => {
    mount([], { header: { height: 104, element: () => <div data-testid="header" />, key: () => false } });
    press(DOWN);
    press(OK); // nothing to open
    expect(column()).toBe(`translateY(${u(0)})`);
  });

  it('follows rows that change, keeping focus inside them', () => {
    const [rows, setRows] = createSignal<RowSpec[]>([
      { id: 'a', title: 'A', items: [card('1')] },
      { id: 'b', title: 'B', items: [card('2')] },
    ]);
    render(() => <BrowseTab rows={rows} onOpen={() => {}} onUp={() => {}} />);
    press(DOWN);
    setRows([{ id: 'a', title: 'A', items: [card('1')] }]);
    expect(focusedTile()).toBe('Title 1');
  });
});

describe('BrowseTab grids', () => {
  it('lays a grid out five across under one title line, keeping the column moving down, no widening or preview', async () => {
    const preview = vi.fn(() => <i />);
    const list = Array.from({ length: 12 }, (_, n) => card(String(n), { trailers: ['yt'] }));
    const { onOpen } = mount([{ id: 'g', title: 'Romance · 12 titles', type: 'grid', items: list }], { preview });
    const rows = screen.getAllByTestId('row');
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.querySelector('h3')?.textContent ?? '')).toEqual(['Romance · 12 titles', '', '']);
    expect(rows.map((r) => (r as HTMLElement).style.top)).toEqual(['calc(0 * var(--u))', 'calc(592 * var(--u))', 'calc(1090 * var(--u))']);
    press(RIGHT); press(RIGHT); press(RIGHT);
    press(DOWN);
    expect(focusedTile()).toBe('Title 8');
    expect(document.querySelector('.tile.focused')?.classList.contains('expanded')).toBe(false);
    expect(column()).toBe('translateY(calc(-592 * var(--u)))');
    press(DOWN); // the last line has two: the column is kept inside it
    expect(focusedTile()).toBe('Title 11');
    press(RIGHT); press(RIGHT); press(RIGHT); press(RIGHT); // stops at the end of the line
    press(OK);
    expect(onOpen).toHaveBeenCalledWith(list[11]);
    await vi.advanceTimersByTimeAsync(PREVIEW_REST_MS);
    expect(preview).not.toHaveBeenCalled();
    expect((document.querySelector('.strip') as HTMLElement).style.transform).toBe(`translateX(${u(0)})`);
  });

  it('shows a loading grid as one skeleton line, and the empty state when there is nothing', async () => {
    mount([{ id: 'g', title: 'Finding titles…', type: 'grid', load: () => new Promise(() => {}) }]);
    expect(screen.getAllByTestId('row')).toHaveLength(1);
    cleanup();
    mount([{ id: 'g', title: 'My List', type: 'grid', items: [] }], { empty: <p>Nothing yet</p> });
    expect(screen.getByTestId('empty').textContent).toBe('Nothing yet');
  });
});

describe('BrowseTab loading ahead', () => {
  const bg = (id: string) => `https://images.metahub.space/background/medium/${id}/img`;
  const small = (id: string) => `https://images.metahub.space/background/small/${id}/img`;
  const film = (id: string, extra: Partial<TitleCard> = {}) => card(id, { background: bg(id), ...extra });

  it('fetches a title\'s images once focus pauses on it, before it widens; a skim past fetches nothing', () => {
    const preload = { now: vi.fn(), ahead: vi.fn(), fetch: vi.fn() };
    mount([{ id: 'a', title: 'A', items: [film('1', { logo: 'l/1' }), film('2'), film('3', { logo: 'l/3' })] }], { preload });
    expect(preload.now).toHaveBeenCalledWith([small('1'), bg('1'), 'l/1']); // the first title, at once
    preload.now.mockClear();
    press(RIGHT);
    vi.advanceTimersByTime(AIM_MS - 1);
    press(RIGHT); // moved on before the pause: the second title is not fetched
    vi.advanceTimersByTime(AIM_MS - 1);
    expect(preload.now).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(preload.now.mock.calls).toEqual([[[small('3'), bg('3'), 'l/3']]]);
  });

  it('readies, after each rest, the titles one key away in full, and fetches the small backdrop of every title in reach', () => {
    const preload = { now: vi.fn(), ahead: vi.fn(), fetch: vi.fn() };
    const row = (id: string, n: number) => ({ id, title: id, items: Array.from({ length: n }, (_, k) => film(`${id}${k}`)) });
    const rows: RowSpec[] = [row('a', 2), row('b', 14), { id: 'c', title: 'c', items: [card('plain')] }, { ...row('d', 2), type: 'grid' }, { id: 'e', title: 'e', load: () => new Promise(() => undefined) }];
    mount(rows, { preload });
    press(DOWN);
    for (let k = 0; k < 7; k++) press(RIGHT);
    vi.advanceTimersByTime(REST_MS);
    preload.ahead.mockClear();
    vi.advanceTimersByTime(CALM_MS - 1);
    expect(preload.ahead).not.toHaveBeenCalled(); // not while the tile is still widening
    vi.advanceTimersByTime(1);
    // The small backdrop of every title in reach is fetched, nearest row first: five tiles each side of each
    // row's place, in this row, the one below, the one above. A grid's tiles do not widen, and a row still
    // loading has none yet.
    expect(preload.fetch.mock.lastCall?.[0]).toEqual([...['b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9', 'b10', 'b11', 'b12'].map(small), undefined, small('a0'), small('a1')]);
    // The titles one key away are readied in full: each side, then where Up and Down land (small, full, logo: none here).
    expect(preload.ahead.mock.lastCall?.[0]).toEqual([small('b6'), bg('b6'), undefined, small('b8'), bg('b8'), undefined, small('a0'), bg('a0'), undefined, undefined, 'b/plain', undefined]);
    press(DOWN);
    vi.advanceTimersByTime(REST_MS + CALM_MS);
    // From the row below: itself, the row above, the one above that; the grid below it and the row still loading have none.
    expect(preload.fetch.mock.lastCall?.[0]).toEqual([undefined, ...['b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9', 'b10', 'b11', 'b12', 'a0', 'a1'].map(small)]);
  });

  it('on a lite build readies only the small backdrops and logos one key away, and loads posters lazily', () => {
    vi.stubEnv('BINGEIT_LITE', '1');
    const preload = { now: vi.fn(), ahead: vi.fn(), fetch: vi.fn() };
    mount([{ id: 'a', title: 'A', items: [film('1', { logo: 'l/1' }), film('2', { logo: 'l/2' }), film('3')] }], { preload });
    vi.advanceTimersByTime(REST_MS + CALM_MS);
    // No full 1920x1080 backdrop decoded ahead (about 8 MB each): it still comes when focus lands (`now`).
    expect(preload.ahead.mock.lastCall?.[0]).toEqual([small('2'), 'l/2']);
    expect(preload.now).toHaveBeenCalledWith([small('1'), bg('1'), 'l/1']);
    const poster = document.querySelector('.tile img') as HTMLImageElement;
    expect(poster.getAttribute('loading')).toBe('lazy');
    expect(poster.getAttribute('decoding')).toBe('async');
    vi.unstubAllEnvs();
  });

  it('opens a widened tile on its picture: the small backdrop under the full one, the poster dissolving over them', () => {
    mount([{ id: 'a', title: 'A', items: [film('1'), card('2'), { id: '3', kind: 'movie', name: 'No poster' }] }]);
    vi.advanceTimersByTime(REST_MS);
    expect([...document.querySelectorAll('.wide .wide-in .bgimg')].map((i) => i.getAttribute('src'))).toEqual([small('1'), bg('1')]);
    expect(document.querySelector('.wide .wide-in .over')?.getAttribute('src')).toBe('p/1');
    press(RIGHT);
    vi.advanceTimersByTime(REST_MS);
    expect([...document.querySelectorAll('.wide .bgimg')].map((i) => i.getAttribute('src'))).toEqual(['b/2']);
    press(RIGHT);
    vi.advanceTimersByTime(REST_MS);
    expect(document.querySelector('.tile.expanded .wide')).not.toBeNull();
    expect(document.querySelector('.wide .over')).toBeNull();
  });

  it('shows a picture that is already loaded at once, without fading it in; one still loading fades in when it arrives', async () => {
    const loaded = new Set<string>([small('1'), 'broken']);
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockImplementation(function (this: HTMLImageElement) {
      return loaded.has(this.getAttribute('src') as string);
    });
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockImplementation(function (this: HTMLImageElement) {
      return this.getAttribute('src') === 'broken' ? 0 : 480;
    });
    mount([{ id: 'a', title: 'A', items: [film('1'), card('2', { background: 'broken' })] }]);
    vi.advanceTimersByTime(REST_MS);
    await Promise.resolve();
    const [first, full] = [...document.querySelectorAll('.wide .bgimg')] as HTMLImageElement[];
    expect([...(first as HTMLImageElement).classList]).toEqual(expect.arrayContaining(['in', 'still']));
    expect((full as HTMLImageElement).classList.contains('in')).toBe(false);
    full?.dispatchEvent(new Event('load'));
    expect([...(full as HTMLImageElement).classList]).toContain('in');
    expect((full as HTMLImageElement).classList.contains('still')).toBe(false);
    // A poster, elsewhere, fades in as before even when it is already there.
    expect(document.querySelector('img.poster')?.classList.contains('in')).toBe(false);
    press(RIGHT);
    vi.advanceTimersByTime(REST_MS);
    await Promise.resolve();
    expect(document.querySelector('.wide .bgimg')?.classList.contains('in')).toBe(false); // one that failed is not shown
    vi.restoreAllMocks();
  });

  it('uses the page\'s own preloader by default', () => {
    expect(() => mount([{ id: 'a', title: 'A', items: [film('1')] }])).not.toThrow();
  });
});

describe('BrowseTab edges', () => {
  it('ignores keys with no rows at all', () => {
    const { onOpen } = mount([]);
    press(LEFT); press(OK);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('fades images in once loaded and hides ones that fail', () => {
    mount([{ id: 'a', title: 'A', items: [card('1')] }]);
    const [first, second] = [...document.querySelectorAll('img.poster')] as HTMLImageElement[];
    first?.dispatchEvent(new Event('load'));
    expect(first?.classList.contains('in')).toBe(true);
    hero().querySelector('img')?.dispatchEvent(new Event('error'));
    expect(hero().querySelector('img')?.classList.contains('broken')).toBe(true);
    expect(second).toBeUndefined();
  });
});

describe('meta', () => {
  it('writes running times in hours and minutes, or nothing', () => {
    expect([runtimeText('155 min'), runtimeText('47 min'), runtimeText(''), runtimeText(undefined)]).toEqual(['2 h 35 min', '47 min', '', '']);
  });

  it('derives badges from the best version', () => {
    const s = (height: number, extra: Partial<StreamOption> = {}): StreamOption => ({ infoHash: 'x', quality: '1080p', height, seeds: 1, release: 'r', ...extra });
    expect(badgesFrom([])).toEqual([]);
    expect(badgesFrom([s(2160, { hdr: 'hdr10', audio: 'eac3' })])).toEqual(['4K', 'HDR', '5.1']);
    expect(badgesFrom([s(1080, { audio: 'aac' })])).toEqual(['HD']);
    expect(badgesFrom([s(480, { audio: 'truehd' })])).toEqual(['SD', '5.1']);
    expect(badgesFrom([s(720, { audio: 'ac3' })])).toEqual(['HD', '5.1']);
    expect(badgesFrom([s(720, { audio: 'dts' })])).toEqual(['HD', '5.1']);
  });
});
