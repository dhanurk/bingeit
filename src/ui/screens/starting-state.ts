// While a title starts, apart from how it is drawn: asking the engine how it goes (the versions racing,
// then the first minutes downloading), what to say of it, and when the film can play. Shared by the DOM
// screen (Starting.tsx) and the WebGL one (src/tv/starting/Starting.tsx): whichever draws it is the one
// that asks the engine.
import { createSignal, onCleanup, onMount } from 'solid-js';
import type { EngineStatus, RaceEntry } from '../../service/engine';
import { PREBUFFER_BYTES } from '../../shared/streaming';
import type { EngineClient } from '../service-client';

const POLL_MS = 500;
/** Metadata comes from the first peer that connects: none by now means nobody is reachable. */
const NOBODY_MS = 25_000;
/** What is said under a problem. */
export const START_PROBLEM_HINT = 'Press Back to choose another version.';
/** What the line at the foot says of the meters, while versions race. */
export const START_RACE_NOTE = 'White mark: the speed a version needs to play smoothly · ';

export interface StartingStateProps {
  engine: Pick<EngineClient, 'status'>;
  /** The version asked for, when there is no race. */
  label?: string | undefined;
  /** The torrent that will play (a race may have picked another than asked): its id, name and file. */
  onReady(id: string, release: string | undefined, fileIndex: number): void;
  /**
   * The ids (info hashes) of the versions this start asked for. While the start request is still being
   * retried (start-film.ts), the engine can still report an earlier title, ready or failed: a status about
   * none of these is waited past, never played or shown. Unset: every status is this start's.
   */
  ids?: readonly string[] | undefined;
  /** Where playback will resume (ms): then the minutes ready from there count, not the file's first ones. */
  resumeAtMs?: number | undefined;
}

/** Whether a status is about this start's versions. */
export function isOwnStatus(s: EngineStatus, ids: readonly string[] | undefined): boolean {
  if (ids === undefined || s.phase === 'idle') return true;
  if (s.phase === 'racing') return s.candidates.some((c) => ids.includes(c.id));
  if (s.id === 'race') return s.raced === undefined || s.raced.some((id) => ids.includes(id));
  return ids.includes(s.id);
}

export function createStartingState(props: StartingStateProps) {
  const [status, setStatus] = createSignal('Connecting to people sharing it…');
  const [racers, setRacers] = createSignal<RaceEntry[]>([]);
  const [winner, setWinner] = createSignal<string | undefined>(undefined);
  const [percent, setPercent] = createSignal<number | undefined>(undefined);
  const [live, setLive] = createSignal<{ peers: number; bps: number } | undefined>(undefined);
  const [problem, setProblem] = createSignal<string | undefined>(undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  const startedAt = Date.now();

  function judge(s: EngineStatus): boolean {
    if (s.phase === 'idle' || !isOwnStatus(s, props.ids)) return false;
    if (s.phase === 'racing') {
      setRacers(s.candidates);
      const anyone = s.candidates.some((c) => c.metadata || c.peers > 0);
      setStatus(!anyone ? 'Connecting to people sharing it…' : s.candidates.length > 1 ? 'Trying the best versions at once…' : `Connecting to ${(s.candidates[0] as RaceEntry).label}…`);
      return false;
    }
    if (s.phase === 'failed') {
      setProblem(s.error);
      return true;
    }
    setWinner(s.id);
    if (s.stats) {
      const { peers, downloadBps } = s.stats;
      setLive({ peers, bps: downloadBps });
      // The winner's line goes on live; left at its last racing figures it read 0 while the download ran.
      setRacers((all) => all.map((r) => (r.id === s.id ? { ...r, peers, downloadBps } : r)));
    }
    if (s.phase === 'finding') {
      if (Date.now() - startedAt >= NOBODY_MS && (s.stats?.peers ?? 0) === 0) {
        setProblem('Nobody is sharing this version right now. Press Back to choose another.');
        return true;
      }
      setStatus(props.label ? `Connecting to ${props.label}…` : 'Connecting to people sharing it…');
      return false;
    }
    if (s.fileIndex === undefined) {
      setProblem('This title has no video file BingeIt can play.');
      return true;
    }
    const target = Math.min(PREBUFFER_BYTES, s.fileLength as number);
    // A resume waits for what is ready from where it resumes (the engine downloads from there, App.hintStart).
    const have = (props.resumeAtMs ?? 0) > 0 && s.aheadBytes !== undefined ? s.aheadBytes : (s.bufferedBytes as number);
    if (have < target) {
      const won = racers().find((r) => r.id === s.id)?.label ?? props.label;
      setStatus(`Playing ${won ?? 'it'} · downloading the first minutes`);
      setPercent(Math.floor((100 * have) / target));
      return false;
    }
    props.onReady(s.id, s.name, s.fileIndex);
    return true;
  }

  async function poll(): Promise<void> {
    let done = false;
    try {
      done = judge(await props.engine.status());
    } catch {
      // the engine is busy or restarting: ask again
    }
    if (!done && !gone) timer = setTimeout(() => void poll(), POLL_MS);
  }

  onMount(() => void poll());
  onCleanup(() => {
    gone = true;
    clearTimeout(timer);
  });

  return {
    /** What is happening now, in a line. */
    status,
    /** The versions racing (the winner's line goes on live after the race). */
    racers,
    /** More than one version: their lines show, and the foot explains the white mark. */
    racing: () => racers().length > 1,
    winner,
    /** How much of the first minutes is there, once a version downloads them. */
    percent,
    /** The swarm of the version starting, when no lines show it. */
    live,
    /** Why it cannot start, when it cannot. */
    problem,
    /** The meters' full scale: the fastest version or the highest need, with room to spare. */
    scale: () => Math.max(1, ...racers().map((r) => Math.max(r.downloadBps, r.neededBps))) * 1.25,
  };
}

export type StartingState = ReturnType<typeof createStartingState>;
