import { For, Match, Show, Switch, createEffect, createResource, createSignal, on, onCleanup, type JSX } from 'solid-js';
import type { Catalog, Episode, Kind, Playable, TitleCard, TitleDetail } from '../shared/catalog/catalog';
import type { Health } from '../shared/protocol';
import { subtitleMenu } from '../shared/subtitles/load';
import { PlayerScreen } from './player/PlayerScreen';
import type { VideoPlayer } from './player/video-player';
import { KeysActive, useKeys } from './remote/use-keys';
import { BrowseTab } from './browse/BrowseTab';
import { badgesFrom } from './browse/meta';
import { FilterTab } from './browse/FilterTab';
import { homeRows } from './browse/rows';
import type { Progress } from './browse/Tile';
import type { Person, VersionChoice } from './title/model';
import { bestRequest, freeRequest, requestFor, versionsOf, type TitleBasics, raceSize } from './title/requests';
import { PersonPage } from './title/PersonPage';
import type { PlayRequest } from './title/play';
import { TitlePage } from './title/TitlePage';
import { TrailerPage } from './title/TrailerPage';
import { Search } from './screens/Search';
import type { AskedSearch } from './screens/search-state';
import { Starting } from './screens/Starting';
import type { History, WatchEntry } from './history/history';
import { episodeOf, progressOf } from './history/progress';
import type { Library } from './library/library';
import { ENGINE, type EngineClient } from './service-client';
import { startFilm, type StartPlan } from './start-film';
import { Trailers, firstTrailer, type TrailerAvailability } from './trailer/availability';
import { OnScreen } from './trailer/on-screen';
import { TrailerFrame } from './trailer/TrailerFrame';
import type { TabId } from './shell/Nav';
import { Shell } from './shell/Shell';
import type { Surface } from '../host/host';
import { PlayerHost } from './gl/PlayerHost';
import { PreviewLayer, type WholeTrailer } from './gl/PreviewLayer';
import { SurfaceScreen } from './gl/SurfaceScreen';
import { TrailerHost } from './gl/TrailerHost';
import { Splash } from './shell/Splash';
import { AUTOPLAY_TRAILERS, HOME_PREVIEWS } from './design/motion';
import type { Startup } from '../shared/startup';
import { Toast, createToasts } from './shell/Toast';

/**
 * The connection assumed until the engine measures the real one. 40 Mbit/s suits the TV this was built on (it
 * downloaded at up to ~200 Mbit/s). A build sets its own with BINGEIT_BANDWIDTH_MBPS: 12 on a TV whose downloads
 * reach a few Mbit/s, so that 1080p races first and a 4K file (often ~15 Mbit/s) only when nothing else exists.
 */
export function defaultBandwidthBps(mbps: string | undefined): number {
  const n = Number(mbps);
  return mbps && n > 0 ? n * 1e6 : 40e6;
}
export const DEFAULT_BANDWIDTH_BPS = defaultBandwidthBps(import.meta.env.BINGEIT_BANDWIDTH_MBPS);

/** The launch screen stays at least this long, then fades out over FADE_MS. It was 1600 ms; with Home
 * ready ~2 s after launch on the TV (2026-11-28), that minimum had become what Home waited for. */
export const SPLASH_MS = 900;
/** The launch screen never stays longer than this for Home's lists. */
export const SPLASH_MAX_MS = 6000;
const FADE_MS = 500;
const LAST_PLAYED = 'Last played';
/** A version's own label, without the "Last played" it races under when it is the one played last time. */
const ownLabel = (label: string): string => label.replace(new RegExp(`^(?:${LAST_PLAYED}(?: · )?)+`), '');
const TAB_KIND: Partial<Record<TabId, Kind>> = { movies: 'movie', tv: 'series', anime: 'anime' };

export { badgeTarget } from './browse/describe';
import { badgeTarget } from './browse/describe';
import { isLite } from './lite';

type Entry =
  | { kind: 'shell' }
  | { kind: 'detail'; card: TitleCard }
  | { kind: 'person'; person: Person }
  | { kind: 'trailer'; title: TitleDetail; playLabel: string; play(): void }
  | { kind: 'starting'; request: PlayRequest }
  | { kind: 'playing'; request: PlayRequest; url: string }
  | { kind: 'problem'; message: string };

