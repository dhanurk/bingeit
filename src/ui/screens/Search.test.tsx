import { cleanup, render, screen } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Kind, TitleCard } from '../../shared/catalog/catalog';
import { LAYOUT, u } from '../design/tokens';
import { Search } from './Search';
import type { AskedSearch } from './search-state';

const UP = 38, DOWN = 40, LEFT = 37, RIGHT = 39, OK = 13, BACK = 10009;
const press = (keyCode: number) => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode, cancelable: true }));
const times = (n: number, k: number) => { for (let i = 0; i < n; i++) press(k); };
const card = (id: string, kind: Kind = 'movie'): TitleCard => ({ id, kind, name: `Title ${id}`, poster: `p/${id}` });
const query = () => screen.getByTestId('query').textContent;
const header = () => document.querySelector('.search-right h2')?.textContent;
const focusedKey = () => document.querySelector('.key.focused')?.textContent;
const focusedResult = () => screen.getAllByTestId('result').findIndex((r) => r.classList.contains('focused'));
const lists = (k: Kind) => Promise.resolve(Array.from({ length: 12 }, (_, i) => card(`${k}${i}`, k)));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount(search = vi.fn((_q: string) => Promise.resolve<TitleCard[]>([])), recent: string[] = [], asked?: () => AskedSearch | undefined, askedOpen?: () => { id: string; n: number } | undefined) {
  const onOpen = vi.fn();
  const onUp = vi.fn();
  const onSearched = vi.fn();
  const onResults = vi.fn();
  const [list] = createSignal(recent);
  render(() => <Search catalog={{ search, list: vi.fn(lists) }} recent={list} onSearched={onSearched} onOpen={onOpen} onUp={onUp} asked={asked} askedOpen={askedOpen} onResults={onResults} />);
  return { search, onOpen, onUp, onSearched, onResults };
}

