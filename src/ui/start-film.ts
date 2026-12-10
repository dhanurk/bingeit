// Starting a film without giving up on the first failed request. On a slower TV (a 2021 TU700D) the engine can
// be restarting at the moment Play is pressed: the request then fails with "Failed to fetch" although the next
// one, a few seconds later, works. So: up to three tries, reconnecting to the engine between them; then, for a
// start-up race, the best version alone as a failsafe; and only then an error that says what was tried.

/** What starting needs; the screens pass the engine's calls, tests pass fakes. */
export interface StartPlan {
  /** Asks the engine to start: the race of versions, or one torrent. */
  start(): Promise<unknown>;
  /** Tried once when every try failed: the best version on its own, without the race. */
  fallback?: () => Promise<unknown>;
  /** Starts the engine again if it is not running, and waits until it answers. */
  reconnect(): Promise<unknown>;
  sleep(ms: number): Promise<void>;
  /** The engine's log (best effort: it may be the thing that is down). */
  log(message: string): void;
  /** True once the viewer has gone back, or another start has begun: no further try, no fallback. */
  cancelled?: () => boolean;
}

export interface StartOptions {
  /** Tries of `start` in all, the first included. */
  attempts?: number;
  /** Wait before the second try; it grows by this much each time (1 s, then 2 s). */
  backoffMs?: number;
}

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * A failure worth trying again: the engine did not answer. A fetch to a server that is not there rejects with a
 * TypeError ("Failed to fetch" in Chromium); connect() says "did not start". An error the engine answered with
 * ("not a magnet link") would only fail the same way again.
 */
export function isUnreachable(error: unknown): boolean {
  return error instanceof TypeError || /failed to fetch|networkerror|network error|did not start|load failed/i.test(text(error));
}

/** The message for the problem screen, once every way has failed. */
export function startFailure(error: unknown, attempts: number): string {
  return isUnreachable(error) ? `The BingeIt engine did not answer after ${attempts} tries. Check that the TV is online, then try again.` : text(error);
}

/**
 * Starts the film, retrying and falling back as above; rejects with a readable message when nothing worked.
 * Once `cancelled`, it starts nothing more and resolves: the caller checks `cancelled` before acting on the result.
 */
export async function startFilm(plan: StartPlan, { attempts = 3, backoffMs = 1000 }: StartOptions = {}): Promise<void> {
  const cancelled = () => plan.cancelled?.() === true;
  let last: unknown;
  let tries = 0;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (cancelled()) return;
    tries = attempt;
    try {
      await plan.start();
      return;
    } catch (error) {
      last = error;
      plan.log(`start: try ${attempt} of ${attempts} failed: ${text(error)}`);
      if (!isUnreachable(error) || attempt === attempts) break;
      await plan.sleep(backoffMs * attempt);
      // A failed reconnect needs no handling of its own: the next try fails too, and says so.
      await plan.reconnect().catch((error: unknown) => plan.log(`start: reconnect failed: ${text(error)}`));
    }
  }
  if (cancelled()) return;
  if (plan.fallback) {
    plan.log('start: trying the best version on its own');
    try {
      await plan.fallback();
      return;
    } catch (error) {
      last = error;
      plan.log(`start: the failsafe failed too: ${text(error)}`);
    }
  }
  if (cancelled()) return; // gone back while the last try failed: nobody is waiting for the problem
  throw new Error(startFailure(last, tries));
}
