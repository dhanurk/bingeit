import { cleanup, render, screen } from '@solidjs/testing-library';
import { createEffect, createRoot, createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeys } from '../remote/use-keys';
import { Clock } from './Clock';
import { CLOCK_TICK_MS, createClock } from './clock-state';
import { Logo } from './Logo';
import { Nav } from './Nav';
import { Shell } from './Shell';
import { createShellState } from './shell-state';
import { readFileSync } from 'node:fs';
import { Splash } from './Splash';
import { Toast, createToasts } from './Toast';

const UP = 38, DOWN = 40, LEFT = 37, RIGHT = 39, OK = 13, BACK = 10009;
const press = (keyCode: number) => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode, cancelable: true }));
const focusedTab = () => document.querySelector('.tab.focused')?.getAttribute('aria-label');
const activeTab = () => document.querySelector('.tab.active')?.getAttribute('aria-label');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Shell', () => {
  const heard: string[] = [];
  beforeEach(() => heard.splice(0));
  function Content(props: { id: string; onUp(): void }) {
    useKeys((action) => {
      if (action === 'up' || action === 'back') return props.onUp();
      heard.push(`${props.id}:${action}`);
    });
    return <p>{props.id} content</p>;
  }
  const mount = () => render(() => <Shell content={(id, onUp) => <Content id={id} onUp={onUp} />} now={() => new Date(2026, 10, 27, 14, 5)} />);

  it('starts on Home with focus in its content, which hears the remote', () => {
    mount();
    expect(activeTab()).toBe('Home');
    expect(focusedTab()).toBeUndefined();
    press(RIGHT);
    expect(heard).toEqual(['home:right']);
  });

  it('moves up to the tabs, switches tab while moving along them, and goes down into the new tab', () => {
    mount();
    press(UP);
    expect(focusedTab()).toBe('Home');
    press(RIGHT);
    expect(activeTab()).toBe('Movies');
    expect(screen.getByText('movies content')).toBeTruthy();
    press(RIGHT); press(RIGHT); press(RIGHT); press(RIGHT); // stops at My List
    expect(activeTab()).toBe('My List');
    press(LEFT);
    press(DOWN);
    expect(focusedTab()).toBeUndefined();
    press(OK);
    expect(heard).toEqual(['anime:select']);
    expect(document.querySelector('[data-tab="home"]')?.classList.contains('hidden')).toBe(true); // kept, hidden
  });

  it('goes to the tab it is asked to, focus in its content, each time it is asked (a laptop\'s search)', () => {
    const [open, setOpen] = createSignal<{ id: 'search'; n: number } | undefined>(undefined);
    render(() => <Shell content={(id, onUp) => <Content id={id} onUp={onUp} />} open={open} />);
    press(UP); // focus in the tabs
    setOpen({ id: 'search', n: 1 });
    expect(activeTab()).toBe('Search');
    expect(focusedTab()).toBeUndefined();
    press(RIGHT);
    expect(heard).toEqual(['search:right']);
    press(BACK);
    press(RIGHT); // to Home
    setOpen({ id: 'search', n: 2 }); // the same tab asked again
    expect(activeTab()).toBe('Search');
  });

  it('goes Home with Back from another tab, and OK in the tabs enters the content', () => {
    mount();
    press(BACK); // the content gives focus to the tabs
    for (let i = 0; i < 3; i++) press(LEFT); // stops at Search
    expect(activeTab()).toBe('Search');
    press(BACK);
    expect(activeTab()).toBe('Home');
    press(BACK); // already Home: stays
    expect(activeTab()).toBe('Home');
    press(OK);
    press(LEFT);
    expect(heard).toEqual(['home:left']);
  });
});

