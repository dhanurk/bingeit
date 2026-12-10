// A mouse or trackpad on a computer (the desktop app): the screens are driven by the remote's keys, each
// keeping its own focus, so a click is turned into the keys that would bring focus there, then OK (a title's
// tile: focus at the first click, OK at the next); the
// wheel into the arrows; the right button into Back. No screen knows of the pointer.
import type { Action } from './keys';

/** What a click can land on: everything that can hold focus. */
export const TARGETS = '.tile, .tab, .chip, .btn, .key, .opt, .ep, .cell, .person, .pbar';

/** What a first click only brings focus to; a click on it with focus opens it. */
export const FIRST_CHOSEN = '.tile';

/** A tab of the top bar: Back always leads to them. */
export const TAB = '.tab';
/** The screen a film plays on. */
export const FILM = '.player';

const CODES: Record<Action, number> = { left: 37, up: 38, right: 39, down: 40, select: 13, back: 27, playPause: 32, play: 415, pause: 19, stop: 413, forward: 417, rewind: 412 };

/** The most keys a click is turned into: beyond it the click is given up (focus cannot get there). */
export const MAX_STEPS = 80;
/** The wheel moves focus once per this much scrolling (CSS pixels), and no faster than every WHEEL_MS. */
export const WHEEL_STEP = 60;
export const WHEEL_MS = 110;

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The arrows that lead from `from` towards `to`, likeliest first: across rows before along one. */
export function towards(from: Box, to: Box): Action[] {
  const actions: Action[] = [];
  if (to.bottom <= from.top) actions.push('up');
  else if (to.top >= from.bottom) actions.push('down');
  const [fromX, toX] = [(from.left + from.right) / 2, (to.left + to.right) / 2];
  if (toX < fromX) actions.push('left');
  else if (toX > fromX) actions.push('right');
  return actions;
}

interface Page {
  querySelectorAll(selector: string): ArrayLike<Element>;
  dispatchEvent(event: Event): boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addEventListener(type: string, listener: (event: any) => void, options?: AddEventListenerOptions): void;
}

/** The element holding focus on the screen on top: the last one in the page that is laid out. */
function focused(page: Page): Element | undefined {
  const all = Array.from(page.querySelectorAll('.focused')).filter((el) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  });
  return all[all.length - 1];
}

const same = (a: Element | undefined, b: Element) => !!a && (a === b || a.contains(b) || b.contains(a));

/** A pointer that moves wakes the screen (the player's bar comes back, as for any key) at most this often. */
export const WAKE_MS = 400;
/** Not a key of the app's: the screens take any such key as "somebody is there". */
export const WAKE_CODE = 255;
/** A pointer still for this long is marked idle on the page (IDLE_CLASS): a film hides it then. */
export const IDLE_MS = 2500;
export const IDLE_CLASS = 'pointer-idle';

interface Timers {
  set(run: () => void, ms: number): unknown;
  clear(timer: unknown): void;
}
const TIMERS: Timers = { set: (run, ms) => setTimeout(run, ms), clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>) };

/**
 * Starts turning the pointer into keys on `page`. `now` is the clock (ms); `root` is marked while the
 * pointer is idle.
 */
export function startPointer(page: Page, now: () => number = () => performance.now(), root?: { classList: { toggle(name: string, on: boolean): unknown } }, timers: Timers = TIMERS): void {
  const press = (action: Action) => {
    const init = { keyCode: CODES[action], bubbles: true, cancelable: true };
    page.dispatchEvent(new KeyboardEvent('keydown', init));
    page.dispatchEvent(new KeyboardEvent('keyup', init));
  };

  /** Moves focus to `target`, key by key; false where it cannot get there. */
  const reach = (target: Element): boolean => {
    for (let steps = 0; steps < MAX_STEPS; steps++) {
      const at = focused(page);
      if (!at) return false;
      if (same(at, target)) return true;
      // The first arrow that moves focus at all: a row's end stops one, the next may still lead on.
      const moved = towards(at.getBoundingClientRect(), target.getBoundingClientRect()).some((action) => {
        press(action);
        return focused(page) !== at;
      });
      if (!moved) return false;
    }
    return false;
  };

  page.addEventListener('click', (event: MouseEvent) => {
    const target = (event.target as Element | null)?.closest?.(TARGETS);
    if (!target) {
      // Over a film, a click anywhere else pauses it, or plays it on.
      if (page.querySelectorAll(FILM).length > 0) press('playPause');
      return;
    }
    // A title's tile is chosen by the first click (it widens, the top section shows it) and opened by the
    // next; anything else acts at once.
    const chosen = same(focused(page), target);
    // A screen can hold focus where nothing shows it (an empty list): focus cannot be led from there. Back
    // brings it to the tabs, and a tab is reached from them.
    const reached = reach(target) || (target.matches(TAB) && (press('back'), reach(target)));
    if (reached && (chosen || !target.matches(FIRST_CHOSEN))) press('select');
  });
  page.addEventListener('contextmenu', (event: MouseEvent) => {
    event.preventDefault();
    press('back');
  });

  let woke = -Infinity;
  let idle: unknown;
  page.addEventListener('mousemove', () => {
    root?.classList.toggle(IDLE_CLASS, false);
    timers.clear(idle);
    idle = timers.set(() => root?.classList.toggle(IDLE_CLASS, true), IDLE_MS);
    if (now() - woke < WAKE_MS) return;
    woke = now();
    page.dispatchEvent(new KeyboardEvent('keydown', { keyCode: WAKE_CODE, bubbles: true, cancelable: true }));
  });

  let rolled = { x: 0, y: 0 };
  let last = -Infinity;
  page.addEventListener(
    'wheel',
    (event: WheelEvent) => {
      rolled = { x: rolled.x + event.deltaX, y: rolled.y + event.deltaY };
      const along = Math.abs(rolled.x) > Math.abs(rolled.y);
      const far = along ? rolled.x : rolled.y;
      if (Math.abs(far) < WHEEL_STEP || now() - last < WHEEL_MS) return;
      last = now();
      rolled = { x: 0, y: 0 };
      press(along ? (far > 0 ? 'right' : 'left') : far > 0 ? 'down' : 'up');
    },
    { passive: true },
  );
}
