// The film, apart from the interface drawn over it: the video player, the subtitles' files, the engine's
// status and remembering how far it got. It always runs on the page, which has the video. The interface
// (player-state.ts) knows the film only through `Film`: what it is doing now, and what can be asked of it.
// On the DOM screens that is this object itself; on the WebGL screens the worker has a stand-in fed by
// messages (src/tv/player/remote-film.ts, docs/tv-rendering.md).
import { createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import type { EngineStatus } from '../../service/engine';
import type { FilmStatus } from '../../shared/host-protocol';
import { cueAt, type Cue } from '../../shared/subtitles/cues';
import type { SubtitleMenu } from '../../shared/subtitles/load';
import { formatTime } from './format';
import type { VideoPlayer } from './video-player';
import { progressEveryMs } from '../lite';

/** How often the subtitle checks the player's position. */
const SUBTITLE_TICK_MS = 250;
const STATUS_MS = 1000;
/** A series: the next-episode card shows this long before the end. */
export const NEXT_LEAD_MS = 22_000;

export interface FilmProps {
  player: VideoPlayer;
  url: string;
  /** Where to report what the player does (the engine's log). */
  report?: ((message: string) => void) | undefined;
  /** Where subtitles come from; English is turned on when there is one. */
  subtitles?: SubtitleMenu | undefined;
  /** Where to start, to resume a title stopped earlier. */
  startAt?: number | undefined;
  /** Told the position every so often and on leaving, to remember where to resume. */
  onProgress?(positionMs: number, durationMs: number): void;
  /** The engine's live state, shown while the picture is not moving. */
  status?(): Promise<EngineStatus>;
  /** The stream broke after playing (the engine was stopped by the TV): reconnect instead of showing an error. */
  onLost?(): void;
}

/** The film as the interface knows it: each thing it is doing now, and what can be asked of it. */
export type Film = { [K in keyof FilmStatus]: () => FilmStatus[K] } & {
  play(): void;
  pause(): void;
  /** Resolves once the film is there (or could not get there: it then plays on from where it was). */
  seek(ms: number): Promise<void>;
  selectAudio(index: number): void;
  chooseSubtitle(choice: number | 'off'): void;
  /** Subtitles this much later (earlier, when negative). */
  shift(deltaMs: number): void;
  /** Whether the bar shows: the engine's status is only asked for while something shows it. */
  watch(on: boolean): void;
};

/** The film on the page: also whether the interface is showing the bar. */
export type PageFilm = Film & { watched(): boolean };

export function createFilm(props: FilmProps): PageFilm {
  // Taken once: a prop is re-read on every access, and the menu keeps the list it loaded.
  const { player, subtitles: menu } = props;
  const report = (message: string) => props.report?.(`player: ${message}`);
  const [duration, setDuration] = createSignal(0);
  const [position, setPosition] = createSignal(0);
  const [started, setStarted] = createSignal(false);
  const [playing, setPlaying] = createSignal(false);
  const [buffering, setBuffering] = createSignal(false);
  // The picture is moving: the first position report after opening.
  const [rolling, setRolling] = createSignal(false);
  const [ended, setEnded] = createSignal(false);
  const [error, setError] = createSignal<string | undefined>(undefined);
  const [audio, setAudio] = createSignal<FilmStatus['audio']>([]);
  const [cues, setCues] = createSignal<Cue[] | undefined>(undefined);
  const [subtitles, setSubtitles] = createSignal<string[]>([]);
  const [subtitle, setSubtitle] = createSignal<number | 'off'>('off');
  const [subtitleFailures, setSubtitleFailures] = createSignal(0);
  const [offsetMs, setOffsetMs] = createSignal(0);
  const [now, setNow] = createSignal(0);
  const [swarm, setSwarm] = createSignal<FilmStatus['swarm']>({});
  const [cached, setCached] = createSignal<Array<[number, number]>>([]);
  const [ahead, setAhead] = createSignal<number | undefined>(undefined);
  const [seeks, setSeeks] = createSignal(0);
  const [watched, setWatched] = createSignal(true);
  let loading = 0;
  let gone = false;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let progress: ReturnType<typeof setInterval> | undefined;
  let seekStarted: number | undefined;
  /** Seeks under way: the player's position reports are of where it was. */
  let seeking = 0;
  const tell = () => {
    if (started()) props.onProgress?.(player.currentMs(), duration());
  };

  function chooseSubtitle(choice: number | 'off'): void {
    const mine = ++loading;
    setSubtitle(choice);
    setCues(undefined);
    if (choice === 'off') return;
    (menu as SubtitleMenu).load(choice).then(
      (list) => {
        if (mine === loading) setCues(list);
      },
      () => {
        if (mine === loading) setSubtitleFailures((n) => n + 1);
      },
    );
  }

  // The line for the moment playing: the player is asked where it is only while there are lines to show.
  createEffect(() => {
    if (!cues() || subtitle() === 'off') return;
    setNow(player.currentMs());
    const tick = setInterval(() => setNow(player.currentMs()), SUBTITLE_TICK_MS);
    onCleanup(() => clearInterval(tick));
  });
  const cue = createMemo(() => {
    const list = cues();
    return list && subtitle() !== 'off' ? cueAt(list, now() - offsetMs())?.text : undefined;
  });

  // A memo: those who watch it hear when it changes, not with every position.
  const ending = createMemo(() => duration() > 0 && duration() - position() <= NEXT_LEAD_MS);

  async function watchEngine(): Promise<void> {
    // Polled while anything shows it: loading, buffering, or the bar (paused, seeking, a key pressed).
    if (!rolling() || buffering() || watched()) {
      try {
        const status = await (props.status as () => Promise<EngineStatus>)();
        if ('stats' in status && status.stats) {
          setSwarm({ peers: status.stats.peers, discovered: status.stats.discovered, downloadBps: status.stats.downloadBps });
          setCached(status.cached ?? []);
          // Bytes to time, assuming an even bitrate: close enough for "how much is ready".
          setAhead(status.aheadBytes !== undefined && status.fileLength ? (status.aheadBytes / status.fileLength) * duration() : undefined);
        }
      } catch {
        // the engine is busy: ask again
      }
    }
    // An answer that arrives after the player has gone must not start another round.
    if (!gone) statusTimer = setTimeout(() => void watchEngine(), STATUS_MS);
  }

  async function seek(to: number): Promise<void> {
    report(`seek to ${formatTime(to)}`);
    seekStarted = Date.now();
    seeking++;
    try {
      await player.seek(to);
      setPosition(to);
    } catch (e) {
      // The film plays on from where it was: the bar must not stay at where it never got.
      report(`seek failed: ${(e as Error).message}`);
      seekStarted = undefined;
    }
    seeking--;
    setSeeks((n) => n + 1);
  }

  onMount(() => {
    if (props.status) void watchEngine();
    player.onEvent((event) => {
      if (event.type === 'time') {
        if (started()) setRolling(true);
        if (seeking > 0) return;
        if (seekStarted !== undefined) {
          report(`seek done in ${Date.now() - seekStarted} ms`);
          seekStarted = undefined;
        }
        setPosition(event.ms);
      } else if (event.type === 'buffering') {
        report(event.on ? 'buffering' : 'buffered');
        setBuffering(event.on);
      } else if (event.type === 'ended') {
        report('ended');
        setEnded(true);
      } else {
        report(`error ${event.message}`);
        if (rolling() && props.onLost) props.onLost();
        else setError(event.message);
      }
    });
    menu?.choices().then(
      (labels) => {
        setSubtitles(labels);
        if (labels[0]?.startsWith('English')) chooseSubtitle(0);
      },
      () => setSubtitles([]),
    );
    player.open(props.url).then(
      async ({ durationMs }) => {
        report(`opened, ${durationMs} ms`);
        setDuration(durationMs);
        setAudio(player.audioTracks());
        if (props.startAt) {
          await player.seek(props.startAt);
          setPosition(props.startAt);
        }
        setStarted(true);
        player.play();
        setPlaying(true);
        progress = setInterval(tell, progressEveryMs());
      },
      (e: Error) => {
        report(`open failed: ${e.message}`);
        setError(e.message);
      },
    );
  });

  onCleanup(() => {
    gone = true;
    clearTimeout(statusTimer);
    clearInterval(progress);
    tell();
    player.close();
  });

  return {
    started,
    rolling,
    playing,
    buffering,
    ended,
    error,
    duration,
    position,
    ending,
    audio,
    subtitles,
    subtitle,
    offsetMs,
    cue,
    subtitleFailures,
    swarm,
    cached,
    ahead,
    seeks,
    watched,
    play() {
      player.play();
      setPlaying(true);
    },
    pause() {
      player.pause();
      setPlaying(false);
    },
    seek,
    selectAudio(index) {
      player.selectAudio(index);
      setAudio(player.audioTracks());
    },
    chooseSubtitle,
    shift: (deltaMs) => void setOffsetMs((o) => o + deltaMs),
    watch: (on) => void setWatched(on),
  };
}
