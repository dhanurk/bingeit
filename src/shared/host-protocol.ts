// Messages between the page and the worker (docs/tv-rendering.md). The page decides which screen is on top
// and still draws some itself (the film, a trailer's video). The worker draws the others on a canvas under
// the page (the tabs under their top bar, a title's page, a person's titles, a title starting, the player's
// interface over the film, a trailer's over its video, a plain message) and has the remote while focus is
// in one of them.
import type { Episode, TitleCard, TitleDetail } from './catalog/catalog';
import type { AudioTrack, PlayRequest, VersionChoice } from './play';

/** Everything the worker needs to start: the screen's canvas and what only the page can read. */
export interface InitMessage {
  type: 'init';
  canvas: OffscreenCanvas;
  /** The screen's size in pixels: the app draws on a 1920x1080 design canvas scaled to it. */
  screen: { width: number; height: number };
  /** localStorage as it was at start; the worker keeps its own copy and sends writes back. */
  storage: Record<string, string>;
  /** The package's files the worker reads itself (absolute URLs: bootstrap.ts): each font family's file, and
   * the atlases' packs, Home's faces and the others (tv/fonts/atlas-pack.ts). */
  files: { fonts: Record<string, string>; atlases: { first: string; later: string } };
  /**
   * Images through the engine's pass-through (/img): in a desktop browser, where the posters' host sends
   * no CORS header and a worker may not read them. The TV's access policy lets the worker read them
   * directly, which keeps the engine's share of the TV's CPU for streaming.
   */
  imagesThroughEngine: boolean;
  /** A development build: dev remote, frame probe. */
  dev: boolean;
  /** When the page was launched (its performance.timeOrigin): development builds time starting from it. */
  launchedAt?: number;
  /** Home's atlases come on it, whole, as a worker of their own read them (host/worker-prelude.ts); without it, the
   * worker reads them itself (`files.atlases.first`). */
  atlasPort?: MessagePort;
}

/** A key from the remote, as the page received it. */
export interface KeyMessage {
  type: 'key';
  keyCode: number;
  up: boolean;
  /** When the remote's key was pressed (milliseconds since 1970): to time a key to the frame that shows it. */
  pressed?: number;
  /** When the page passed it on (milliseconds since 1970): how long it waited on the page's thread. */
  sent?: number;
  /** The key is being held: this keydown is the remote repeating it (ui/remote/keys.ts: heldKeys). */
  repeat?: boolean;
}

/** The tabs under their top bar. Which tab is selected, and whether focus is in the bar or in the tab, is
 * the worker's to keep: the page only says when the tabs are on top and whether the remote is theirs. */
export interface TabsScreen {
  kind: 'tabs';
}

/** A title's page, stacked over the tabs: kept under its key, with where focus was, until the page drops it. */
export interface TitleScreen {
  kind: 'title';
  key: string;
  card: TitleCard;
  /** The connection's speed, for choosing a version. */
  bandwidthBps: number;
}

/** A person's titles, stacked like a title's page: kept under its key until the page drops it. */
export interface PersonScreen {
  kind: 'person';
  key: string;
  person: { name: string; role: 'Director' | 'Actor' };
}

/** The player's interface, drawn over the film the page plays (the video is the page's: `FilmStatus`, `FilmAsk`). */
export interface PlayerScreen {
  kind: 'player';
  key: string;
  /** What plays: its names and art, its episode, its version. */
  request: PlayRequest;
}

/**
 * While a title starts: its versions racing, then its first minutes downloading. The worker asks the
 * engine how that goes (nothing of it crosses to the page) and says when the film can play (`started`).
 */
export interface StartingScreen {
  kind: 'starting';
  key: string;
  /** The title's name, its logo (shown instead), "S1:E3 · Name" for an episode, and its backdrop. */
  title: string;
  logo?: string | undefined;
  subtitle?: string | undefined;
  backdrop?: string | undefined;
  /** Where playback will resume, when not from the start. */
  resumeAtMs?: number | undefined;
  /** The version asked for, when there is no race. */
  label?: string | undefined;
  /** The ids (info hashes) of the versions asked for: other titles' statuses are waited past. */
  ids?: string[] | undefined;
}