describe('the shell\'s state, which the WebGL screens share', () => {
  it('keeps the selected tab, where focus is, and the tabs made so far, in the order they were first visited', () => {
    const state = createShellState('movies');
    expect([state.tab(), state.zone(), state.visited()]).toEqual(['movies', 'content', ['movies']]);
    state.toBar();
    state.key('up'); // nothing above the bar
    state.key('left');
    state.key('right');
    state.key('right');
    expect([state.tab(), state.zone(), state.visited()]).toEqual(['tv', 'nav', ['movies', 'home', 'tv']]);
    state.key('back');
    state.key('select');
    expect([state.tab(), state.zone(), state.visited()]).toEqual(['home', 'content', ['movies', 'home', 'tv']]);
    state.makeAhead('anime'); // made, not gone to
    state.makeAhead('tv');
    expect([state.tab(), state.visited()]).toEqual(['home', ['movies', 'home', 'tv', 'anime']]);
  });

  it('tells the time anew only when what it shows changes', () => {
    vi.useFakeTimers();
    let t = new Date(2026, 10, 27, 14, 5, 10);
    const told: string[] = [];
    const dispose = createRoot((dispose) => {
      const time = createClock(() => t);
      createEffect(() => told.push(time()));
      return dispose;
    });
    t = new Date(2026, 10, 27, 14, 5, 25);
    vi.advanceTimersByTime(CLOCK_TICK_MS); // the same minute: nothing is told
    expect(told).toHaveLength(1);
    t = new Date(2026, 10, 27, 14, 6, 0);
    vi.advanceTimersByTime(CLOCK_TICK_MS);
    expect(told).toHaveLength(2);
    expect(told[1]).not.toBe(told[0]);
    dispose();
    t = new Date(2026, 10, 27, 14, 7, 0);
    vi.advanceTimersByTime(CLOCK_TICK_MS);
    expect(told).toHaveLength(2);
  });
});

describe('Nav and clock', () => {
  it('shows the logo, every tab and the time, updating every few seconds', () => {
    vi.useFakeTimers();
    let t = new Date(2026, 10, 27, 14, 5);
    render(() => <Nav active="tv" focused="tv" now={() => t} />);
    expect(screen.getAllByRole('tab').map((e) => e.getAttribute('aria-label'))).toEqual(['Search', 'Home', 'Movies', 'TV', 'Anime', 'My List']);
    expect(screen.getByRole('img', { name: 'BingeIt' })).toBeTruthy();
    expect(document.querySelector('.clock')?.textContent).toMatch(/05/);
    t = new Date(2026, 10, 27, 14, 6);
    vi.advanceTimersByTime(15_000);
    expect(document.querySelector('.clock')?.textContent).toMatch(/06/);
  });

  it('reads the real time when not given one', () => {
    render(() => <Clock />);
    expect(document.querySelector('.clock')?.textContent).toMatch(/\d/);
  });
});

describe('Logo, launch screen and toasts', () => {
  it('draws the reel and the bar, each logo with its own mask', () => {
    render(() => (
      <>
        <Logo size="big" />
        <Logo size="navsize" />
      </>
    ));
    const masks = [...document.querySelectorAll('mask')].map((m) => m.id);
    expect(new Set(masks).size).toBe(2);
    expect(document.querySelectorAll('.lbar')).toHaveLength(2);
  });

  it('is the launch screen the page holds, drawn before any script runs (scripts/build.mjs puts it there)', () => {
    render(() => <Splash leaving={false} />);
    // Should this fail after a change to the launch screen, write its new markup to splash.html.
    const drawn = screen.getByTestId('splash').outerHTML.replace(/logo-reel-\d+/g, 'logo-reel-boot');
    expect(readFileSync('src/ui/shell/splash.html', 'utf8').trim()).toBe(drawn);
  });

  it('shows the tagline and fades out when leaving', () => {
    render(() => <Splash leaving={true} />);
    expect(screen.getByText('Keep watching')).toBeTruthy();
    expect(screen.getByTestId('splash').classList.contains('gone')).toBe(true);
  });

  it('shows one toast at a time and hides it after a few seconds', () => {
    vi.useFakeTimers();
    const toasts = createToasts(1000);
    render(() => <Toast toasts={toasts} />);
    toasts.show('Added');
    toasts.show('Liked');
    expect(screen.getByRole('status').textContent).toBe('Liked');
    vi.advanceTimersByTime(1000);
    expect(screen.queryByRole('status')).toBeNull();
    expect(createToasts().text()).toBeUndefined();
  });
});
