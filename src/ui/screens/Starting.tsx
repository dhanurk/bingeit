import { For, Show, onCleanup, onMount } from 'solid-js';
import { Img } from '../browse/meta';
import { formatSpeed, formatTime } from '../player/format';
import { actionFor } from '../remote/keys';
import type { EngineClient } from '../service-client';
import { START_PROBLEM_HINT, START_RACE_NOTE, createStartingState } from './starting-state';

export { PREBUFFER_BYTES } from '../../shared/streaming';

export interface StartingProps {
  engine: EngineClient;
  title: string;
  /** The title's logo, shown instead of its name. */
  logo?: string | undefined;
  /** "S1:E3 · Name" for an episode. */
  subtitle?: string | undefined;
  backdrop?: string | undefined;
  /** Where playback will resume, if it will. */
  resumeAtMs?: number | undefined;
  /** The version asked for, when there is no race. */
  label?: string | undefined;
  /** The torrent that will play (a race may have picked another than asked): its id, name and file. */
  onReady(id: string, release: string | undefined, fileIndex: number): void;
  /** The ids of the versions asked for (starting-state.ts). */
  ids?: readonly string[] | undefined;
  onCancel(): void;
}

/** Between choosing a title and playing it: the versions racing, then the first minutes downloading. */
export function Starting(props: StartingProps) {
  // What it asks the engine and what it makes of the answers: starting-state.ts.
  const { status, racers, winner, percent, live, problem, scale } = createStartingState(props);

  function onKey(event: KeyboardEvent): void {
    if (actionFor(event) === 'back') props.onCancel();
  }

  onMount(() => document.addEventListener('keydown', onKey));
  onCleanup(() => document.removeEventListener('keydown', onKey));

  const pct = (bps: number) => `${Math.min(100, (100 * bps) / scale())}%`;

  return (
    <div class="starting">
      <div class="backdrop">
        <Img src={props.backdrop} />
      </div>
      <div class="start-info">
        <Show when={props.logo} fallback={<div class="title-text">{props.title}</div>}>
          <Img class="logo" src={props.logo} alt={props.title} />
        </Show>
        <Show when={props.subtitle}>{(s) => <h2>{s()}</h2>}</Show>
        <Show when={problem()} fallback={<StartStatus />}>
          {(message) => (
            <>
              <p class="status problem" role="alert">
                {message()}
              </p>
              <p class="status">{START_PROBLEM_HINT}</p>
            </>
          )}
        </Show>
      </div>
      <div class="start-foot">
        <Show when={racers().length > 1}>{START_RACE_NOTE}</Show>
        <span class="kbd">Back</span> cancels
      </div>
    </div>
  );

  function StartStatus() {
    return (
      <>
        <Show when={props.resumeAtMs}>{(at) => <div class="status">Resuming at {formatTime(at())}</div>}</Show>
        <div class="status now" role="status" data-testid="start-status">
          {status()}
        </div>
        <Show when={racers().length > 1}>
          <div class="racers">
            <For each={racers()}>
              {(r) => (
                <div class="racer" classList={{ won: winner() === r.id, lost: !!winner() && winner() !== r.id }} data-testid="racer">
                  <span>{r.label}</span>
                  <span>
                    {r.peers} {r.peers === 1 ? 'peer' : 'peers'}
                  </span>
                  <span>{formatSpeed(r.downloadBps)}</span>
                  <span class="meter">
                    <i classList={{ slow: r.neededBps > 0 && r.downloadBps < r.neededBps }} style={{ width: pct(r.downloadBps) }} />
                    <Show when={r.neededBps > 0}>
                      <b style={{ left: pct(r.neededBps) }} />
                    </Show>
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>
        <Show when={percent() !== undefined}>
          <div class="ring">
            <span class="track2">
              <i style={{ width: `${percent()}%` }} />
            </span>
            <span data-testid="percent">{percent()}%</span>
          </div>
        </Show>
        <Show when={racers().length <= 1 && live()}>
          {(l) => (
            <div class="status live" data-testid="live">
              {l().peers} {l().peers === 1 ? 'peer' : 'peers'} · {formatSpeed(l().bps)}
            </div>
          )}
        </Show>
      </>
    );
  }
}
