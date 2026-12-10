// The Search tab, apart from how it is drawn: what is typed, the search it starts after a pause, what the
// right side shows, where focus is and what each key does. Shared by the DOM screen (Search.tsx) and the
// WebGL one (src/tv/search/Search.tsx).
import { createEffect, createSignal, on, onCleanup, onMount } from 'solid-js';
import type { Catalog, TitleCard } from '../../shared/catalog/catalog';
import type { Action } from '../remote/keys';

/** Six columns of letters and digits, as on Netflix's TV keyboard; then Space, Delete and Clear, each two wide. */
export const KEY_COLUMNS = 6;
export const LETTERS = [...'abcdefghijklmnopqrstuvwxyz1234567890'];
const ACTIONS = ['Space', 'Delete', 'Clear'] as const;
export const KEYS: string[] = [...LETTERS, ...ACTIONS];
export const KEY_LABEL: Record<string, string> = { Delete: '⌫ Delete' };
export const RESULT_COLUMNS = 5;
/** Typing pauses this long before the search is made. */
export const DEBOUNCE_MS = 350;
/** What the field says while nothing is typed. */
export const PLACEHOLDER = 'Films, series, anime, people';
export const SEARCH_FAILED = 'Search is not available right now. Check the TV\'s connection and try again.';
export const nothingFound = (typed: string): string => `Nothing found for “${typed}”. Try fewer letters, or a person's name.`;

/** Words to search for that come from elsewhere (a laptop: scripts/remote.sh search), numbered so the same words
 * asked twice count twice. */
export interface AskedSearch {
  text: string;
  n: number;
}

export interface SearchStateProps {
  /** Words typed elsewhere: typed in here, and once found, focus goes to the first title. */
  asked?: (() => AskedSearch | undefined) | undefined;
  /** A title found here, to open, asked for from elsewhere (a poster tapped on the search page). */
  askedOpen?: (() => { id: string; n: number } | undefined) | undefined;
  /** What a search found, as it comes (for the search page on a phone or laptop). */
  onResults?: ((query: string, found: TitleCard[]) => void) | undefined;
  catalog: Pick<Catalog, 'search' | 'list'>;
  /** Searches made before, newest first (kept on the TV). */
  recent(): string[];
  /** A search led somewhere: remember it. */
  onSearched(query: string): void;
  onOpen(card: TitleCard): void;
  /** Up from the top, or Back: to the tabs. */
  onUp(): void;
}

export type SearchZone = 'keys' | 'recent' | 'results';

/** What the right side shows: that the search failed, that it found nothing, or titles under a heading. */
export type SearchPane = 'failed' | 'nothing' | 'titles';

