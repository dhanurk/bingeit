import { SERVICE_APP_ID, SERVICE_PORT, type Health } from '../shared/protocol';
import type { EngineStatus } from '../service/engine';

export interface ClientDeps {
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /** Asks the TV to start the background service (a no-op if it is running). */
  launch(): void;
  /** Why the TV last refused to start it, if it said. */
  launchError?(): string | undefined;
  sleep(ms: number): Promise<void>;
}

export const ENGINE = `http://127.0.0.1:${SERVICE_PORT}`;
const HEALTH_URL = `${ENGINE}/api/health`;

async function probe(deps: ClientDeps): Promise<Health | undefined> {
  try {
    const res = await deps.fetch(HEALTH_URL);
    if (!res.ok) return undefined;
    const body = (await res.json()) as Partial<Health>;
    return body.app === 'bingeit' ? (body as Health) : undefined;
  } catch {
    return undefined; // not listening yet
  }
}

/**
 * Starts the engine and waits until it answers: up to a minute, asking the TV again every two seconds. A slower
 * TV (a 2021 TU7000 on Tizen 6.0) can take far longer than the 10 s first allowed, and can drop a launch while
 * an earlier engine is still being stopped in its shared service process.
 */
export async function connect(deps: ClientDeps, { attempts = 240, delayMs = 250, relaunchEvery = 8 } = {}): Promise<Health> {
  deps.launch();
  for (let attempt = 1; ; attempt++) {
    const health = await probe(deps);
    if (health) return health;
    if (attempt >= attempts) {
      const why = deps.launchError?.();
      throw new Error(`The BingeIt engine did not start${why ? ` (${why})` : ''}`);
    }
    if (attempt % relaunchEvery === 0) deps.launch();
    await deps.sleep(delayMs);
  }
}

/** The engine API, for screens that start and watch a title. */
export interface EngineClient {
  play(magnet: string, fileIndex?: number): Promise<string>;
  /** Starts the start-up race between versions; the winner shows up in status() as ready. */
  race(candidates: Array<{ magnet: string; fileIndex?: number; bitrateBps: number; height: number; label: string; preferred?: boolean }>): Promise<void>;
  status(): Promise<EngineStatus>;
  stop(): Promise<void>;
  streamUrl(id: string): string;
  /**
   * Tells the engine where the player is about to seek, as a fraction of the film (best effort). `resume`: the
   * film is about to start there, not move there while playing.
   */
  seekHint(fraction: number, resume?: boolean): void;
  /** Reports what the screens see to the engine's log (best effort). */
  log(message: string): void;
}

export function engineClient(deps: Pick<ClientDeps, 'fetch'>): EngineClient {
  return {
    async play(magnet, fileIndex) {
      const res = await deps.fetch(`${ENGINE}/api/play`, { method: 'POST', body: JSON.stringify({ magnet, fileIndex }) });
      const body = (await res.json()) as { id?: string; error?: string };
      if (!res.ok) throw new Error(body.error);
      return body.id as string;
    },
    async race(candidates) {
      const res = await deps.fetch(`${ENGINE}/api/race`, { method: 'POST', body: JSON.stringify({ candidates }) });
      if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error);
    },
    status: async () => (await (await deps.fetch(`${ENGINE}/api/status`)).json()) as EngineStatus,
    async stop() {
      await deps.fetch(`${ENGINE}/api/stop`, { method: 'POST' });
    },
    streamUrl: (id) => `${ENGINE}/stream/${id}`,
    seekHint(fraction, resume) {
      deps.fetch(`${ENGINE}/api/seek`, { method: 'POST', body: JSON.stringify(resume ? { fraction, resume } : { fraction }) }).catch(() => {});
    },
    log(message) {
      deps.fetch(`${ENGINE}/api/log`, { method: 'POST', body: message }).catch(() => {});
    },
  };
}

/** The slice of the Tizen web API this module needs. */
export interface TizenApi {
  application: { launch(id: string, ok: () => void, fail: (error: Error) => void): void };
}

export function launchService(tizen: TizenApi | undefined, onFail: (error: Error) => void = () => {}): void {
  // A failure is only remembered: connect() asks again, and says why if it gives up.
  tizen?.application.launch(SERVICE_APP_ID, () => {}, onFail);
}

/** The real dependencies, in the TV's web engine (or a desktop browser). */
export function browserDeps(tizen: TizenApi | undefined): ClientDeps {
  let refused: string | undefined;
  return {
    fetch: (url, init) => fetch(url, init),
    launch: () => launchService(tizen, (error) => (refused = error.message)),
    launchError: () => refused,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** JSON over fetch for the catalogue; an HTTP error is a failure, not a body. */
export function jsonFetcher(get: (url: string) => Promise<Response>): (url: string) => Promise<unknown> {
  return async (url) => {
    const res = await get(url);
    if (!res.ok) throw new Error(`${res.status} from ${url}`);
    return res.json();
  };
}

/** Text over fetch, for subtitle files; an HTTP error is a failure. */
export function textFetcher(get: (url: string) => Promise<Response>): (url: string) => Promise<string> {
  return async (url) => {
    const res = await get(url);
    if (!res.ok) throw new Error(`${res.status} from ${url}`);
    return res.text();
  };
}
