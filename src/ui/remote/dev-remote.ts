// Development builds only: replays key presses sent from a laptop
// (scripts/remote.sh), so the app can be driven and tested on the TV
// without the physical remote.
import type { TitleCard } from '../../shared/catalog/catalog';
import { DEV_OPEN, DEV_SEARCH } from '../../shared/dev-search';
import { ENGINE } from '../service-client';

/** After a failed request (the engine restarting), before asking again. */
const RETRY_MS = 300;

/** Not a key: tells the screens to mute the TV (scripts/remote.sh mute). The TV's own mute key never reaches apps. */
export const DEV_MUTE = 900001;

export interface DevCommands {
  mute(): void;
  /** Words typed on the laptop for the Search tab (scripts/remote.sh search "…"). */
  search?(text: string): void;
  /** A title the Search tab found, to open (a poster tapped on the search page). */
  open?(id: string): void;
}

/** The part of Tizen's TV Audio Control API that muting needs (privilege tv.audio). */
export interface TvAudio {
  setMute(on: boolean): void;
  isMute(): boolean;
  setVolume(volume: number): void;
  getVolume(): number;
}

/** Mutes the TV and says so in the log; if muting is refused or does not take, turns the volume to 0. */
export function muteTv(audio: TvAudio | undefined, log: (message: string) => void): void {
  if (!audio) return log('dev: no audio control here');
  let why: string;
  try {
    audio.setMute(true);
    if (audio.isMute()) return log(`dev: muted (volume ${audio.getVolume()})`);
    why = 'mute did not take';
  } catch (error) {
    why = `mute refused (${(error as Error).message})`;
  }
  audio.setVolume(0);
  log(`dev: ${why}; volume ${audio.getVolume()}`);
}

/**
 * Asks the engine for keys; it holds the request until one comes, so a key reaches the screens as soon as
 * this page is free to take it. Each key carries when the engine got it (`pressed`, ms since 1970): a key
 * from the laptop is timed from there, as a real one is from the remote (host.ts).
 */
export function startDevRemote(get: (url: string) => Promise<Response>, target: EventTarget, commands: DevCommands): () => void {
  let stopped = false;
  async function poll(): Promise<void> {
    let wait = 0;
    try {
      const keys = (await (await get(`${ENGINE}/api/remote`)).json()) as Array<{ code: number; at: number; text?: string }>;
      for (const { code, at, text } of keys) {
        if (code === DEV_MUTE) commands.mute();
        else if (code === DEV_SEARCH) commands.search?.(text ?? '');
        else if (code === DEV_OPEN) commands.open?.(text ?? '');
        else {
          target.dispatchEvent(Object.assign(new KeyboardEvent('keydown', { keyCode: code, bubbles: true, cancelable: true }), { pressed: at }));
          // Each is a press of its own, released at once: the same key twice is not a key held (remote/keys.ts).
          target.dispatchEvent(new KeyboardEvent('keyup', { keyCode: code, bubbles: true, cancelable: true }));
        }
      }
    } catch {
      wait = RETRY_MS; // the engine is restarting
    }
    if (!stopped) setTimeout(() => void poll(), wait);
  }
  void poll();
  return () => {
    stopped = true;
  };
}

/** The most titles of one search sent to the search page. */
export const REPORTED_TITLES = 30;

/** In a development build, what reports the Search tab's results to the engine; nothing in a release build. */
export function resultsReporter(dev: boolean, post: (url: string, init: RequestInit) => Promise<Response>): ((query: string, cards: TitleCard[]) => void) | undefined {
  return dev ? (query, cards) => reportResults(post, query, cards) : undefined;
}

/** Tells the engine what the Search tab found, for the search page on a phone or laptop to show (best effort). */
export function reportResults(post: (url: string, init: RequestInit) => Promise<Response>, query: string, cards: TitleCard[]): void {
  const titles = cards.slice(0, REPORTED_TITLES).map(({ id, kind, name, year, poster }) => ({ id, kind, name, year, poster }));
  post(`${ENGINE}/api/companion`, { method: 'POST', body: JSON.stringify({ query, titles }) }).catch(() => {});
}
