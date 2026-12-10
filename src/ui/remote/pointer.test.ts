import { afterEach, describe, expect, it, vi } from 'vitest';
import { actionFor } from './keys';
import { IDLE_CLASS, IDLE_MS, MAX_STEPS, TARGETS, WAKE_CODE, WAKE_MS, WHEEL_MS, WHEEL_STEP, startPointer, towards } from './pointer';

const box = (left: number, top: number, w = 100, h = 100) => ({ left, top, right: left + w, bottom: top + h });

describe('towards', () => {
  it('leads across rows first, then along the row', () => {
    expect(towards(box(0, 0), box(300, 200))).toEqual(['down', 'right']);
    expect(towards(box(300, 200), box(0, 0))).toEqual(['up', 'left']);
    expect(towards(box(0, 0), box(300, 20))).toEqual(['right']); // the same row: they overlap in height
    expect(towards(box(300, 0), box(0, 0))).toEqual(['left']);
    expect(towards(box(0, 0), box(0, 200))).toEqual(['down']);
    expect(towards(box(0, 0), box(0, 0))).toEqual([]);
  });
});

/** A page of rows of tiles that moves its focus by the arrows as the screens do, and notes OK and Back. */
function page(rows: number[], at = { row: 0, col: 0 }) {
  document.body.innerHTML = rows.map((n, r) => `<div class="row">${Array.from({ length: n }, (_, c) => `<div class="tile" data-at="${r},${c}"><img></div>`).join('')}</div>`).join('') + '<p class="plain">text</p>';
  const tiles = Array.from(document.querySelectorAll<HTMLElement>('.tile'));
  for (const tile of tiles) {
    const [r, c] = (tile.dataset.at as string).split(',').map(Number) as [number, number];
    tile.getBoundingClientRect = () => ({ ...box(c * 120, r * 120), width: 100, height: 100 }) as DOMRect;
  }
  const keys: string[] = [];
  const mark = () => tiles.forEach((tile) => tile.classList.toggle('focused', tile.dataset.at === `${at.row},${at.col}`));
  mark();
  const onKey = (event: KeyboardEvent) => {
    if (event.type !== 'keydown') return;
    const action = actionFor(event) as string;
    keys.push(action);
    if (action === 'down' && at.row < rows.length - 1) at = { row: at.row + 1, col: Math.min(at.col, (rows[at.row + 1] as number) - 1) };
    if (action === 'up' && at.row > 0) at = { row: at.row - 1, col: Math.min(at.col, (rows[at.row - 1] as number) - 1) };
    if (action === 'right' && at.col < (rows[at.row] as number) - 1) at = { ...at, col: at.col + 1 };
    if (action === 'left' && at.col > 0) at = { ...at, col: at.col - 1 };
    mark();
  };
  document.addEventListener('keydown', onKey);
  const tile = (r: number, c: number) => document.querySelector(`[data-at="${r},${c}"]`) as HTMLElement;
  return { keys, tile, where: () => at, stop: () => document.removeEventListener('keydown', onKey) };
}