export function createSearchState(props: SearchStateProps) {
  const [query, setQuery] = createSignal('');
  const [results, setResults] = createSignal<TitleCard[]>([]);
  const [popular, setPopular] = createSignal<TitleCard[]>([]);
  const [search, setSearch] = createSignal<'idle' | 'searching' | 'done' | 'failed'>('idle');
  const [zone, setZone] = createSignal<SearchZone>('keys');
  const [keyAt, setKeyAt] = createSignal(0);
  const [recentAt, setRecentAt] = createSignal(0);
  const [resultAt, setResultAt] = createSignal(0);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;
  /** Words asked from elsewhere: once their titles come, focus goes to the first, for the remote to pick. */
  let toResults = false;

  const typed = () => query().trim();
  const pane = (): SearchPane => {
    if (!typed()) return 'titles';
    if (search() === 'failed') return 'failed';
    return search() === 'done' && results().length === 0 ? 'nothing' : 'titles';
  };
  /** The titles on the right: results once something is typed (none while their search has failed), else
   * what is popular. While a new search is on its way, the last one's results stay. */
  const titles = (): TitleCard[] => (!typed() ? popular() : search() === 'failed' ? [] : results());
  const recentShown = () => !typed() && props.recent().length > 0;

  /** The titles changed under focus (a search answered, or failed, while focus was among the last one's
   * results): focus goes to the first of the new ones, or back to the keyboard when there are none. */
  function settle(): void {
    if (zone() !== 'results') return;
    if (titles().length > 0) setResultAt(0);
    else setZone('keys');
  }

  function run(text: string): void {
    const mine = ++latest;
    props.catalog.search(text).then(
      (found) => {
        if (mine !== latest) return;
        setResults(found);
        setSearch('done');
        props.onResults?.(text, found);
        if (toResults && found.length > 0) {
          setZone('results');
          setResultAt(0);
        }
        toResults = false;
        settle();
      },
      () => {
        if (mine !== latest) return;
        setSearch('failed');
        settle();
      },
    );
  }

  function type(next: string): void {
    const was = typed();
    setQuery(next);
    const text = next.trim();
    // Only spaces came or went: the same search, made already or on its way. One that failed is tried again.
    if (text === was && search() !== 'failed') return;
    setResultAt(0);
    clearTimeout(timer);
    if (!text) {
      latest++;
      setResults([]);
      setSearch('idle');
      return;
    }
    setSearch('searching');
    timer = setTimeout(() => run(text), DEBOUNCE_MS);
  }

  createEffect(
    on(
      () => props.asked?.(),
      (asked) => {
        if (!asked) return;
        setZone('keys');
        toResults = true;
        type(asked.text);
        // The same words as the search already made: its titles are here now.
        if (search() === 'done') {
          toResults = false;
          if (results().length > 0) {
            setZone('results');
            setResultAt(0);
          }
        }
      },
    ),
  );

  createEffect(
    on(
      () => props.askedOpen?.(),
      (asked) => {
        const card = asked && titles().find((t) => t.id === asked.id);
        if (card) props.onOpen(card);
      },
    ),
  );

  function press(k: string): void {
    if (k === 'Clear') type('');
    else if (k === 'Delete') type(query().slice(0, -1));
    else type(query() + (k === 'Space' ? ' ' : k));
  }

  function keysMove(action: Action): void {
    const i = keyAt();
    const onActions = i >= LETTERS.length;
    const row = onActions ? LETTERS.length / KEY_COLUMNS : Math.floor(i / KEY_COLUMNS);
    const col = onActions ? (i - LETTERS.length) * 2 : i % KEY_COLUMNS;
    if (action === 'up') {
      if (row === 0) return props.onUp();
      return void setKeyAt(onActions ? LETTERS.length - KEY_COLUMNS + col : i - KEY_COLUMNS);
    }
    if (action === 'down') {
      if (!onActions) return void setKeyAt(row === LETTERS.length / KEY_COLUMNS - 1 ? LETTERS.length + Math.floor(col / 2) : i + KEY_COLUMNS);
      if (recentShown()) {
        setZone('recent');
        setRecentAt(0);
      }
      return;
    }
    if (action === 'left') return void ((onActions ? i > LETTERS.length : col > 0) && setKeyAt(i - 1));
    if (action === 'right') {
      const last = onActions ? i === KEYS.length - 1 : col === KEY_COLUMNS - 1;
      if (!last) return void setKeyAt(i + 1);
      // Off the keyboard's right edge into the titles, at the start of the line in view.
      const count = titles().length;
      if (count > 0) {
        const at = Math.min(resultAt(), count - 1);
        setZone('results');
        setResultAt(at - (at % RESULT_COLUMNS));
      }
    }
  }

  function recentMove(action: Action): void {
    const list = props.recent();
    if (action === 'up') setZone('keys');
    else if (action === 'left') setRecentAt(Math.max(0, recentAt() - 1));
    else if (action === 'right') setRecentAt(Math.min(list.length - 1, recentAt() + 1));
    else if (action === 'select') {
      type(list[recentAt()] as string);
      setZone('keys');
    }
  }

  function resultsMove(action: Action): void {
    const i = resultAt();
    const count = titles().length;
    if (action === 'left') return i % RESULT_COLUMNS === 0 ? void setZone('keys') : void setResultAt(i - 1);
    if (action === 'right') return void setResultAt(Math.min(count - 1, i % RESULT_COLUMNS === RESULT_COLUMNS - 1 ? i : i + 1));
    if (action === 'up') return i >= RESULT_COLUMNS ? void setResultAt(i - RESULT_COLUMNS) : props.onUp();
    if (action === 'down') return void setResultAt(i + RESULT_COLUMNS < count ? i + RESULT_COLUMNS : i);
    if (action === 'select') {
      if (typed()) props.onSearched(typed());
      props.onOpen(titles()[i] as TitleCard);
    }
  }

  onMount(() => {
    // Before anything is typed: popular films and series, mixed.
    void Promise.all([props.catalog.list('movie', 'top').catch(() => []), props.catalog.list('series', 'top').catch(() => [])]).then(([films, shows]) =>
      setPopular([...films.slice(0, 5), ...shows.slice(0, 5), ...films.slice(5, 10)]),
    );
  });
  onCleanup(() => clearTimeout(timer));

  return {
    query,
    typed,
    zone,
    keyAt,
    recentAt,
    resultAt,
    /** The line of titles focus is on (or was last). */
    line: () => Math.floor(resultAt() / RESULT_COLUMNS),
    recentShown,
    pane,
    titles,
    /** What stands over the titles, and the muted count after it once a search has answered. */
    heading(): { title: string; note?: string } {
      if (!typed()) return { title: popular().length > 0 ? 'Popular right now' : '' };
      if (search() === 'searching') return { title: 'Searching…' };
      const count = results().length;
      return count === 0 ? { title: `Results for “${typed()}”` } : { title: `Results for “${typed()}” `, note: `· ${count} ${count === 1 ? 'title' : 'titles'}` };
    },
    /** A key from the remote, while the tab has it. */
    key(action: Action): void {
      if (action === 'back') return props.onUp();
      if (zone() === 'keys') return action === 'select' ? press(KEYS[keyAt()] as string) : keysMove(action);
      if (zone() === 'recent') return recentMove(action);
      resultsMove(action);
    },
  };
}