/**
 * The full trailer's interface, drawn over the YouTube player the page keeps under the canvas. To the
 * worker that player is a film as any other: the page says what it is doing (`FilmStatus`: only started,
 * rolling, playing, ended, error, duration, position and seeks ever change) and is asked through `FilmAsk`.
 */
export interface TrailerScreen {
  kind: 'trailer';
  key: string;
  /** The title's name, and its logo (shown instead). */
  name: string;
  logo?: string | undefined;
  /** "Resume S1:E3" or "Play the film": what the first button says. */
  playLabel: string;
}

/** Something went wrong: said until OK or Back. */
export interface ProblemScreen {
  kind: 'problem';
  key: string;
  message: string;
}

/** A screen stacked over the tabs. */
export type StackedScreen = TitleScreen | PersonScreen | PlayerScreen | StartingScreen | TrailerScreen | ProblemScreen;

/** A screen the worker draws. */
export type ScreenAsk = TabsScreen | StackedScreen;

/** What tells one screen from another: the tabs are one, a stacked screen has its key. */
export const screenId = (screen: ScreenAsk): string => (screen.kind === 'tabs' ? 'tabs' : screen.key);

/** Which screen to draw (none while one of the page's covers the canvas) and whether it has the remote. */
export interface ShowMessage {
  type: 'show';
  screen: ScreenAsk | null;
  keys: boolean;
  /** localStorage, when the page has changed it since it last sent it (what is watched and kept). */
  storage?: Record<string, string>;
}

/** A list of choices a screen the worker draws offers in a sheet, drawn by the worker over it (a filter
 * chip's, a title's versions). */
export interface SheetAsk {
  title: string;
  sub: string;
  options: Array<{
    value: string | number | null;
    label: string;
    right?: string;
    /** A second, muted line under the label. */
    sub?: string;
    /** Listed but not to be picked: OK on it says why (its `sub`). */
    off?: boolean;
    /** A version: its size and how many share it, and one to four dots for how well. */
    detail?: string;
    dots?: number;
  }>;
  /** The choice ticked now. */
  current: string | number | null;
  /** Wider than a filter's sheet (design units). */
  width?: number;
  /** Over the video: no dimming behind it, and a see-through sheet. */
  overVideo?: boolean;
}

/** The choice picked in a sheet (which may itself be "none": null), or what the page answers the worker
 * with ("play", from the full trailer). */
export interface SheetAnswer {
  picked: string | number | null;
}

/** What the worker asked the page for (the full trailer) was answered, or closed without an answer. */
export interface AnswerMessage {
  type: 'answer';
  answer?: SheetAnswer;
}

/** The page dropped a stacked screen (Back from it): the worker forgets it. */
export interface DropMessage {
  type: 'drop';
  key: string;
}

/** Whether the trailer preview the worker asked for is playing now: what covers it gives way. */
export interface PreviewingMessage {
  type: 'previewing';
  on: boolean;
}

/**
 * What the page knows of the film it plays, for the player's interface. The video, its subtitles and the
 * engine's status stay the page's; the interface hears of each as it changes.
 */