describe('the pointer, as keys', () => {
  let stop = () => {};
  afterEach(() => stop());
  // One pointer per document would add up across tests: each test gets its own page object to listen on.
  const listenOn = () => {
    const target = new EventTarget();
    return {
      page: { querySelectorAll: (s: string) => document.querySelectorAll(s), dispatchEvent: (e: Event) => document.dispatchEvent(e), addEventListener: target.addEventListener.bind(target) as never },
      send: (event: Event, on?: Element) => {
        if (on) Object.defineProperty(event, 'target', { value: on });
        target.dispatchEvent(event);
        return event;
      },
    };
  };

  it('brings focus to what is clicked', () => {
    const p = page([4, 4, 4]);
    stop = p.stop;
    const { page: on, send } = listenOn();
    startPointer(on);
    send(new MouseEvent('click'), p.tile(2, 3).querySelector('img') as Element);
    expect(p.where()).toEqual({ row: 2, col: 3 });
    // A tile: the first click chooses it, the next opens it.
    expect(p.keys).toEqual(['down', 'down', 'right', 'right', 'right']);
    send(new MouseEvent('click'), p.tile(2, 3));
    expect(p.keys).toEqual(['down', 'down', 'right', 'right', 'right', 'select']);
  });

  it('pauses or plays a film at a click anywhere but its controls', () => {
    const p = page([2]);
    stop = p.stop;
    const { page: on, send } = listenOn();
    startPointer(on);
    const film = document.createElement('div');
    film.className = 'player';
    document.body.append(film);
    send(new MouseEvent('click'), film);
    expect(p.keys).toEqual(['playPause']);
  });

  it('reaches a tab from a screen that shows no focus, by Back', () => {
    // Focus is nowhere to be seen (an empty list) until Back brings it to the tabs.
    document.body.innerHTML = '<div class="tab" id="a"></div><div class="tab" id="b"></div><div class="btn" id="c"></div>';
    const [a, b, c] = ['a', 'b', 'c'].map((id) => document.getElementById(id) as HTMLElement) as [HTMLElement, HTMLElement, HTMLElement];
    [a, b, c].forEach((el, i) => (el.getBoundingClientRect = () => ({ ...box(i * 120, 0), width: 100, height: 100 }) as DOMRect));
    const keys: string[] = [];
    const onKey = (event: KeyboardEvent) => {
      if (event.type !== 'keydown') return;
      const action = actionFor(event) as string;
      keys.push(action);
      if (action === 'back') a.classList.add('focused');
      if (action === 'right' && a.classList.contains('focused')) (a.classList.remove('focused'), b.classList.add('focused'));
    };
    document.addEventListener('keydown', onKey);
    stop = () => document.removeEventListener('keydown', onKey);
    const { page: on, send } = listenOn();
    startPointer(on);
    send(new MouseEvent('click'), c); // not a tab: given up, no Back
    expect(keys).toEqual([]);
    send(new MouseEvent('click'), b);
    expect(keys).toEqual(['back', 'right', 'select']);
  });

  it('acts at once on what is not a tile', () => {
    const p = page([3]);
    stop = p.stop;
    for (const tile of Array.from(document.querySelectorAll('.tile'))) tile.className = tile.className.replace('tile', 'btn');
    const { page: on, send } = listenOn();
    startPointer(on);
    send(new MouseEvent('click'), p.tile(0, 2));
    expect(p.keys).toEqual(['right', 'right', 'select']);
  });

  it('presses OK alone on what already has focus, and nothing for a click on anything else', () => {
    const p = page([3]);
    stop = p.stop;
    const { page: on, send } = listenOn();
    startPointer(on);
    send(new MouseEvent('click'), p.tile(0, 0));
    expect(p.keys).toEqual(['select']);
    send(new MouseEvent('click'), document.querySelector('.plain') as Element);
    send(new MouseEvent('click'), document as unknown as Element); // no closest(): not an element
    send(new MouseEvent('click'));
    expect(p.keys).toEqual(['select']);
    expect(TARGETS).toContain('.tile');
  });

  it('takes the other arrow where the first does not move focus, and gives up where none does', () => {
    // A short row below: Down from column 3 lands on its last tile; the click is on the row above's end.
    const p = page([2, 4], { row: 1, col: 3 });
    stop = p.stop;
    const { page: on, send } = listenOn();
    startPointer(on);
    send(new MouseEvent('click'), p.tile(0, 0));
    expect(p.where()).toEqual({ row: 0, col: 0 });
    // A tile focus can never reach (the keys do not lead there): no OK.
    p.keys.length = 0;
    const far = document.createElement('div');
    far.className = 'tile';
    far.getBoundingClientRect = () => ({ ...box(5000, 5000), width: 100, height: 100 }) as DOMRect;
    document.body.append(far);
    send(new MouseEvent('click'), far);
    expect(p.keys).not.toContain('select');
  });

  it('gives up a click with no focus on the page, one hidden, and one too many keys away', () => {
    const p = page([2]);
    stop = p.stop;
    const { page: on, send } = listenOn();
    startPointer(on);
    p.tile(0, 0).getBoundingClientRect = () => ({ ...box(0, 0, 0, 0), width: 0, height: 0 }) as DOMRect; // focus not laid out
    send(new MouseEvent('click'), p.tile(0, 1));
    expect(p.keys).toEqual([]);
    p.stop();
    // Focus that moves at every key and never arrives.
    const q = page([MAX_STEPS + 5]);
    stop = q.stop;
    const never = document.createElement('div');
    never.className = 'tile';
    never.getBoundingClientRect = () => ({ ...box(1e6, 0), width: 100, height: 100 }) as DOMRect;
    document.body.append(never);
    send(new MouseEvent('click'), never);
    expect(q.keys.length).toBe(MAX_STEPS);
    expect(q.keys).not.toContain('select');
  });

  it('turns the right button into Back, without the browser\'s menu', () => {
    const p = page([2]);
    stop = p.stop;
    const { page: on, send } = listenOn();
    startPointer(on);
    const event = send(new MouseEvent('contextmenu', { cancelable: true }));
    expect(event.defaultPrevented).toBe(true);
    expect(p.keys).toEqual(['back']);
  });

  it('turns the wheel into arrows: one per step of scrolling, paced', () => {
    const p = page([2]);
    stop = p.stop;
    const { page: on, send } = listenOn();
    let time = 1000;
    startPointer(on, () => time);
    send(new WheelEvent('wheel', { deltaY: WHEEL_STEP / 2 }));
    expect(p.keys).toEqual([]);
    send(new WheelEvent('wheel', { deltaY: WHEEL_STEP / 2 }));
    expect(p.keys).toEqual(['down']);
    send(new WheelEvent('wheel', { deltaY: WHEEL_STEP })); // too soon
    expect(p.keys).toEqual(['down']);
    time += WHEEL_MS;
    send(new WheelEvent('wheel', { deltaY: -3 * WHEEL_STEP }));
    expect(p.keys).toEqual(['down', 'up']);
    time += WHEEL_MS;
    send(new WheelEvent('wheel', { deltaX: WHEEL_STEP }));
    time += WHEEL_MS;
    send(new WheelEvent('wheel', { deltaX: -WHEEL_STEP }));
    expect(p.keys).toEqual(['down', 'up', 'right', 'left']);
  });

  it('wakes the screen when the pointer moves, now and then, and marks the page once it rests', () => {
    const p = page([2]);
    stop = p.stop;
    const woken: number[] = [];
    const onWake = (event: KeyboardEvent) => event.keyCode === WAKE_CODE && woken.push(event.keyCode);
    document.addEventListener('keydown', onWake);
    const { page: on, send } = listenOn();
    let time = 0;
    const waiting: Array<{ run: () => void; ms: number; off?: boolean }> = [];
    const timers = { set: (run: () => void, ms: number) => waiting[waiting.push({ run, ms }) - 1], clear: (t: unknown) => void (t && ((t as { off?: boolean }).off = true)) };
    const root = document.createElement('div');
    startPointer(on, () => time, root, timers);
    send(new MouseEvent('mousemove'));
    send(new MouseEvent('mousemove')); // at once: no second wake
    expect(woken.length).toBe(1);
    time += WAKE_MS;
    send(new MouseEvent('mousemove'));
    expect(woken.length).toBe(2);
    expect(actionFor({ keyCode: WAKE_CODE })).toBeUndefined();
    // Only the last rest's timer is left; when it runs the page is marked, and a move unmarks it.
    expect(waiting.map((w) => [w.ms, !!w.off])).toEqual([[IDLE_MS, true], [IDLE_MS, true], [IDLE_MS, false]]);
    (waiting[2] as { run: () => void }).run();
    expect(root.classList.contains(IDLE_CLASS)).toBe(true);
    send(new MouseEvent('mousemove'));
    expect(root.classList.contains(IDLE_CLASS)).toBe(false);
    document.removeEventListener('keydown', onWake);
  });

  it('marks nothing where it is given no page root, with timers of its own', () => {
    vi.useFakeTimers();
    const p = page([2]);
    stop = p.stop;
    const { page: on, send } = listenOn();
    startPointer(on);
    send(new MouseEvent('mousemove'));
    send(new MouseEvent('mousemove'));
    vi.advanceTimersByTime(IDLE_MS);
    vi.useRealTimers();
    expect(p.keys).toEqual([undefined]); // the wake: no action
  });

  it('reads the clock itself unless given one', () => {
    const p = page([2]);
    stop = p.stop;
    const { page: on, send } = listenOn();
    startPointer(on);
    send(new WheelEvent('wheel', { deltaY: WHEEL_STEP }));
    expect(p.keys).toEqual(['down']);
  });
});