export interface AppProps {
  connect(): Promise<Health>;
  engine: EngineClient;
  catalog: Catalog;
  /** The WebGL build: the canvas the worker draws the browse tabs on (docs/tv-rendering.md). */
  surface?: Surface | undefined;
  createPlayer(): VideoPlayer;
  /** Downloads a subtitle file. */
  fetchText(url: string): Promise<string>;
  history: History;
  library: Library;
  bandwidthBps?: number;
  now?: () => Date;
  /** Which trailers play on this TV (remembered); by default each title's first, nothing remembered. */
  trailers?: TrailerAvailability;
  /** Development builds: starting, timed step by step (shared/startup.ts). */
  startup?: Startup | undefined;
  /** Whether trailers play by themselves (AUTOPLAY_TRAILERS when not said). */
  autoplayTrailers?: boolean;
  /** How long the launch screen has been on the screen already (the page's own, drawn before any script). */
  splashShownMs?: number;
  /** The launch screen the page's HTML drew before any script ran: kept and faded out, not drawn again. Drawn
   * again, the same, it was painted anew on the TV (a full screen of gradient and big type, in software: ~1 s
   * of two threads' time while the worker started; traced 2026-11-28). */
  bootSplash?: HTMLElement | undefined;
  /** Development builds: words typed on a laptop (scripts/remote.sh search "…"): Search opens with them. */
  askedSearch?: (() => AskedSearch | undefined) | undefined;
  /** Development builds: a title Search found, to open (a poster tapped on the search page). Numbered with
   * askedSearch, from one count, so the later of the two is the one asked last. */
  askedOpen?: (() => { id: string; n: number } | undefined) | undefined;
  /** Development builds: what a search found, for the search page. */
  onSearchResults?: ((query: string, found: TitleCard[]) => void) | undefined;
}