export interface FilmStatus {
  /** The film has opened: its length is known, and it can be sought in. */
  started: boolean;
  /** The picture is moving: the first position report after opening. */
  rolling: boolean;
  playing: boolean;
  buffering: boolean;
  /** It played to its end. */
  ended: boolean;
  /** Why it cannot be played, when it cannot. */
  error: string | undefined;
  /** Its length, and where it is (ms). */
  duration: number;
  position: number;
  /** In its last seconds: a series offers the next episode. */
  ending: boolean;
  audio: AudioTrack[];
  /** The subtitles on offer (their labels), the one showing, how far its timing is shifted, and its line now. */
  subtitles: string[];
  subtitle: number | 'off';
  offsetMs: number;
  cue: string | undefined;
  /** How many subtitle files could not be loaded so far: the interface says so each time. */
  subtitleFailures: number;
  /** The engine's download, while anything shows it: the swarm, the parts of the film it holds (as
   * [from, to] fractions) and the time ready ahead (ms). */
  swarm: { peers?: number; discovered?: number; downloadBps?: number };
  cached: Array<[number, number]>;
  ahead: number | undefined;
  /** How many seeks asked for are done. */
  seeks: number;
}

/** What the film's page hears has changed: each field as it changes, and where the film is with them. */
export interface FilmMessage {
  type: 'film';
  /** The player screen it belongs to. */
  key: string;
  status: Partial<FilmStatus>;
}

/** What the player's interface asks of the page that plays the film. */
export type FilmAsk =
  | { do: 'play' }
  | { do: 'pause' }
  | { do: 'seek'; ms: number }
  | { do: 'audio'; index: number }
  | { do: 'subtitle'; choice: number | 'off' }
  /** Subtitles this much later (earlier, when negative). */
  | { do: 'shift'; ms: number }
  /** The bar shows, or no longer: the page sends the position and the engine's status only while it does. */
  | { do: 'watch'; on: boolean }
  | { do: 'episode'; episode: Episode }
  /** Another version, from the moment being sought when there is one (otherwise from where the film is). */
  | { do: 'version'; choice: VersionChoice; atMs?: number }
  /** From a trailer: play the title it is of. */
  | { do: 'title' }
  | { do: 'close' };

/** Something the page has to say over the worker's screens (an episode it could not find): shown as the
 * worker's own messages are. */
export interface SayMessage {
  type: 'say';
  text: string;
}

export type ToWorker = InitMessage | KeyMessage | ShowMessage | AnswerMessage | DropMessage | PreviewingMessage | FilmMessage | SayMessage;

/** The worker wrote to storage; the page writes it to localStorage. `null` removes the key. */
export interface StorageMessage {
  type: 'storage';
  key: string;
  value: string | null;
}

/** What happens in a tab that the page acts on: a title chosen, Home having its first row, where a trailer
 * preview plays (nowhere, once focus moves on). */
/** Where a trailer preview plays: over the widened tile of the title focus has rested on (design units). */
export interface PreviewSpot {
  card: TitleCard;
  x: number;
  y: number;
  /** A title page's: the whole screen, under the canvas, which stops drawing its backdrop while it plays. */
  backdrop?: true;
  /** Continue watching: the time left and how far in, drawn over the preview as on the tile. */
  progress?: { label: string; fraction: number };
}

export type SurfaceEvent =
  // Home's first screen has its pictures (images/prepare.ts: settled): the page's own scripts are read then,
  // so their first frame does not wait behind those pictures' copies to the GPU (scripts/boot-splash.mjs).
  | { type: 'settled' }
  | { type: 'open'; card: TitleCard }
  | { type: 'resume'; card: TitleCard }
  | { type: 'ready' }
  | { type: 'preview'; spot?: PreviewSpot }
  // From a title's page: Back (from a person's titles, a title starting and a plain message too); something
  // to play; a person's titles; the full trailer, answered with "play" when its Play button is pressed.
  | { type: 'back' }
  | { type: 'play'; request: PlayRequest }
  | { type: 'person'; person: { name: string; role: 'Director' | 'Actor' } }
  | { type: 'trailer'; title: TitleDetail; playLabel: string }
  // While a title starts: the torrent that will play (a race may have picked another than asked) has its
  // first minutes: its id, its name and the file in it.
  | { type: 'started'; id: string; release: string | undefined; fileIndex: number }
  // From the player's interface, or a trailer's: what it asks of the film.
  | { type: 'film'; ask: FilmAsk };

export type ToHost = StorageMessage | SurfaceEvent;
