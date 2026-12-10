// Starts the screens, which run in the TV's web engine. With a `surface` (the WebGL build), the browse
// tabs are drawn on the canvas under the page by a worker (docs/tv-rendering.md).
import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { createCatalog } from '../shared/catalog/catalog';
import { rememberLists } from '../shared/catalog/remember';
import { App } from './App';
import { createHistory } from './history/history';
import { createLibrary } from './library/library';
import { createTrailerAvailability } from './trailer/availability';
import { applyDesign } from './design/tokens';
import { loadWhenStill } from './later-script';
import { startPointer } from './remote/pointer';
import { choosePlayer, placeAvPlayer, type AvPlayApi } from './player/video-player';

/** Samsung's web APIs (AVPlay among them), from the TV's own files. */
export const WEBAPIS = '$WEBAPIS/webapis/webapis.js';
import { reportingCatalog, sourceErrorLogger } from './reporting';
import { longTasksOf, startFrameProbe } from './perf/frame-probe';
import { muteTv, resultsReporter, startDevRemote, type TvAudio } from './remote/dev-remote';
import { registerMediaKeys, type TizenInput } from './remote/keys';
import { browserDeps, connect, engineClient, jsonFetcher, textFetcher, type TizenApi } from './service-client';
import './styles.css';

import type { Surface } from '../host/host';
import type { AskedSearch } from './screens/search-state';
import type { Startup } from '../shared/startup';
import { markLite } from './lite';

export function boot(surface?: Surface, startup?: Startup): void {
  // The design's sizes and the unit for this screen, before anything is drawn.
  applyDesign(document.documentElement);

  const tv = globalThis as { tizen?: TizenApi & TizenInput & { tvaudiocontrol?: TvAudio }; webapis?: { avplay?: AvPlayApi } };
  const deps = browserDeps(tv.tizen);
  registerMediaKeys(tv.tizen);
  markLite(document.documentElement);
  // On a computer (the desktop app, a browser): a mouse or trackpad, as the remote's keys.
  if (!tv.tizen) startPointer(document, undefined, document.documentElement);

  const engine = engineClient(deps);
  // Nobody can open developer tools on the TV: send script errors to the engine's log.
  window.addEventListener('error', (event) => engine.log(`ui error: ${event.message}`));
  window.addEventListener('unhandledrejection', (event) => engine.log(`ui rejection: ${String((event as PromiseRejectionEvent).reason)}`));
  const catalog = rememberLists(reportingCatalog(createCatalog(jsonFetcher(deps.fetch), sourceErrorLogger(engine.log)), engine.log));
  // Samsung's player API, as it is when a film starts: the WebGL build's page reads it after Home is up, with
  // the element AVPlay draws in place of put in the page just before it, as the other build's page has it.
  const createPlayer = choosePlayer.bind(null, tv, document);
  if (surface && tv.tizen && !tv.webapis) loadWhenStill(document, WEBAPIS, () => placeAvPlayer(document));
  // Development builds tell the engine's log which web engine this TV has, once the engine is there to hear
  // it, for scripts/tv-check.mjs to hold against the TV's profile (tvs/).
  const start = () =>
    connect(deps).then((connected) => {
      if (import.meta.env.BINGEIT_DEV) engine.log(`ui started: ${navigator.userAgent}`);
      return connected;
    });
  const fetchText = textFetcher(deps.fetch);
  const history = createHistory(window.localStorage);
  const library = createLibrary(window.localStorage);
  // Trailers YouTube refuses on this TV, remembered so they are never offered again.
  const trailers = createTrailerAvailability(window.localStorage);

  // Development builds: words typed on a laptop for the Search tab (scripts/remote.sh search "…").
  const [askedSearch, setAskedSearch] = createSignal<AskedSearch | undefined>(undefined);
  // And a title it found, to open (a poster tapped on the search page): one count for both, the later wins.
  const [askedOpen, setAskedOpen] = createSignal<{ id: string; n: number } | undefined>(undefined);
  // And what Search finds goes back to the engine for the search page (development builds).
  const reportSearches = resultsReporter(!!import.meta.env.BINGEIT_DEV, deps.fetch);
  // Development builds: key presses from a laptop (scripts/remote.sh), and muting the TV while it is tested.
  if (import.meta.env.BINGEIT_DEV) {
    let asks = 0;
    startDevRemote(deps.fetch, document, {
      mute: () => muteTv(tv.tizen?.tvaudiocontrol, engine.log),
      search: (text) => {
        engine.log(`dev: search "${text}"`);
        setAskedSearch({ text, n: ++asks });
      },
      open: (id) => {
        engine.log(`dev: open ${id}`);
        setAskedOpen({ id, n: ++asks });
      },
    });
    // How smooth each burst of keys is on the TV: one "perf:" line per burst in the engine's log. Not over the
    // WebGL screens, whose worker has its own probe: on the TV every frame this page asks for has its
    // compositor wait for the GPU (a glGetError that finishes all queued work, 5-20 ms), which held the
    // worker's frames back too (traced 2026-11-28).
    if (!surface) {
      const frames = { requestAnimationFrame: (f: (t: number) => void) => window.requestAnimationFrame(f), now: () => performance.now() };
      startFrameProbe(frames, window, engine.log, longTasksOf(globalThis.PerformanceObserver));
    }
  }

  // The launch screen the page's HTML drew before any script ran (scripts/build.mjs): the app keeps it, and
  // fades it out when Home is ready (App's `bootSplash`).
  const bootSplash = document.getElementById('boot-splash') ?? undefined;
  // Since when it has been on the screen (the page's first frame, noted by its loader).
  const bootFrame = (window as { bootFrame?: number }).bootFrame;
  render(() => <App connect={start} engine={engine} catalog={catalog} createPlayer={createPlayer} fetchText={fetchText} history={history} library={library} trailers={trailers} surface={surface} startup={import.meta.env.BINGEIT_DEV ? startup : undefined} splashShownMs={bootFrame === undefined ? 0 : performance.now() - bootFrame} bootSplash={bootSplash} askedSearch={askedSearch} askedOpen={askedOpen} onSearchResults={reportSearches} />, document.getElementById('root') as HTMLElement);
}
