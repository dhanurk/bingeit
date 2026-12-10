// The tabs under their top bar, apart from how they are drawn: which tab is selected, whether focus is in
// the bar or in the tab, what each key does in the bar, and which tabs have been made so far. Shared by the
// page's Shell (Shell.tsx) and the WebGL screens (src/tv/App.tsx, src/tv/shell/TopBar.tsx).
import { createSignal } from 'solid-js';
import type { Action } from '../remote/keys';

export type TabId = 'search' | 'home' | 'movies' | 'tv' | 'anime' | 'mylist';

export const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'search', label: 'Search' },
  { id: 'home', label: 'Home' },
  { id: 'movies', label: 'Movies' },
  { id: 'tv', label: 'TV' },
  { id: 'anime', label: 'Anime' },
  { id: 'mylist', label: 'My List' },
];

/** Where focus is: in the bar (on the selected tab) or in that tab's content. */
export type Zone = 'nav' | 'content';

export function createShellState(initial: TabId = 'home') {
  const [tab, setTab] = createSignal<TabId>(initial);
  const [zone, setZone] = createSignal<Zone>('content');
  // A tab is made when first visited and kept, so coming back finds it where it was left.
  const [visited, setVisited] = createSignal<TabId[]>([initial]);

  function make(id: TabId): void {
    if (!visited().includes(id)) setVisited([...visited(), id]);
  }

  function go(id: TabId): void {
    setTab(id);
    make(id);
  }

  /** A key while focus is in the bar: moving along the tabs switches tab; Down or OK goes into it; Back
   * from another tab returns Home. */
  function key(action: Action): void {
    const i = TABS.findIndex((t) => t.id === tab());
    if (action === 'left' && i > 0) go((TABS[i - 1] as { id: TabId }).id);
    else if (action === 'right' && i < TABS.length - 1) go((TABS[i + 1] as { id: TabId }).id);
    else if (action === 'down' || action === 'select') setZone('content');
    else if (action === 'back' && tab() !== 'home') go('home');
  }

  return {
    tab,
    zone,
    visited,
    key,
    /** Makes a tab not yet visited, without going to it: made ahead, it opens at once when first visited. */
    makeAhead: make,
    /** Focus moves to the bar: Up from the top of a tab's content, or Back there. */
    toBar: (): void => void setZone('nav'),
    /** Goes to a tab, focus in its content: a search typed on a laptop opens Search. */
    open(id: TabId): void {
      go(id);
      setZone('content');
    },
  };
}

export type ShellState = ReturnType<typeof createShellState>;