describe('Search', () => {
  it('shows popular films and series mixed before anything is typed, with names and kinds', async () => {
    mount();
    await vi.advanceTimersByTimeAsync(0);
    expect(header()).toBe('Popular right now');
    const names = screen.getAllByTestId('result').map((r) => r.querySelector('.name')?.textContent);
    expect(names.slice(0, 6)).toEqual(['Title movie0', 'Title movie1', 'Title movie2', 'Title movie3', 'Title movie4', 'Title series0']);
    expect(names).toHaveLength(15);
    expect(document.querySelector('.kind-chip')?.textContent).toBe('SERIES');
    expect(document.querySelector('.ph')?.textContent).toBe('Films, series, anime, people');
    expect(document.querySelector('.cursor')).toBeTruthy();
  });

  it('types words asked from a laptop, searches, and puts focus on the first title for the remote', async () => {
    const [asked, setAsked] = createSignal<AskedSearch | undefined>({ text: 'dune', n: 1 }); // asked as the tab opens
    const { search, onOpen } = mount(vi.fn((q: string) => Promise.resolve(q === 'none' ? [] : [card(`${q}1`), card(`${q}2`)])), [], asked);
    expect(query()).toBe('dune');
    await vi.advanceTimersByTimeAsync(400);
    expect(search).toHaveBeenCalledWith('dune');
    expect(focusedResult()).toBe(0);
    press(RIGHT);
    press(OK);
    expect(onOpen).toHaveBeenCalledWith(card('dune2'));
    setAsked({ text: 'dune', n: 2 }); // the same words again, focus elsewhere: back to the first title at once
    expect(focusedResult()).toBe(0);
    setAsked({ text: 'none', n: 3 }); // nothing found: focus stays on the keyboard
    await vi.advanceTimersByTimeAsync(400);
    expect(focusedKey()).toBe('a');
    setAsked({ text: 'none', n: 4 }); // and again: still nothing to go to
    expect(focusedKey()).toBe('a');
    setAsked({ text: 'blade', n: 4 }); // a search that is still on its way when the same words come again
    setAsked({ text: 'blade', n: 5 });
    await vi.advanceTimersByTimeAsync(400);
    expect(focusedResult()).toBe(0);
  });

  it('tells what each search found, and opens a title it found when asked from elsewhere (a poster on a phone)', async () => {
    const [asked, setAsked] = createSignal<AskedSearch | undefined>(undefined);
    const [open, setOpen] = createSignal<{ id: string; n: number } | undefined>(undefined);
    const { onResults, onOpen } = mount(vi.fn((q: string) => Promise.resolve([card(`${q}1`), card(`${q}2`)])), [], asked, open);
    setAsked({ text: 'dune', n: 1 });
    await vi.advanceTimersByTimeAsync(400);
    expect(onResults).toHaveBeenCalledWith('dune', [card('dune1'), card('dune2')]);
    setOpen({ id: 'dune2', n: 2 });
    expect(onOpen).toHaveBeenCalledWith(card('dune2'));
    setOpen({ id: 'gone', n: 3 }); // not among the titles shown (a newer search replaced them): nothing opens
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('types on six columns of keys and searches after a pause', async () => {
    const { search } = mount(vi.fn((_q: string) => Promise.resolve([card('d1'), card('d2', 'series')])));
    expect(focusedKey()).toBe('a');
    times(3, RIGHT); press(OK); // d
    times(3, DOWN); press(LEFT); press(OK); // u
    press(UP); press(LEFT); press(OK); // n
    times(2, UP); times(3, RIGHT); press(OK); // e
    expect(query()).toBe('dune');
    expect(header()).toBe('Searching…');
    expect(search).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(search).toHaveBeenLastCalledWith('dune');
    expect(header()).toBe('Results for “dune” · 2 titles');
  });

  it('has digits, then Space, Delete and Clear, two keys wide', () => {
    mount();
    times(5, DOWN); times(5, RIGHT); press(OK); // 0
    press(DOWN); // to the wide keys: the last column lands on Clear
    expect(focusedKey()).toBe('Clear');
    times(3, LEFT); // stops at Space
    press(OK);
    expect(query()).toBe('0 ');
    press(RIGHT); press(OK); // Delete
    expect(query()).toBe('0');
    press(RIGHT); press(OK); // Clear
    expect(query()).toBe('');
    press(UP); // from Clear up to the digits' last two columns
    expect(focusedKey()).toBe('9');
    press(DOWN); press(LEFT);
    press(UP); // from Delete
    expect(focusedKey()).toBe('7');
    press(DOWN); press(DOWN); // no recent searches: stays
    expect(focusedKey()).toBe('⌫ Delete');
  });

  it('moves right off the keyboard into the results and around them, and back', async () => {
    const found = Array.from({ length: 12 }, (_, i) => card(String(i)));
    const { onOpen, onSearched, onUp } = mount(vi.fn(() => Promise.resolve(found)));
    press(OK); // a
    await vi.advanceTimersByTimeAsync(400);
    times(6, RIGHT);
    expect(focusedResult()).toBe(0);
    expect(document.querySelector('.cursor')).toBeNull();
    times(5, RIGHT); // stops at the line's end
    expect(focusedResult()).toBe(4);
    press(DOWN); press(DOWN);
    expect(focusedResult()).toBe(9); // nothing under column five on the last line
    expect((document.querySelector('.grid') as HTMLElement).style.transform).toBe(`translateY(${u(0)})`); // the second line is in view
    times(3, LEFT); press(DOWN);
    expect(focusedResult()).toBe(11);
    expect((document.querySelector('.grid') as HTMLElement).style.transform).toBe(`translateY(${u(-LAYOUT.searchRowStep)})`); // the third line scrolls
    press(UP); press(UP);
    press(OK);
    expect(onSearched).toHaveBeenCalledWith('a');
    expect(onOpen).toHaveBeenCalledWith(found[1]);
    press(UP); // the top line: up to the tabs
    expect(onUp).toHaveBeenCalledTimes(1);
    times(2, LEFT); // back to the keyboard, on the key it left
    expect(focusedKey()).toBe('f');
  });

  it('opens a popular title without remembering a search', async () => {
    const { onOpen, onSearched } = mount();
    await vi.advanceTimersByTimeAsync(0);
    times(6, RIGHT);
    press(OK);
    expect(onOpen).toHaveBeenCalled();
    expect(onSearched).not.toHaveBeenCalled();
  });

  it('offers recent searches under the keyboard, and searches one again', async () => {
    const { search } = mount(vi.fn(() => Promise.resolve([card('x')])), ['dune', 'one piece']);
    expect([...document.querySelectorAll('.recent .chip')].map((c) => c.textContent)).toEqual(['dune', 'one piece']);
    times(7, DOWN); // past the keyboard to the chips
    expect(document.querySelector('.recent .chip.focused')?.textContent).toBe('dune');
    press(RIGHT); press(RIGHT); press(LEFT); press(RIGHT);
    press(OK);
    expect(query()).toBe('one piece');
    expect(focusedKey()).toBe('Space'); // back on the keyboard, where it left it
    await vi.advanceTimersByTimeAsync(400);
    expect(search).toHaveBeenCalledWith('one piece');
    expect(document.querySelector('.recent')).toBeNull(); // hidden while typing
    times(7, DOWN); // while typing, no chips below: stays on Space
    press(UP);
    expect(focusedKey()).toBe('5');
  });

  it('ignores keys a zone has no use for (Play/Pause)', async () => {
    const PLAY = 10252;
    const { onOpen } = mount(undefined, ['dune']);
    await vi.advanceTimersByTimeAsync(0);
    press(PLAY); // keyboard
    times(7, DOWN); press(PLAY); // recent searches
    press(UP); times(6, UP); times(6, RIGHT); press(PLAY); // results
    expect(query()).toBe('');
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('leaves the chips upward for the keyboard', () => {
    mount(undefined, ['dune']);
    times(7, DOWN);
    press(UP);
    expect(focusedKey()).toBe('Space');
  });

  it('says when nothing matched or search failed, and shows only the latest answer', async () => {
    let answer: (r: TitleCard[]) => void = () => {};
    const search = vi
      .fn()
      .mockImplementationOnce(() => new Promise<TitleCard[]>((r) => (answer = r)))
      .mockImplementationOnce(() => Promise.resolve([]))
      .mockImplementationOnce(() => Promise.reject(new Error('offline')))
      .mockImplementationOnce(() => new Promise<TitleCard[]>((_r, reject) => setTimeout(() => reject(new Error('late')), 1000)))
      .mockImplementationOnce(() => Promise.resolve([card('new')]));
    mount(search);
    press(OK);
    await vi.advanceTimersByTimeAsync(400);
    press(OK);
    await vi.advanceTimersByTimeAsync(400);
    answer([card('late')]); // an older search answering after the newer one
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByRole('status').textContent).toBe('Nothing found for “aa”. Try fewer letters, or a person\'s name.');
    press(OK);
    await vi.advanceTimersByTimeAsync(400);
    expect(screen.getByRole('alert').textContent).toContain('Search is not available right now.');
    press(OK);
    await vi.advanceTimersByTimeAsync(400);
    press(OK); // overtakes the one that will fail late
    await vi.advanceTimersByTimeAsync(1500);
    expect(header()).toBe('Results for “aaaaa” · 1 title');
    times(6, DOWN); times(2, RIGHT); press(OK); // Clear: back to popular, nothing pending
    expect(query()).toBe('');
  });

  it('searches nothing anew when only a space comes or goes, except to try a failed search again', async () => {
    const search = vi.fn().mockResolvedValueOnce([card('x')]).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([card('y')]);
    mount(search);
    press(OK); // a
    await vi.advanceTimersByTimeAsync(400);
    times(6, DOWN); press(OK); // Space
    expect(query()).toBe('a ');
    expect(header()).toBe('Results for “a” · 1 title'); // the same search, already made
    await vi.advanceTimersByTimeAsync(400);
    expect(search).toHaveBeenCalledTimes(1);
    times(6, UP); press(OK); // another word: a new search, which fails
    await vi.advanceTimersByTimeAsync(400);
    expect(screen.getByRole('alert')).toBeTruthy();
    times(6, DOWN); press(OK); // Space again
    await vi.advanceTimersByTimeAsync(400);
    expect(search).toHaveBeenCalledTimes(3);
    expect(search).toHaveBeenLastCalledWith('a a');
    expect(header()).toBe('Results for “a a” · 1 title');
  });

  it('keeps focus on a title when the results change under it, and returns it to the keyboard when none are left', async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => card(String(i)));
    const search = vi.fn().mockResolvedValueOnce(many(12)).mockResolvedValueOnce(many(3)).mockResolvedValueOnce([]).mockResolvedValueOnce(many(4)).mockRejectedValueOnce(new Error('offline'));
    const { onOpen } = mount(search);
    press(OK);
    await vi.advanceTimersByTimeAsync(400);
    press(OK); // another letter, and into the first search's results while the second is on its way
    times(6, RIGHT); press(DOWN); press(RIGHT);
    expect(focusedResult()).toBe(6);
    await vi.advanceTimersByTimeAsync(400);
    expect(focusedResult()).toBe(0); // the first of the new ones
    press(LEFT); press(OK); press(RIGHT); // again, and this time nothing is found
    await vi.advanceTimersByTimeAsync(400);
    expect(screen.getByRole('status').textContent).toContain('Nothing found');
    expect(focusedKey()).toBe('f');
    press(OK);
    await vi.advanceTimersByTimeAsync(400);
    press(OK); press(RIGHT); // into those four while the next search fails
    expect(focusedResult()).toBe(0);
    await vi.advanceTimersByTimeAsync(400);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(focusedKey()).toBe('f');
    press(RIGHT); // no titles to go to: the last results are not on show
    expect(focusedKey()).toBe('f');
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('leaves for the tabs with Back or Up from the top row, and copes with popular titles failing to load', async () => {
    const onUp = vi.fn();
    render(() => <Search catalog={{ search: vi.fn(), list: vi.fn(() => Promise.reject(new Error('x'))) }} recent={() => []} onSearched={() => {}} onOpen={() => {}} onUp={onUp} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(header()).toBe('');
    times(8, RIGHT); // nothing to the right: stays on the keyboard
    expect(focusedKey()).toBe('f');
    press(UP);
    press(BACK);
    expect(onUp).toHaveBeenCalledTimes(2);
  });
});