export function App(props: AppProps) {
  const [health] = createResource(() => props.connect());
  const trailers = props.trailers ?? firstTrailer;
  // Screens stack up; the ones below stay mounted so Back returns to where you were.
  const [stack, setStack] = createSignal<Entry[]>([{ kind: 'shell' }]);
  const toasts = createToasts();
  /** A message from the page's own doings: in the WebGL build the worker draws it, as it does its own. */
  const say = (text: string) => (props.surface ? props.surface.say(text) : toasts.show(text));
  // The WebGL build: the full trailer, while its screen is up, plays in the player kept for previews.
  const [wholeTrailer, setWholeTrailer] = createSignal<WholeTrailer | undefined>(undefined);
  // The launch screen: at least SPLASH_MS, until the engine answers (the page's own screens need it) and
  // until Home has its first row to show (or SPLASH_MAX_MS, should the lists not come); then a fade; then
  // gone. Home filling in piece by piece is not seen.
  // The WebGL build's loader may have shown Home already (host/bootstrap.ts): no launch screen then.
  const revealedAt = props.surface?.revealedAt;
  const [splash, setSplash] = createSignal<'on' | 'leaving' | 'gone'>(revealedAt === undefined ? 'on' : 'gone');
  const [minimumShown, setMinimumShown] = createSignal(false);
  const [homeReady, setHomeReady] = createSignal(revealedAt !== undefined);
  // At least SPLASH_MS on the screen in all, counted from when the page itself first drew it.
  const minimum = setTimeout(() => setMinimumShown(true), Math.max(0, SPLASH_MS - (props.splashShownMs ?? 0)));
  const longest = setTimeout(() => setHomeReady(true), SPLASH_MAX_MS);
  let fade: ReturnType<typeof setTimeout> | undefined;
  props.startup?.mark('app');
  // The WebGL build: Home's first row may be there before the engine answers (the worker starts with the
  // page, the engine is launched by it): heard from the start, not only by Home's screen once it is shown.
  if (props.surface) onCleanup(props.surface.on((event) => event.type === 'ready' && setHomeReady(true)));
  createEffect(() => {
    // (Shown by the loader, it fades and goes there.)
    const boot = revealedAt === undefined ? props.bootSplash : undefined;
    if (!boot) return;
    boot.classList.toggle('gone', splash() !== 'on');
    if (splash() === 'gone') boot.remove();
  });
  if (revealedAt !== undefined) {
    props.startup?.mark('home', revealedAt);
    props.startup?.mark('shown', revealedAt);
  }
  createEffect(() => homeReady() && revealedAt === undefined && props.startup?.mark('home'));
  createEffect(() => !health.loading && props.startup?.mark('engine'));
  // Shown by the loader, Home came before the engine was launched (host/bootstrap.ts): reported once it answers.
  createEffect(() => !health.loading && revealedAt !== undefined && props.startup?.report(props.engine.log));
  createEffect(() => {
    // The WebGL build's Home is the worker's and needs no engine (only a trailer or a film does): it is shown
    // without waiting for it, which answered only ~3.5 s after launch on the TV.
    if (splash() !== 'on' || !minimumShown() || (health.loading && !props.surface) || !homeReady()) return;
    props.startup?.mark('shown');
    props.startup?.report(props.engine.log);
    setSplash('leaving');
    fade = setTimeout(() => setSplash('gone'), FADE_MS);
  });
  onCleanup(() => {
    clearTimeout(minimum);
    clearTimeout(longest);
    clearTimeout(fade);
  });
  const push = (entry: Entry) => setStack((s) => [...s, entry]);
  const pop = () => setStack((s) => s.slice(0, -1));
  const replaceTop = (entry: Entry) => setStack((s) => [...s.slice(0, -1), entry]);
  // A search typed on a laptop: back to the tabs, where Search opens with it (Shell), unless a film is starting
  // or playing, which it never interrupts (Search still gets the words, behind it).
  /** Back to the tabs for a laptop's or phone's request; false, and logged, while a film starts or plays. */
  const toTabs = (what: string): boolean => {
    const top = stack()[stack().length - 1] as Entry;
    if (top.kind === 'starting' || top.kind === 'playing') {
      props.engine.log(`dev: ${what} waits behind the film`);
      return false;
    }
    // The same tabs, not new ones: made anew, every tab would start over (Search losing what it just found).
    setStack((s) => s.slice(0, 1));
    return true;
  };
  createEffect(on(() => props.askedSearch?.(), (asked) => asked && toTabs(`search "${asked.text}"`)));
  // A title to open: the tabs first, then Search opens it over them (search-state.ts); never over a film.
  const [openAsked, setOpenAsked] = createSignal<{ id: string; n: number } | undefined>(undefined);
  createEffect(on(() => props.askedOpen?.(), (asked) => asked && toTabs(`open ${asked.id}`) && setOpenAsked(asked)));
  /** The tab a laptop or phone asked for last: Search, for a search or a title it found. */
  const askedTab = () => {
    const n = Math.max(props.askedSearch?.()?.n ?? 0, props.askedOpen?.()?.n ?? 0);
    return n > 0 ? { id: 'search' as const, n } : undefined;
  };
  const [watching, setWatching] = createSignal(props.history.continueWatching());
  // My List and likes change from the title page; Home's personal rows follow.
  const [kept, setKept] = createSignal([...props.library.myList(), ...props.library.likes()]);
  const [recent, setRecent] = createSignal(props.library.recentSearches());
  onCleanup(
    props.library.onChange(() => {
      setKept([...props.library.myList(), ...props.library.likes()]);
      setRecent(props.library.recentSearches());
    }),
  );
  const progress = (card: TitleCard): Progress | undefined => {
    const entry = watching().find((e) => e.card.id === card.id);
    return entry ? progressOf(entry) : undefined;
  };
  // Quality badges: one version lookup per title for the session.
  const badges = new Map<string, Promise<string[]>>();
  const badgesOf = (card: TitleCard): Promise<string[]> => {
    let found = badges.get(card.id);
    if (!found) {
      found = props.catalog.streams(badgeTarget(card)).then(badgesFrom);
      badges.set(card.id, found);
    }
    return found;
  };

  /** OK on Continue watching: play on from the torrent and moment it stopped; without one, the title's page. */
  function resume(card: TitleCard): void {
    const entry = watching().find((e) => e.card.id === card.id) as WatchEntry;
    const source = entry.source;
    if (!source) {
      push({ kind: 'detail', card });
      return;
    }
    play({
      card,
      playKey: entry.playKey,
      title: card.name,
      magnet: source.magnet,
      release: source.release,
      subtitles: { kind: card.kind === 'movie' ? 'movie' : 'series', id: entry.playKey },
      ...(entry.episodeTitle ? { episodeTitle: entry.episodeTitle } : {}),
      ...(source.fileIndex === undefined ? {} : { fileIndex: source.fileIndex }),
      ...(source.height === undefined ? {} : { height: source.height }),
      ...(source.label === undefined ? {} : { label: source.label }),
    });
  }

  /** A focused tile's trailer, muted, from the engine's page. */
  // A preview of the title's first trailer known to play; another (or none) if it fails.
  const trailerPreview = (card: TitleCard, active?: () => boolean) => (
    <Show when={trailers.usable(card)} keyed>
      {(id) => <TrailerFrame id={id} mode="preview" engine={ENGINE} active={active} />}
    </Show>
  );
  /**
   * Trailers that start by themselves when focus rests on a tile. Not on a lite build: loading YouTube's player
   * on the page's thread was the main cause of multi-second stalls while browsing on a 2021 TU700D (trace,
   * 2026-12-07: its scripts ~1.1 s and its timers ~1.9 s within 10 s of key presses). The Trailer button still
   * plays one.
   */
  const preview = isLite() ? undefined : trailerPreview;

  function tab(id: TabId, onUp: () => void): JSX.Element {
    const open = (card: TitleCard) => push({ kind: 'detail', card });
    if (id === 'search') return <Search catalog={props.catalog} recent={recent} onSearched={(q) => props.library.addSearch(q)} onOpen={open} onUp={onUp} asked={props.askedSearch} askedOpen={openAsked} onResults={props.onSearchResults} />;
    if (id === 'mylist') {
      const listed = () => kept().filter((c) => props.library.inList(c.id));
      const empty = (
        <p class="empty">
          <strong>Your list is empty.</strong>
          <br />
          On a title's page, choose <span class="kbd">＋ My List</span> to keep it here.
        </p>
      );
      return <BrowseTab rows={() => [{ id: 'mylist', title: `My List · ${listed().length} ${listed().length === 1 ? 'title' : 'titles'}`, type: 'grid', items: listed() }]} kindChips empty={empty} onOpen={open} onUp={onUp} />;
    }
    const kind = TAB_KIND[id];
    if (kind) return <FilterTab catalog={props.catalog} kind={kind} progressOf={progress} badgesOf={badgesOf} preview={preview} onOpen={open} onUp={onUp} />;
    return (
      <BrowseTab
        rows={() => homeRows(props.catalog, { watching: watching().map((e) => e.card), kept: kept() })}
        progressOf={progress}
        badgesOf={badgesOf}
        preview={preview}
        kindChips
        onReady={() => setHomeReady(true)}
        onOpen={open}
        onResume={resume}
        onUp={onUp}
      />
    );
  }

  function remember(request: PlayRequest, positionMs: number, durationMs: number): void {
    const source = request.directUrl
      ? undefined
      : { magnet: request.magnet, fileIndex: request.fileIndex, release: request.release, height: request.height, label: request.label };
    props.history.save({ card: request.card, playKey: request.playKey, positionMs, durationMs, episodeTitle: request.episodeTitle, source });
    setWatching(props.history.continueWatching());
  }

  /** Resuming: the torrent played last time races first, and wins if it is healthy. */
  function withLastSource(request: PlayRequest): PlayRequest {
    const last = props.history.lastSource(request.playKey);
    if (!last || !request.candidates) return request;
    const hash = (magnet: string) => /btih:([0-9a-f]+)/i.exec(magnet)?.[1]?.toLowerCase();
    const all = request.candidates.filter((c) => hash(c.magnet) !== hash(last.magnet));
    // The last played one races first; a set race size counts it in.
    const size = raceSize();
    const others = size === undefined ? all : all.slice(0, Math.max(0, size - 1));
    // Its own label, should one saved earlier still carry the words (they were once saved with it, and stacked up).
    const was = ownLabel(last.label ?? '');
    const preferred = { magnet: last.magnet, bitrateBps: 0, height: last.height ?? 0, label: `${LAST_PLAYED}${was ? ` · ${was}` : ''}`, preferred: true, ...(last.fileIndex === undefined ? {} : { fileIndex: last.fileIndex }) };
    return { ...request, candidates: [preferred, ...others] };
  }

  /** Plays a request; `instead` replaces the screen on top (the player switching episode or version). */
  function play(asked: PlayRequest, instead = false): void {
    const request = withLastSource(asked);
    const show = instead ? replaceTop : push;
    if (instead) document.body.classList.remove('playing');
    // A free copy streams straight from its site: no engine, no waiting for peers.
    if (request.directUrl) {
      show({ kind: 'playing', request, url: request.directUrl });
      return;
    }
    show({ kind: 'starting', request });
    // Up to 3 tries, reconnecting between them; a race that never starts falls back to its best version alone.
    const best = request.candidates?.[0];
    const start = beginStart();
    startFilm({
      start: () => (request.candidates ? props.engine.race(request.candidates) : props.engine.play(request.magnet, request.fileIndex)),
      ...(best ? { fallback: () => props.engine.play(best.magnet, best.fileIndex) } : {}),
      ...startDeps(start),
    }).then(
      () => start.started(request),
      (error: Error) => start.failed(error),
    );
  }

  /**
   * Each start is numbered; going back (stopPlaying) or starting another ends it. An ended start tries nothing
   * more, hints nothing and shows no problem over whatever screen is up by then; and should its request have
   * reached the engine after the viewer went back, that download is stopped.
   */
  let startCount = 0;
  let stoppedAt = -1;
  function beginStart() {
    const mine = ++startCount;
    const cancelled = () => mine !== startCount;
    return {
      cancelled,
      started(request: PlayRequest) {
        if (!cancelled()) return hintStart(request);
        if (stoppedAt === startCount) void props.engine.stop(); // nothing has started since the viewer went back
      },
      failed(error: Error) {
        if (!cancelled()) replaceTop({ kind: 'problem', message: error.message });
      },
    };
  }

  /**
   * A resume: tells the engine where the film will start, so it downloads from there (and the starting screen
   * waits for the minutes there), rather than the file's first minutes and then the jump.
   */
  function hintStart(request: PlayRequest): void {
    const at = startAt(request);
    const duration = props.history.durationOf(request.playKey);
    if (at > 0 && duration > 0) props.engine.seekHint(Math.min(1, at / duration), true);
  }

  /**
   * The info hashes of the versions a start asks for, for the starting screen to know its own statuses. Only
   * when every one is a plain 40-character hex hash, as the engine reports them; otherwise none (all statuses
   * count), so a magnet written another way can never leave the screen waiting forever.
   */
  function startIds(request: PlayRequest): string[] | undefined {
    const magnets = [...(request.candidates ?? []).map((c) => c.magnet), request.magnet];
    const ids = magnets.map((m) => /btih:([0-9a-f]{40})(?![0-9a-z])/i.exec(m)?.[1]?.toLowerCase());
    return ids.every((id): id is string => id !== undefined) ? [...new Set(ids)] : undefined;
  }

  /** What every start shares: reconnecting to the engine, waiting between tries, and the engine's log. */
  function startDeps(start: { cancelled: () => boolean }): Pick<StartPlan, 'reconnect' | 'sleep' | 'log' | 'cancelled'> {
    return {
      reconnect: () => props.connect(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: (message) => props.engine.log(message),
      cancelled: start.cancelled,
    };
  }

  /** The TV stopped the engine mid-film: start it again and resume where it broke. */
  function recover(request: PlayRequest): void {
    document.body.classList.remove('playing');
    replaceTop({ kind: 'starting', request });
    const start = beginStart();
    props
      .connect()
      .then(() => startFilm({ start: () => props.engine.play(request.magnet, request.fileIndex), ...startDeps(start) }))
      .then(
        () => start.started(request),
        (error: Error) => start.failed(error),
      );
  }

  /** What actually plays: after a race, the winning torrent, whose release picks the subtitles and is remembered. */
  function winner(request: PlayRequest, id: string, release: string | undefined, fileIndex: number): PlayRequest {
    const won = request.candidates?.find((c) => c.magnet.toLowerCase().includes(id));
    return {
      ...request,
      magnet: won?.magnet ?? request.magnet,
      release: release ?? request.release,
      fileIndex,
      // The version's own label is what is remembered: not the "Last played" it raced under.
      ...(won ? { height: won.height, label: won.preferred ? ownLabel(won.label) : won.label } : {}),
    };
  }

  /** Where playback starts: a version switch says where; Start over says 0; otherwise where it was stopped. */
  const startAt = (request: PlayRequest): number => request.startAtMs ?? (request.fromStart ? 0 : props.history.resumeAt(request.playKey));

  /** The episode a request plays, as far as the request tells (a series' play key and label, which an episode always has). */
  function episodeIn(request: PlayRequest): Episode | undefined {
    const at = episodeOf(request.playKey);
    return at && request.subtitles.kind === 'series' ? { id: request.playKey, ...at, name: (request.episodeTitle as string).split(' · ').slice(1).join(' · ') } : undefined;
  }

  const basics = (request: PlayRequest): TitleBasics => ({ card: request.card, name: request.card.name, logo: request.card.logo });
  const bandwidth = () => props.bandwidthBps ?? DEFAULT_BANDWIDTH_BPS;

  /** From the player: another episode, its best version racing. */
  function playEpisode(request: PlayRequest, episode: Episode): void {
    props.catalog.streams({ kind: 'series', id: episode.id }).then(
      (list) => {
        const next = bestRequest(basics(request), list, episode, { bandwidthBps: bandwidth() });
        if (next) play(next, true);
        else say(`Nobody is sharing S${episode.season}:E${episode.episode} right now`);
      },
      () => say('Could not look up that episode. Check the TV\'s connection.'),
    );
  }

  /** From the player: restart on another version, where it was. */
  function switchVersion(request: PlayRequest, choice: VersionChoice, atMs: number): void {
    const episode = episodeIn(request);
    const options = { bandwidthBps: bandwidth(), startAtMs: atMs };
    if (choice.kind === 'free') {
      play(freeRequest(basics(request), choice.free, { startAtMs: atMs }), true);
      return;
    }
    if (choice.kind === 'torrent') {
      play(requestFor(basics(request), choice.stream, episode, undefined, options), true);
      return;
    }
    props.catalog.streams(request.subtitles).then(
      (list) => {
        const best = bestRequest(basics(request), list, episode, options);
        if (best) play(best, true);
        else say('Nobody is sharing another version right now');
      },
      () => say('Could not look up versions. Check the TV\'s connection.'),
    );
  }

  function stopPlaying(): void {
    stoppedAt = ++startCount; // ends any start still trying (beginStart)
    document.body.classList.remove('playing');
    pop();
    void props.engine.stop(); // harmless for a free copy: nothing is downloading
  }
  onCleanup(() => document.body.classList.remove('playing'));

  /** Title pages opened so far, and people's: each one the worker draws is told apart by its number. */
  let titles = 0;
  let people = 0;
  let films = 0;
  let starts = 0;
  let trailersShown = 0;
  let problems = 0;

  function screen(entry: Entry): JSX.Element {
    switch (entry.kind) {
      case 'shell':
        // The WebGL build: the worker draws the tabs and their top bar on the canvas under the page, and keeps
        // which tab is selected (and remembers a search that led somewhere). The page draws nothing for them.
        if (props.surface) return <SurfaceScreen screen={{ kind: 'tabs' }} surface={props.surface} onOpen={(card) => push({ kind: 'detail', card })} onResume={resume} onReady={() => setHomeReady(true)} />;
        return <Shell content={tab} now={props.now} open={askedTab} />;
      case 'detail':
        // The WebGL build: the worker draws the title's page; what it asks for is done here.
        if (props.surface) {
          // Made once: the worker tells its title pages apart by this key.
          const titleScreen = { kind: 'title' as const, key: `title-${++titles}`, card: entry.card, bandwidthBps: bandwidth() };
          return (
            <SurfaceScreen
              screen={titleScreen}
              surface={props.surface}
              onOpen={(card) => push({ kind: 'detail', card })}
              onBack={pop}
              onPlay={play}
              onPerson={(person) => push({ kind: 'person', person })}
              onTrailer={(title, playLabel, playTitle) => push({ kind: 'trailer', title, playLabel, play: playTitle })}
            />
          );
        }
        return (
          <TitlePage
            catalog={props.catalog}
            card={entry.card}
            bandwidthBps={bandwidth()}
            watching={watching().find((e) => e.card.id === entry.card.id)}
            library={props.library}
            toast={toasts.show}
            preview={preview}
            onPlay={play}
            onTrailer={(title, playLabel, playTitle) => push({ kind: 'trailer', title, playLabel, play: playTitle })}
            onPerson={(person) => push({ kind: 'person', person })}
            onOpen={(card) => push({ kind: 'detail', card })}
            onBack={pop}
          />
        );
      case 'person':
        // The WebGL build: the worker draws the person's titles too.
        if (props.surface) {
          // Made once, as a title's page is: the worker tells its stacked screens apart by this key.
          const personScreen = { kind: 'person' as const, key: `person-${++people}`, person: entry.person };
          return <SurfaceScreen screen={personScreen} surface={props.surface} onOpen={(card) => push({ kind: 'detail', card })} onBack={pop} />;
        }
        return <PersonPage catalog={props.catalog} person={entry.person} onOpen={(card) => push({ kind: 'detail', card })} onBack={pop} />;
      case 'trailer': {
        const playTitle = () => {
          pop();
          entry.play();
        };
        // The WebGL build: the worker draws the trailer's interface over the kept player, which stays the
        // page's, under the canvas.
        if (props.surface) {
          const trailerScreen = { kind: 'trailer' as const, key: `trailer-${++trailersShown}`, name: entry.title.name, logo: entry.title.logo, playLabel: entry.playLabel };
          return <TrailerHost surface={props.surface} screen={trailerScreen} title={entry.title} stage={setWholeTrailer} onPlay={playTitle} onBack={pop} />;
        }
        return (
          <TrailerPage
            title={entry.title}
            engine={ENGINE}
            playLabel={entry.playLabel}
            onPlay={playTitle}
            onBack={pop}
          />
        );
      }
      case 'starting': {
        const ready = (id: string, release: string | undefined, fileIndex: number) => replaceTop({ kind: 'playing', request: winner(entry.request, id, release, fileIndex), url: props.engine.streamUrl(id) });
        // The WebGL build: the worker draws it, and asks the engine how the start goes; the page hears
        // when the film can play.
        if (props.surface) {
          const startingScreen = {
            kind: 'starting' as const,
            key: `starting-${++starts}`,
            title: entry.request.card.name,
            logo: entry.request.card.logo,
            subtitle: entry.request.episodeTitle,
            backdrop: entry.request.card.background,
            resumeAtMs: startAt(entry.request),
            label: entry.request.candidates ? undefined : entry.request.label,
            ids: startIds(entry.request),
          };
          return <SurfaceScreen screen={startingScreen} surface={props.surface} onStarted={ready} onBack={stopPlaying} />;
        }
        return (
          <Starting
            engine={props.engine}
            title={entry.request.card.name}
            logo={entry.request.card.logo}
            subtitle={entry.request.episodeTitle}
            backdrop={entry.request.card.background}
            resumeAtMs={startAt(entry.request)}
            label={entry.request.candidates ? undefined : entry.request.label}
            ids={startIds(entry.request)}
            onReady={ready}
            onCancel={stopPlaying}
          />
        );
      }
      case 'playing': {
        // The video plane sits behind the page: let it show through.
        document.body.classList.add('playing');
        // The engine's downloads and recovery are only for torrents: a free copy streams from its site.
        const film = {
          player: props.createPlayer(),
          url: entry.url,
          report: props.engine.log,
          subtitles: subtitleMenu(props.catalog, entry.request.subtitles, entry.request.release, props.fetchText),
          startAt: startAt(entry.request),
          onProgress: (position: number, duration: number) => remember(entry.request, position, duration),
          ...(entry.request.directUrl ? {} : { status: props.engine.status, onLost: () => recover(entry.request) }),
        };
        // The WebGL build: the page keeps the film, and the worker draws the interface over it (its episodes
        // and versions it looks up itself).
        if (props.surface) {
          // Made once: the worker tells its players apart by this key.
          const playerScreen = { kind: 'player' as const, key: `player-${++films}`, request: entry.request };
          return (
            <PlayerHost
              {...film}
              surface={props.surface}
              screen={playerScreen}
              onClose={stopPlaying}
              onEpisode={(episode) => playEpisode(entry.request, episode)}
              onVersion={(choice, atMs) => switchVersion(entry.request, choice, atMs)}
            />
          );
        }
        // A series: its episodes, for the player's Episodes and Next episode.
        const [episodes, setEpisodes] = createSignal<Episode[] | undefined>(undefined);
        if (entry.request.subtitles.kind === 'series') props.catalog.detail(entry.request.card).then((d) => setEpisodes(d.episodes), () => setEpisodes([]));
        return (
          <PlayerScreen
            {...film}
            title={entry.request.title}
            onClose={stopPlaying}
            // The engine's seek hints, too, are only for torrents.
            {...(entry.request.directUrl ? {} : { onSeekHint: props.engine.seekHint })}
            subtitle={entry.request.episodeTitle}
            backdrop={entry.request.card.background}
            logo={entry.request.card.logo}
            versionLabel={entry.request.label}
            episodes={episodes}
            currentEpisode={entry.request.playKey}
            onEpisode={(episode) => playEpisode(entry.request, episode)}
            versions={() => versionsOf(props.catalog, entry.request)}
            onVersion={(choice, atMs) => switchVersion(entry.request, choice, atMs)}
          />
        );
      }
      case 'problem':
        // The WebGL build: the worker draws the message too; OK or Back there comes back here.
        if (props.surface) {
          // Made once, as the others are: a prop is worked out anew each time it is read.
          const problemScreen = { kind: 'problem' as const, key: `problem-${++problems}`, message: entry.message };
          return <SurfaceScreen screen={problemScreen} surface={props.surface} onBack={pop} />;
        }
        return <ProblemScreen message={entry.message} onBack={pop} />;
    }
  }

  return (
    <Trailers.Provider value={trailers}>
      <Switch>
        <Match when={health.error as Error | undefined}>
          {(error) => (
            <main class="app">
              <h1>BingeIt</h1>
              <p role="alert">{error().message}</p>
            </main>
          )}
        </Match>
        <Match when={!health.loading || props.surface}>
          {/* The WebGL build: trailer previews play in one kept player, over or under what the worker draws
              (served by the engine: once it answers). */}
          <Show when={health.loading ? undefined : props.surface}>{(surface) => <PreviewLayer surface={surface()} engine={ENGINE} whole={wholeTrailer} after={() => (props.autoplayTrailers ?? (AUTOPLAY_TRAILERS || HOME_PREVIEWS)) && splash() === 'gone'} />}</Show>
          <For each={stack()}>
            {(entry, i) => {
              const top = () => i() === stack().length - 1 && splash() !== 'on';
              return (
                <KeysActive.Provider value={top}>
                  <OnScreen.Provider value={() => i() === stack().length - 1}>
                    <div class="layer" classList={{ hidden: i() !== stack().length - 1 }}>
                      {screen(entry)}
                    </div>
                  </OnScreen.Provider>
                </KeysActive.Provider>
              );
            }}
          </For>
        </Match>
      </Switch>
      <Toast toasts={toasts} />
      <Show when={splash() !== 'gone' && !props.bootSplash}>
        <Splash leaving={splash() === 'leaving'} />
      </Show>
    </Trailers.Provider>
  );
}

function ProblemScreen(props: { message: string; onBack(): void }) {
  useKeys((action) => {
    if (action === 'back' || action === 'select') props.onBack();
  });
  return (
    <main class="app">
      <h1>Something went wrong</h1>
      <p role="alert">{props.message}</p>
      <p class="hint">Press OK or Back to return.</p>
    </main>
  );
}
