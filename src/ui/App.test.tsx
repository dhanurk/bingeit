import { cleanup, render, screen } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Catalog } from '../shared/catalog/catalog';
import type { Health } from '../shared/protocol';
import { STORE_KEY, createTrailerAvailability } from './trailer/availability';
import type { SurfaceEvent } from '../shared/host-protocol';
import { App, DEFAULT_BANDWIDTH_BPS, SPLASH_MAX_MS, SPLASH_MS, badgeTarget, defaultBandwidthBps } from './App';
import type { AskedSearch } from './screens/search-state';
import { progressOf } from './history/progress';
import { BACKDROP_TRAILER_REST_MS } from './title/title-state';
import { PREVIEW_REST_MS } from './design/motion';
import type { VideoPlayer } from './player/video-player';
import { createHistory } from './history/history';
import { createLibrary } from './library/library';
import type { EngineClient } from './service-client';

const health: Health = { app: 'bingeit', version: '1.0.0', runtime: 'node v12.16.3', uptimeSeconds: 1 };
const stats = { peers: 2, discovered: 9, verifiedPieces: 0, badPieces: 0, evictedPieces: 0, downloadedBytes: 0, downloadBps: 0, errors: 0 };
const press = (keyCode: number) => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode }));
const UP = 38, DOWN = 40, LEFT = 37, RIGHT = 39, OK = 13, BACK = 10009;
const tick = () => vi.advanceTimersByTimeAsync(0);
/** Past the launch screen and its fade. */
const start = () => vi.advanceTimersByTimeAsync(SPLASH_MS + 600);
const visible = () => document.querySelector('.layer:not(.hidden)');

const card = { id: 'tt1', kind: 'movie' as const, name: 'Inception' };
function catalog(): Catalog {
  return {
    search: vi.fn(() => Promise.resolve([])),
    list: vi.fn(() => Promise.resolve([card])),
    person: vi.fn(() => Promise.resolve([])),
    detail: vi.fn(() => Promise.resolve({ ...card, genres: [], cast: [], episodes: [] })),
    streams: vi.fn(() => Promise.resolve([{ infoHash: 'h', quality: '1080p' as const, height: 1080, seeds: 9, release: 'R' }])),
    subtitles: vi.fn(() => Promise.resolve([{ id: '1', lang: 'eng', url: 'https://subs/1' }])),
    free: vi.fn(() => Promise.resolve([])),
  };
}
function engine(overrides: Partial<EngineClient> = {}): EngineClient {
  return {
    play: vi.fn(() => Promise.resolve('abc')),
    race: vi.fn(() => Promise.resolve()),
    status: vi.fn(() => Promise.resolve({ phase: 'ready' as const, id: 'abc', stats, files: [], fileIndex: 0, fileLength: 10, bufferedBytes: 10 })),
    stop: vi.fn(() => Promise.resolve()),
    streamUrl: (id) => `http://127.0.0.1:8642/stream/${id}`,
    log: vi.fn(),
    seekHint: vi.fn(),
    ...overrides,
  };
}
const memory = () => {
  const data = new Map<string, string>();
  return createHistory({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) });
};
const lib = () => {
  const data = new Map<string, string>();
  return createLibrary({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) });
};
const fetchText = vi.fn(() => Promise.resolve('1\n00:00:01,000 --> 00:00:02,000\nHi\n'));
function player(): VideoPlayer {
  return { open: vi.fn(() => Promise.resolve({ durationMs: 1000 })), play: vi.fn(), pause: vi.fn(), seek: vi.fn(() => Promise.resolve()), currentMs: () => 0, onEvent: vi.fn(), close: vi.fn(), audioTracks: vi.fn(() => []), selectAudio: vi.fn() };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('App', () => {
  it('shows that the engine is starting, then the home screen', async () => {
    let resolve!: (h: Health) => void;
    render(() => <App connect={() => new Promise((r) => (resolve = r))} engine={engine()} catalog={catalog()} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    expect(screen.getByText('Keep watching')).toBeTruthy(); // the launch screen
    await vi.advanceTimersByTimeAsync(SPLASH_MS + 600);
    expect(screen.getByTestId('splash')).toBeTruthy(); // stays until the engine answers
    resolve(health);
    await tick();
    expect(screen.getByTestId('splash').classList.contains('gone')).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(screen.queryByTestId('splash')).toBeNull();
    expect(screen.getByTestId('hero').querySelector('.title-text')?.textContent).toBe('Inception');
  });

  it('keeps the launch screen until Home has its first row to show, but not for ever', async () => {
    const waiting: Array<(list: (typeof card)[]) => void> = [];
    const arrive = (list: (typeof card)[]) => waiting.forEach((done) => done(list));
    const slow = { ...catalog(), list: vi.fn(() => new Promise<(typeof card)[]>((done) => waiting.push(done))) };
    const { unmount } = render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={slow} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await vi.advanceTimersByTimeAsync(SPLASH_MS + 600);
    expect(screen.getByTestId('splash').classList.contains('gone')).toBe(false); // the lists have not come
    arrive([card]);
    await tick();
    expect(screen.getByTestId('splash').classList.contains('gone')).toBe(true);
    unmount();
    const never = { ...catalog(), list: vi.fn(() => new Promise<(typeof card)[]>(() => undefined)) };
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={never} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await vi.advanceTimersByTimeAsync(SPLASH_MAX_MS - 1);
    expect(screen.getByTestId('splash').classList.contains('gone')).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.getByTestId('splash').classList.contains('gone')).toBe(true);
  });

  it('in the WebGL build, loads the preview player once the app is up and a preview is wanted, while trailers play by themselves', async () => {
    // As the host does: every listener hears it (the page's screens listen too, from the start).
    const listeners: Array<(event: SurfaceEvent) => void> = [];
    const say = (event: SurfaceEvent) => [...listeners].forEach((listener) => listener(event));
    const surface = { show: vi.fn(), hide: vi.fn(), drop: vi.fn(), answer: vi.fn(), previewing: vi.fn(), film: vi.fn(), say: vi.fn(), on: vi.fn((listener: (event: SurfaceEvent) => void) => (listeners.push(listener), () => {})) };
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={catalog()} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} surface={surface} autoplayTrailers />);
    await vi.advanceTimersByTimeAsync(SPLASH_MS + 600);
    say({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(600);
    expect(screen.getByTestId('preview-spot').querySelector('iframe')).toBeNull(); // no preview wanted yet
    say({ type: 'preview', spot: { card: { id: 'tt1', kind: 'movie', name: 'Dune', trailers: ['yt1'] }, x: 0, y: 0 } });
    expect(screen.getByTestId('preview-spot').querySelector('iframe')?.getAttribute('src')).toContain('/trailer.html?mode=kept');
  });

  it('draws no launch screen when the page\'s loader showed Home already, and times starting from then', async () => {
    const surface = { show: vi.fn(), hide: vi.fn(), drop: vi.fn(), answer: vi.fn(), previewing: vi.fn(), film: vi.fn(), say: vi.fn(), on: vi.fn(() => () => {}), revealedAt: 1234 };
    const startup = { mark: vi.fn(), report: vi.fn() };
    const boot = document.createElement('div');
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={catalog()} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} surface={surface} startup={startup} bootSplash={boot} />);
    expect(screen.queryByTestId('splash')).toBeNull();
    expect(startup.mark).toHaveBeenCalledWith('shown', 1234);
    expect(startup.report).not.toHaveBeenCalled(); // reported once the engine answers: it is launched after Home
    await vi.advanceTimersByTimeAsync(SPLASH_MS + 600);
    expect(startup.report).toHaveBeenCalled();
    expect(boot.classList.contains('gone')).toBe(false); // the loader's to fade, not the app's
    expect(surface.show).toHaveBeenCalledWith({ kind: 'tabs' }, true);
  });

  it('keeps the launch screen the page drew, fades it out once Home is ready, then removes it', async () => {
    const listeners: Array<(event: SurfaceEvent) => void> = [];
    const surface = { show: vi.fn(), hide: vi.fn(), drop: vi.fn(), answer: vi.fn(), previewing: vi.fn(), film: vi.fn(), say: vi.fn(), on: vi.fn((listener: (event: SurfaceEvent) => void) => (listeners.push(listener), () => {})) };
    const boot = document.createElement('div');
    boot.className = 'splash';
    document.body.append(boot);
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={catalog()} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} surface={surface} bootSplash={boot} />);
    expect(screen.queryByTestId('splash')).toBeNull(); // not drawn again
    await vi.advanceTimersByTimeAsync(SPLASH_MS);
    expect(boot.classList.contains('gone')).toBe(false);
    [...listeners].forEach((listener) => listener({ type: 'ready' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(boot.classList.contains('gone')).toBe(true);
    expect(boot.isConnected).toBe(true); // fading
    await vi.advanceTimersByTimeAsync(600);
    expect(boot.isConnected).toBe(false);
  });

  it('in the WebGL build, leaves Home to the canvas under the page and acts on what happens there', async () => {
    const listeners: Array<(event: SurfaceEvent) => void> = [];
    // As the host does: those listening when it happens hear it, and a screen that is gone no longer listens.
    const say = (event: SurfaceEvent) => [...listeners].forEach((listener) => listener(event));
    const surface = { show: vi.fn(), hide: vi.fn(), drop: vi.fn(), answer: vi.fn(), previewing: vi.fn(), film: vi.fn(), say: vi.fn(), on: vi.fn((listener: (event: SurfaceEvent) => void) => (listeners.push(listener), () => void listeners.splice(listeners.indexOf(listener), 1))) };
    const eng = engine();
    const cat = catalog();
    render(() => <App connect={() => Promise.resolve(health)} engine={eng} catalog={cat} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} surface={surface} />);
    await vi.advanceTimersByTimeAsync(SPLASH_MS + 600);
    expect(screen.getByTestId('splash').classList.contains('gone')).toBe(false); // until the worker has Home's first row
    expect(screen.queryByTestId('hero')).toBeNull(); // the page draws no top section or rows for Home
    expect(screen.getByTestId('preview-spot').querySelector('iframe')).toBeNull(); // the preview player waits for the app to be up
    say({ type: 'ready' });
    await vi.advanceTimersByTimeAsync(600);
    expect(screen.queryByTestId('splash')).toBeNull();
    expect(screen.getByTestId('preview-spot').querySelector('iframe')).toBeNull(); // Home's trailers play by themselves (HOME_PREVIEWS): the player loads for the first
    // The tabs and their top bar are the worker's: one screen to the page, which draws nothing for them and
    // does not know which tab is selected. The remote is theirs once the launch screen has gone.
    // It is told once of each change: not again when the launch screen, already fading, is gone.
    expect(surface.show.mock.calls).toEqual([[{ kind: 'tabs' }, false], [{ kind: 'tabs' }, true]]);
    expect(document.querySelector('.nav')).toBeNull();
    expect(visible()?.textContent).toBe('');
    press(UP);
    press(RIGHT); // the worker's to act on: the page does nothing with them
    expect(surface.show).toHaveBeenCalledTimes(2);
    say({ type: 'open', card });
    await tick();
    // The title's page is the worker's too: stacked over the tabs, told apart by its key.
    expect(surface.hide).toHaveBeenCalledWith({ kind: 'tabs' });
    const title = { kind: 'title', key: 'title-1', card, bandwidthBps: DEFAULT_BANDWIDTH_BPS };
    expect(surface.show).toHaveBeenLastCalledWith(title, true);
    expect(visible()?.textContent).toBe(''); // the page draws nothing for it
    // What it asks for is done by the page: a person's titles, another title, the trailer, playing.
    say({ type: 'person', person: { name: 'Elliot Page', role: 'Actor' } });
    await tick();
    // A person's titles are the worker's too, stacked over the title's page; one chosen opens over them.
    const person = { kind: 'person', key: 'person-1', person: { name: 'Elliot Page', role: 'Actor' } };
    expect(surface.show).toHaveBeenLastCalledWith(person, true);
    expect(visible()?.textContent).toBe('');
    say({ type: 'open', card: { ...card, id: 'tt2', name: 'Tenet' } });
    expect(surface.show).toHaveBeenLastCalledWith({ ...title, key: 'title-2', card: { ...card, id: 'tt2', name: 'Tenet' } }, true);
    say({ type: 'back' });
    expect(surface.drop).toHaveBeenLastCalledWith('title-2');
    expect(surface.show).toHaveBeenLastCalledWith(person, true);
    say({ type: 'back' });
    expect(surface.drop).toHaveBeenLastCalledWith('person-1');
    expect(surface.show).toHaveBeenLastCalledWith(title, true);
    say({ type: 'open', card: { ...card, id: 'tt3', name: 'Dunkirk' } }); // from its More like this
    expect(surface.show).toHaveBeenLastCalledWith({ ...title, key: 'title-3', card: { ...card, id: 'tt3', name: 'Dunkirk' } }, true);
    say({ type: 'back' });
    expect(surface.drop).toHaveBeenLastCalledWith('title-3');
    expect(surface.show).toHaveBeenLastCalledWith(title, true);
    // The full trailer: its interface is the worker's, over the page's player (loaded now, as it is asked
    // for), under the canvas, which plays the trailer whole.
    const trailer = { type: 'trailer' as const, title: { ...card, genres: [], cast: [], episodes: [], trailers: ['yt1'] }, playLabel: 'Play the film' };
    say(trailer);
    await tick();
    const frame = screen.getByTestId('preview-spot').querySelector('iframe') as HTMLIFrameElement;
    const posted: unknown[] = [];
    vi.spyOn(frame.contentWindow as Window, 'postMessage').mockImplementation((message: unknown) => void posted.push(message));
    window.dispatchEvent(new MessageEvent('message', { data: { source: 'bingeit-trailer', state: 'ready' }, source: frame.contentWindow }));
    await tick();
    expect(surface.show).toHaveBeenLastCalledWith({ kind: 'trailer', key: 'trailer-1', name: 'Inception', logo: undefined, playLabel: 'Play the film' }, true);
    expect(visible()?.textContent).toBe(''); // the page draws nothing for it
    expect(document.querySelectorAll('iframe')).toHaveLength(1); // no second player
    expect(posted.at(-1)).toEqual({ target: 'bingeit-trailer', cmd: 'load', id: 'yt1', whole: true });
    expect(screen.getByTestId('preview-spot').classList.contains('under')).toBe(true);
    expect(surface.film).toHaveBeenLastCalledWith('trailer-1', expect.objectContaining({ started: false, playing: true }));
    say({ type: 'film', ask: { do: 'close' } }); // Back from it
    expect(surface.drop).toHaveBeenLastCalledWith('trailer-1');
    expect(surface.show).toHaveBeenLastCalledWith(title, true);
    expect(posted.at(-1)).toEqual({ target: 'bingeit-trailer', cmd: 'pause' });
    say(trailer);
    await tick();
    expect(surface.show).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'trailer', key: 'trailer-2' }), true);
    say({ type: 'film', ask: { do: 'title' } }); // its Play button: the title's page is told to play
    expect(surface.drop).toHaveBeenLastCalledWith('trailer-2');
    expect(surface.answer).toHaveBeenLastCalledWith({ picked: 'play' });
    // While the title starts: the worker draws that too, and asks the engine how it goes. The page starts
    // it, and hears when the film can play.
    const request = { card: { ...card, logo: 'l/1', background: 'b/1' }, playKey: card.id, title: card.name, magnet: 'magnet:?xt=urn:btih:abc', release: 'r', label: '1080p · 2 GB', subtitles: { kind: 'movie' as const, id: card.id } };
    say({ type: 'play', request });
    await tick();
    expect(eng.play).toHaveBeenCalledWith(request.magnet, undefined);
    const starting = { kind: 'starting', key: 'starting-1', title: 'Inception', logo: 'l/1', subtitle: undefined, backdrop: 'b/1', resumeAtMs: 0, label: '1080p · 2 GB' };
    expect(surface.show).toHaveBeenLastCalledWith(starting, true);
    expect(visible()?.textContent).toBe('');
    await vi.advanceTimersByTimeAsync(2000);
    expect(eng.status).not.toHaveBeenCalled(); // one asks the engine, and it is not the page
    say({ type: 'back' }); // given up
    expect(eng.stop).toHaveBeenCalledTimes(1);
    expect(surface.drop).toHaveBeenLastCalledWith('starting-1');
    expect(surface.show).toHaveBeenLastCalledWith(title, true);
    // Versions racing: none is named, the worker's screen shows them all.
    say({ type: 'play', request: { ...request, candidates: [{ magnet: request.magnet, bitrateBps: 1, height: 1080, label: '1080p' }] } });
    await tick();
    expect(eng.race).toHaveBeenCalledTimes(1);
    expect(surface.show).toHaveBeenLastCalledWith({ ...starting, key: 'starting-2', label: undefined }, true);
    say({ type: 'started', id: 'abc', release: 'Inception.2010.1080p', fileIndex: 0 });
    await tick();
    // The film is the page's; the interface over it is the worker's, told apart by its key and told of the film.
    expect(surface.drop).toHaveBeenLastCalledWith('starting-2');
    expect(surface.show).toHaveBeenLastCalledWith({ kind: 'player', key: 'player-1', request: expect.objectContaining({ magnet: request.magnet, release: 'Inception.2010.1080p', fileIndex: 0, label: '1080p' }) }, true);
    expect(document.body.classList.contains('playing')).toBe(true);
    expect(visible()?.textContent).toBe(''); // the page draws nothing over the film: not its art either
    await tick();
    expect(surface.film).toHaveBeenCalledWith('player-1', expect.objectContaining({ started: true, playing: true, duration: 1000 }));
    // What the interface asks that is not the film's to do: another version, another episode, leaving.
    say({ type: 'film', ask: { do: 'version', choice: { kind: 'auto' }, atMs: 500 } });
    await tick();
    expect(surface.drop).toHaveBeenLastCalledWith('player-1');
    // Restarting on the best version (the only one there is), from where it was.
    expect(surface.show).toHaveBeenLastCalledWith({ kind: 'starting', key: 'starting-3', title: 'Inception', logo: 'l/1', subtitle: undefined, backdrop: 'b/1', resumeAtMs: 500, label: '1080p · 9 seeds' }, true);
    say({ type: 'started', id: 'h', release: undefined, fileIndex: 0 });
    await tick();
    expect(surface.show).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'player', key: 'player-2', request: expect.objectContaining({ startAtMs: 500 }) }), true);
    say({ type: 'film', ask: { do: 'episode', episode: { id: 'tt1:1:2', season: 1, episode: 2, name: 'Two' } } });
    await tick();
    expect(surface.show).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'starting', key: 'starting-4', subtitle: 'S1:E2 · Two' }), true);
    say({ type: 'started', id: 'h', release: undefined, fileIndex: 0 });
    await tick();
    expect(surface.show).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'player-3' }), true);
    // What the page has to say of its own doings (an episode nobody shares) is the worker's to draw.
    vi.mocked(cat.streams).mockResolvedValueOnce([]);
    say({ type: 'film', ask: { do: 'episode', episode: { id: 'tt1:1:3', season: 1, episode: 3, name: 'Three' } } });
    await tick();
    expect(surface.say).toHaveBeenLastCalledWith('Nobody is sharing S1:E3 right now');
    expect(document.querySelector('.toast')).toBeNull();
    say({ type: 'film', ask: { do: 'close' } });
    expect(surface.drop).toHaveBeenLastCalledWith('player-3');
    expect(surface.show).toHaveBeenLastCalledWith(title, true); // back on the title's page
    expect(document.body.classList.contains('playing')).toBe(false);
    // The engine refuses to start something: the message is the worker's too. OK or Back there comes back.
    vi.mocked(eng.play).mockRejectedValueOnce(new Error('No such torrent'));
    say({ type: 'play', request });
    await tick();
    expect(surface.show).toHaveBeenLastCalledWith({ kind: 'problem', key: 'problem-1', message: 'No such torrent' }, true);
    expect(visible()?.textContent).toBe('');
    say({ type: 'back' });
    expect(surface.drop).toHaveBeenLastCalledWith('problem-1');
    expect(surface.show).toHaveBeenLastCalledWith(title, true);
  });

  it('shows the failure when the engine does not start', async () => {
    render(() => <App connect={() => Promise.reject(new Error('The BingeIt engine did not start'))} engine={engine()} catalog={catalog()} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    expect(screen.getByRole('alert').textContent).toBe('The BingeIt engine did not start');
  });

  it('a search typed on a laptop goes back to the tabs and opens Search with it, but never interrupts a film', async () => {
    const [asked, setAsked] = createSignal<AskedSearch | undefined>(undefined);
    const e = engine();
    const c = catalog();
    c.search = vi.fn(() => Promise.resolve([card]));
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} askedSearch={asked} />);
    await start();
    press(OK); // a title page is open
    await tick();
    setAsked({ text: 'dune', n: 1 });
    await tick();
    expect(visible()?.querySelector('[data-tab="search"]:not(.hidden) [data-testid="query"]')?.textContent).toBe('dune');
    await vi.advanceTimersByTimeAsync(400);
    expect(c.search).toHaveBeenCalledWith('dune');
    press(OK); // the first title found, focused for the remote
    await tick();
    press(OK); // Play
    await tick();
    await tick();
    expect(document.body.classList.contains('playing')).toBe(true);
    setAsked({ text: 'blade runner', n: 2 });
    await tick();
    expect(e.log).toHaveBeenCalledWith('dev: search "blade runner" waits behind the film');
    expect(document.body.classList.contains('playing')).toBe(true);
  });

  it('opens a title Search found when a phone asks, from any page, but never over a film; and passes on what Search found', async () => {
    const [asked, setAsked] = createSignal<AskedSearch | undefined>(undefined);
    const [open, setOpen] = createSignal<{ id: string; n: number } | undefined>(undefined);
    const c = catalog();
    c.search = vi.fn(() => Promise.resolve([card]));
    const found = vi.fn();
    const e = engine();
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} askedSearch={asked} askedOpen={open} onSearchResults={found} />);
    await start();
    setAsked({ text: 'inception', n: 1 });
    await vi.advanceTimersByTimeAsync(400);
    expect(found).toHaveBeenCalledWith('inception', [card]);
    press(BACK); // to the tabs
    press(39); // to Home: the title is opened from there all the same
    await tick();
    setOpen({ id: 'tt1', n: 2 });
    await tick();
    expect(visible()?.querySelector('.info .title-text')?.textContent).toBe('Inception');
    press(OK); // Play
    await tick();
    await tick();
    expect(document.body.classList.contains('playing')).toBe(true);
    setOpen({ id: 'tt1', n: 3 });
    await tick();
    expect(e.log).toHaveBeenCalledWith('dev: open tt1 waits behind the film');
    expect(document.body.classList.contains('playing')).toBe(true);
  });

  it('goes home → title → playing, and Back steps back through it, stopping the download', async () => {
    const e = engine();
    const p = player();
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={catalog()} createPlayer={() => p} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK); // open Inception
    await tick();
    expect(visible()?.querySelector('.info .title-text')?.textContent).toBe('Inception');
    press(OK); // Play
    await tick(); // the versions it looked up when the page opened
    expect(e.play).toHaveBeenCalledWith('magnet:?xt=urn:btih:h&dn=R', undefined);
    await tick();
    expect(p.open).toHaveBeenCalledWith('http://127.0.0.1:8642/stream/abc');
    await tick();
    expect(fetchText).toHaveBeenCalledWith('https://subs/1'); // English subtitles for what plays
    press(39); // scrubbing tells the engine where to fetch
    expect(e.seekHint).toHaveBeenCalled();
    expect(document.body.classList.contains('playing')).toBe(true);
    p.currentMs = () => 120_000; // watched two minutes of a 100-minute film
    (p.open as ReturnType<typeof vi.fn>).mockResolvedValue({ durationMs: 6_000_000 });
    press(BACK);
    await tick();
    expect(e.stop).toHaveBeenCalled();
    expect(document.body.classList.contains('playing')).toBe(false);
    expect(visible()?.classList.contains('hidden')).toBe(false);
    expect(visible()?.querySelector('.page .info')).toBeTruthy();
    press(BACK);
    expect(visible()?.querySelector('.browse-tab')).toBeTruthy();
  });

  it('resumes where a title was stopped and lists it under Continue watching', async () => {
    const history = memory();
    history.save({ card, playKey: 'tt1', positionMs: 600_000, durationMs: 6_000_000 });
    const p = player();
    (p.open as ReturnType<typeof vi.fn>).mockResolvedValue({ durationMs: 6_000_000 });
    p.currentMs = () => 700_000;
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={catalog()} createPlayer={() => p} fetchText={fetchText} history={history} library={lib()} />);
    await start();
    expect(document.querySelector('.row-title')?.textContent).toBe('Continue watching');
    expect(document.querySelector('.cw')?.textContent).toBe('90 min left');
    press(OK);
    await tick();
    press(OK);
    await tick();
    expect(p.seek).toHaveBeenCalledWith(600_000);
    press(BACK);
    await tick();
    expect(history.resumeAt('tt1')).toBe(700_000);
    p.seek = vi.fn(() => Promise.resolve());
    press(RIGHT);
    press(OK); // Start over: from the beginning, whatever was saved
    await tick();
    await tick();
    expect(p.seek).not.toHaveBeenCalled();
  });

  it('going back while the engine restarts mid-film: a restart that then fails shows no problem', async () => {
    let fail: (error: Error) => void = () => {};
    const connect = vi.fn().mockResolvedValueOnce(health).mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const players: Array<VideoPlayer & { emit(ev: unknown): void }> = [];
    const make = () => {
      const p = player();
      let listener: (ev: unknown) => void = () => {};
      p.onEvent = (l) => void (listener = l as never);
      players.push(Object.assign(p, { emit: (ev: unknown) => listener(ev) }));
      return p;
    };
    const e = engine();
    render(() => <App connect={connect} engine={e} catalog={catalog()} createPlayer={make} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK);
    await tick();
    players[0]!.emit({ type: 'time', ms: 1000 });
    players[0]!.emit({ type: 'error', message: 'PLAYER_ERROR_CONNECTION_FAILED' }); // the restart begins
    await tick();
    press(BACK);
    await tick();
    fail(new Error('The BingeIt engine did not start'));
    await tick();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(e.play).toHaveBeenCalledTimes(1);
  });

  it('restarts the engine and resumes when the stream breaks mid-film', async () => {
    const history = memory();
    const e = engine();
    const players: VideoPlayer[] = [];
    const make = () => {
      const p = player();
      (p.open as ReturnType<typeof vi.fn>).mockResolvedValue({ durationMs: 6_000_000 });
      p.currentMs = () => 900_000;
      let listener: (ev: unknown) => void = () => {};
      p.onEvent = (l) => void (listener = l as never);
      Object.assign(p, { emit: (ev: unknown) => listener(ev) });
      players.push(p);
      return p;
    };
    const connect = vi.fn(() => Promise.resolve(health));
    render(() => <App connect={connect} engine={e} catalog={catalog()} createPlayer={make} fetchText={fetchText} history={history} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK);
    await tick();
    const first = players[0] as VideoPlayer & { emit(ev: unknown): void };
    first.emit({ type: 'time', ms: 900_000 });
    first.emit({ type: 'error', message: 'PLAYER_ERROR_CONNECTION_FAILED' });
    await tick();
    await tick();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(e.play).toHaveBeenCalledTimes(2);
    expect(players).toHaveLength(2);
    expect(players[1]!.seek).toHaveBeenCalledWith(900_000);
    cleanup();
    const failing = vi.fn().mockResolvedValueOnce(health).mockRejectedValue(new Error('The BingeIt engine did not start'));
    players.length = 0;
    render(() => <App connect={failing} engine={engine()} catalog={catalog()} createPlayer={make} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK);
    await tick();
    const again = players[0] as VideoPlayer & { emit(ev: unknown): void };
    again.emit({ type: 'time', ms: 1000 });
    again.emit({ type: 'error', message: 'x' });
    await tick();
    expect(screen.getByRole('alert').textContent).toBe('The BingeIt engine did not start');
  });

  it('races the versions when Play is pressed, and plays the winner', async () => {
    const c = catalog();
    c.streams = vi.fn(() =>
      Promise.resolve([
        { infoHash: 'a', quality: '1080p' as const, height: 1080, seeds: 9, release: 'A', sizeBytes: 1e9 },
        { infoHash: 'b', quality: '720p' as const, height: 720, seeds: 9, release: 'B', sizeBytes: 5e8 },
      ]),
    );
    const ready = { phase: 'ready' as const, id: 'won', name: 'B release', stats, files: [], fileIndex: 0, fileLength: 10, bufferedBytes: 10 };
    // After the race, the winner connects first: the starting screen must not name the version asked for.
    const e = engine({ status: vi.fn().mockResolvedValueOnce({ phase: 'finding' as const, id: 'won', stats }).mockResolvedValue(ready) });
    const p = player();
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={() => p} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK);
    await tick();
    expect(e.play).not.toHaveBeenCalled();
    expect((e.race as ReturnType<typeof vi.fn>).mock.calls[0]![0].map((x: { label: string }) => x.label)).toEqual(['1080p · 954 MB · 9 seeds', '720p · 477 MB · 9 seeds']);
    expect(screen.getByTestId('start-status').textContent).toBe('Connecting to people sharing it…');
    await vi.advanceTimersByTimeAsync(600);
    expect(p.open).toHaveBeenCalledWith('http://127.0.0.1:8642/stream/won');
  });

  it('tries the race again when the engine did not answer, reconnecting between tries', async () => {
    const c = catalog();
    c.streams = vi.fn(() =>
      Promise.resolve([
        { infoHash: 'a', quality: '1080p' as const, height: 1080, seeds: 9, release: 'A', sizeBytes: 1e9 },
        { infoHash: 'b', quality: '720p' as const, height: 720, seeds: 9, release: 'B', sizeBytes: 5e8 },
      ]),
    );
    const race = vi.fn<EngineClient['race']>().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(undefined);
    const e = engine({ race });
    const connect = vi.fn(() => Promise.resolve(health));
    render(() => <App connect={connect} engine={e} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK);
    await tick();
    expect(race).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000); // the wait before the second try
    expect(race).toHaveBeenCalledTimes(2);
    expect(connect).toHaveBeenCalledTimes(2); // at boot, then between the tries
    expect(e.log).toHaveBeenCalledWith('start: try 1 of 3 failed: Failed to fetch');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('falls back to the best version alone when the race fails 3 times, then says what was tried if that fails', async () => {
    const c = catalog();
    c.streams = vi.fn(() =>
      Promise.resolve([
        { infoHash: 'a', quality: '1080p' as const, height: 1080, seeds: 9, release: 'A', sizeBytes: 1e9 },
        { infoHash: 'b', quality: '720p' as const, height: 720, seeds: 9, release: 'B', sizeBytes: 5e8 },
      ]),
    );
    const down = () => Promise.reject(new TypeError('Failed to fetch'));
    const e = engine({ race: vi.fn(down), play: vi.fn(down) });
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK);
    await tick();
    await vi.advanceTimersByTimeAsync(3000); // 1 s, then 2 s between the tries
    expect(e.race).toHaveBeenCalledTimes(3);
    // The failsafe: the best version (listed first) on its own.
    expect(e.play).toHaveBeenCalledTimes(1);
    expect(vi.mocked(e.play).mock.calls[0]![0]).toContain('btih:a');
    expect(screen.getByRole('alert').textContent).toBe('The BingeIt engine did not answer after 3 tries. Check that the TV is online, then try again.');
  });

  it('going back while a start retries ends it: no more tries, no failsafe, no problem over the title page', async () => {
    const c = catalog();
    c.streams = vi.fn(() =>
      Promise.resolve([
        { infoHash: 'a', quality: '1080p' as const, height: 1080, seeds: 9, release: 'A', sizeBytes: 1e9 },
        { infoHash: 'b', quality: '720p' as const, height: 720, seeds: 9, release: 'B', sizeBytes: 5e8 },
      ]),
    );
    const down = () => Promise.reject(new TypeError('Failed to fetch'));
    const e = engine({ race: vi.fn(down), play: vi.fn(down) });
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK);
    await tick();
    expect(e.race).toHaveBeenCalledTimes(1);
    press(BACK); // during the wait before the second try
    await vi.advanceTimersByTimeAsync(5000);
    expect(e.race).toHaveBeenCalledTimes(1);
    expect(e.play).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a start that reaches the engine after the viewer went back is stopped, unless another start has begun', async () => {
    const c = catalog();
    c.streams = vi.fn(() =>
      Promise.resolve([
        { infoHash: 'a', quality: '1080p' as const, height: 1080, seeds: 9, release: 'A', sizeBytes: 1e9 },
        { infoHash: 'b', quality: '720p' as const, height: 720, seeds: 9, release: 'B', sizeBytes: 5e8 },
      ]),
    );
    const answers: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
    const race = vi.fn(() => new Promise<void>((resolve, reject) => answers.push({ resolve, reject })));
    const e = engine({ race });
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK); // start 1: its request hangs
    await tick();
    press(BACK);
    await tick();
    expect(e.stop).toHaveBeenCalledTimes(1);
    answers[0]!.resolve(); // it reaches the engine now: nothing has started since, so it is stopped
    await tick();
    expect(e.stop).toHaveBeenCalledTimes(2);
    for (let i = 2; i <= 4; i++) {
      press(OK); // starts 2, 3 and 4, each left by going back but the last
      await tick();
      if (i < 4) press(BACK);
      await tick();
    }
    expect(answers).toHaveLength(4);
    const stops = vi.mocked(e.stop).mock.calls.length;
    answers[1]!.resolve(); // start 2 arrives late, but start 4 has begun since: left alone
    answers[2]!.reject(new Error('not a magnet link')); // start 3 is refused late: no problem over start 4
    await tick();
    expect(e.stop).toHaveBeenCalledTimes(stops);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('never plays an earlier film the engine still reports while this one starts', async () => {
    const A = 'a'.repeat(40);
    const B = 'b'.repeat(40);
    const c = catalog();
    c.streams = vi.fn(() =>
      Promise.resolve([
        { infoHash: A, quality: '1080p' as const, height: 1080, seeds: 9, release: 'A', sizeBytes: 1e9 },
        { infoHash: B, quality: '720p' as const, height: 720, seeds: 9, release: 'B', sizeBytes: 5e8 },
      ]),
    );
    const stale = { phase: 'ready' as const, id: 'c'.repeat(40), name: 'Earlier film', stats, files: [], fileIndex: 0, fileLength: 10, bufferedBytes: 10 };
    const own = { phase: 'ready' as const, id: B, name: 'B release', stats, files: [], fileIndex: 0, fileLength: 10, bufferedBytes: 10 };
    const e = engine({ status: vi.fn().mockResolvedValueOnce(stale).mockResolvedValueOnce(stale).mockResolvedValue(own) });
    const p = player();
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={() => p} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK);
    await tick();
    await vi.advanceTimersByTimeAsync(600);
    expect(p.open).not.toHaveBeenCalledWith(`http://127.0.0.1:8642/stream/${'c'.repeat(40)}`);
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.open).toHaveBeenCalledWith(`http://127.0.0.1:8642/stream/${B}`);
  });

  it('on resume with a set race size, counts the last played version in', async () => {
    vi.stubEnv('BINGEIT_RACE_SIZE', '2');
    const c = catalog();
    c.streams = vi.fn(() =>
      Promise.resolve([
        { infoHash: 'a', quality: '1080p' as const, height: 1080, seeds: 9, release: 'A', sizeBytes: 1e9 },
        { infoHash: 'c', quality: '1080p' as const, height: 1080, seeds: 3, release: 'C', sizeBytes: 1e9 },
        { infoHash: 'b', quality: '720p' as const, height: 720, seeds: 9, release: 'B', sizeBytes: 5e8 },
      ]),
    );
    const history = memory();
    history.save({ card, playKey: 'tt1', positionMs: 600_000, durationMs: 6_000_000, source: { magnet: 'magnet:?xt=urn:btih:b&dn=B', release: 'B', height: 720, label: '720p' } });
    const e = engine();
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={player} fetchText={fetchText} history={history} library={lib()} />);
    await start();
    press(DOWN);
    press(OK);
    await tick();
    press(OK);
    await tick();
    const raced = (e.race as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Array<{ label: string; preferred?: boolean }>;
    expect(raced.map((x) => [x.label, x.preferred === true])).toEqual([
      ['Last played · 720p', true],
      ['1080p · 954 MB · 9 seeds', false],
    ]);
    vi.unstubAllEnvs();
  });

  it('on resume races the torrent played last time first, and remembers the winner', async () => {
    const c = catalog();
    c.streams = vi.fn(() =>
      Promise.resolve([
        { infoHash: 'a', quality: '1080p' as const, height: 1080, seeds: 9, release: 'A', sizeBytes: 1e9 },
        { infoHash: 'b', quality: '720p' as const, height: 720, seeds: 9, release: 'B', sizeBytes: 5e8 },
      ]),
    );
    const history = memory();
    history.save({ card, playKey: 'tt1', positionMs: 600_000, durationMs: 6_000_000, source: { magnet: 'magnet:?xt=urn:btih:b&dn=B', release: 'B', height: 720, label: 'Last played · Last played · 720p', fileIndex: 2 } }); // as an earlier build saved it: the words stacked up at each resume
    const e = engine({ status: vi.fn(() => Promise.resolve({ phase: 'ready' as const, id: 'b', name: 'B', stats, files: [], fileIndex: 2, fileLength: 10, bufferedBytes: 10 })) });
    const p = player();
    (p.open as ReturnType<typeof vi.fn>).mockResolvedValue({ durationMs: 6_000_000 });
    p.currentMs = () => 700_000;
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={() => p} fetchText={fetchText} history={history} library={lib()} />);
    await start();
    press(DOWN); // past Continue watching, which would resume at once: the title page's Play races
    press(OK);
    await tick();
    press(OK);
    await tick();
    const raced = (e.race as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Array<{ magnet: string; label: string; preferred?: boolean; fileIndex?: number }>;
    expect(raced.map((x) => [x.label, x.preferred === true, x.fileIndex])).toEqual([
      ['Last played · 720p', true, 2],
      ['1080p · 954 MB · 9 seeds', false, undefined],
    ]);
    // Once the race is asked for, the engine hears where the film resumes: 10 min of 100, a tenth in.
    expect(e.seekHint).toHaveBeenCalledWith(0.1, true); // a resume, not a seek
    press(BACK);
    await tick();
    expect(history.lastSource('tt1')).toEqual({ magnet: 'magnet:?xt=urn:btih:b&dn=B', release: 'B', height: 720, label: '720p', fileIndex: 2 }); // its own label, without the words it raced under
  });

  it('labels a remembered torrent plainly when little is known about it', async () => {
    const c = catalog();
    c.streams = vi.fn(() =>
      Promise.resolve([
        { infoHash: 'a', quality: '1080p' as const, height: 1080, seeds: 9, release: 'A', sizeBytes: 1e9 },
        { infoHash: 'b', quality: '720p' as const, height: 720, seeds: 9, release: 'B', sizeBytes: 5e8 },
      ]),
    );
    const history = memory();
    history.save({ card, playKey: 'tt1', positionMs: 600_000, durationMs: 6_000_000, source: { magnet: 'magnet:?dn=odd', release: 'R' } });
    const e = engine();
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={player} fetchText={fetchText} history={history} library={lib()} />);
    await start();
    press(DOWN);
    press(OK);
    await tick();
    press(OK);
    await tick();
    const raced = (e.race as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Array<{ label: string; height: number }>;
    expect(raced.map((x) => [x.label, x.height])).toEqual([
      ['Last played', 0],
      ['1080p · 954 MB · 9 seeds', 1080],
      ['720p · 477 MB · 9 seeds', 720],
    ]);
  });

  it('resumes straight from Continue watching on the torrent and moment it stopped', async () => {
    const history = memory();
    history.save({ card: { ...card, kind: 'series' }, playKey: 'tt1:2:5', positionMs: 600_000, durationMs: 3_000_000, episodeTitle: 'S2:E5 · Pilot', source: { magnet: 'magnet:?xt=urn:btih:b', release: 'B', height: 720, label: '720p', fileIndex: 3 } });
    history.save({ card: { ...card, id: 'tt2', name: 'Plain' }, playKey: 'tt2', positionMs: 600_000, durationMs: 3_000_000, source: { magnet: 'magnet:?xt=urn:btih:c', release: 'C' } });
    const e = engine();
    const c = catalog();
    const p = player();
    (p.open as ReturnType<typeof vi.fn>).mockResolvedValue({ durationMs: 3_000_000 });
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={() => p} fetchText={fetchText} history={history} library={lib()} />);
    await start();
    expect([...(document.querySelector('[data-testid="row"]') as HTMLElement).querySelectorAll('.cw')].map((x) => x.textContent)).toEqual(['40 min left', 'S2:E5 · 40 min left']);
    press(RIGHT);
    press(OK);
    await tick();
    expect(e.play).toHaveBeenCalledWith('magnet:?xt=urn:btih:b', 3);
    // Straight to playing, no title page first: details are only fetched afterwards, for the player's episodes.
    const first = (f: unknown) => (f as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0] ?? Infinity;
    expect(first(c.detail)).toBeGreaterThan(first(e.play));
    await vi.advanceTimersByTimeAsync(2000);
    expect(p.seek).toHaveBeenCalledWith(600_000);
    expect(c.subtitles).toHaveBeenCalledWith({ kind: 'series', id: 'tt1:2:5' });
    press(BACK);
    await tick();
    press(LEFT);
    press(OK); // a remembered torrent without file index or quality
    await tick();
    expect(e.play).toHaveBeenLastCalledWith('magnet:?xt=urn:btih:c', undefined);
  });

  it('switches to the Movies, TV, Anime and My List tabs, each with its own rows', async () => {
    const c = catalog();
    const library = lib();
    library.toggleList({ ...card, id: 'tt9', name: 'Kept', kind: 'anime' });
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={library} />);
    await start();
    press(UP);
    press(RIGHT); // Movies
    await tick();
    expect(c.list).toHaveBeenCalledWith('movie', 'imdbRating');
    press(RIGHT); press(RIGHT); // TV, Anime
    await tick();
    expect(c.list).toHaveBeenCalledWith('anime', 'kitsu-anime-airing');
    press(RIGHT); // My List
    expect(visible()?.querySelector('[data-tab="mylist"]:not(.hidden) .row-title')?.textContent).toBe('My List · 1 title');
    expect(visible()?.querySelector('[data-tab="mylist"]:not(.hidden) .tile .fallback')?.textContent).toBe('Kept');
  });

  it('shows an empty My List with a hint, and counts titles', async () => {
    const library = lib();
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={catalog()} createPlayer={player} fetchText={fetchText} history={memory()} library={library} />);
    await start();
    press(UP);
    for (let i = 0; i < 4; i++) press(RIGHT);
    expect(visible()?.querySelector('[data-tab="mylist"] [data-testid="empty"]')?.textContent).toContain('Your list is empty.');
    library.toggleList({ ...card, id: 'a' });
    library.toggleList({ ...card, id: 'b' });
    await tick();
    expect(visible()?.querySelector('[data-tab="mylist"] .row-title')?.textContent).toBe('My List · 2 titles');
  });

  it('looks up quality badges once per title, for films and first episodes', async () => {
    const c = catalog();
    c.streams = vi.fn(() => Promise.resolve([{ infoHash: 'h', quality: '2160p' as const, height: 2160, seeds: 9, release: 'R', hdr: 'hdr10' as const }]));
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    await vi.advanceTimersByTimeAsync(1000);
    expect([...document.querySelectorAll('.hero .badge')].map((b) => b.textContent)).toEqual(['4K', 'HDR']);
    press(DOWN); // the same title in the next row: no second lookup
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.streams).toHaveBeenCalledTimes(1);
    expect(badgeTarget({ id: 'tt2', kind: 'series', name: 'S' })).toEqual({ kind: 'series', id: 'tt2:1:1' });
    expect(badgeTarget({ id: 'kitsu:1', kind: 'anime', name: 'A' })).toEqual({ kind: 'series', id: 'kitsu:1:1' });
  });

  it('plays the focused tile\'s trailer from the engine\'s page after a rest', async () => {
    const c = catalog();
    c.list = vi.fn(() => Promise.resolve([{ ...card, trailers: ['yt1'] }]));
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    await vi.advanceTimersByTimeAsync(PREVIEW_REST_MS);
    expect(document.querySelector('.tile.expanded iframe')?.getAttribute('src')).toBe('http://127.0.0.1:8642/trailer.html?v=yt1&mode=preview');
  });

  it("on a lite build starts no trailer by itself when focus rests: YouTube's player stalled the page", async () => {
    vi.stubEnv('BINGEIT_LITE', '1');
    const c = catalog();
    c.list = vi.fn(() => Promise.resolve([{ ...card, trailers: ['yt1'] }]));
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    await vi.advanceTimersByTimeAsync(PREVIEW_REST_MS * 2);
    expect(document.querySelector('.tile.expanded')).toBeTruthy(); // the tile still widens on its picture
    expect(document.querySelector('iframe')).toBeNull();
    vi.unstubAllEnvs();
  });

  it('streams no trailer out of sight: a covered screen or a tab left behind drops its preview', async () => {
    const c = catalog();
    c.list = vi.fn(() => Promise.resolve([{ ...card, trailers: ['yt1'] }]));
    c.detail = vi.fn(() => Promise.resolve({ ...card, trailers: ['yt1'], genres: [], cast: [], episodes: [] }));
    const e = engine();
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    await vi.advanceTimersByTimeAsync(PREVIEW_REST_MS);
    expect(document.querySelectorAll('iframe')).toHaveLength(1); // Home's preview
    press(OK); // the title page covers Home
    await vi.advanceTimersByTimeAsync(BACKDROP_TRAILER_REST_MS + 300);
    const frames = () => [...document.querySelectorAll('iframe')].map((f) => f.closest('.layer') === visible());
    expect(frames()).toEqual([true]); // only the title page's backdrop trailer, on top
    press(OK); // Play: the race covers the title page
    await tick();
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
    press(BACK); // back on the title page: its trailer comes back
    await vi.advanceTimersByTimeAsync(BACKDROP_TRAILER_REST_MS + 300);
    expect(frames()).toEqual([true]);
    press(BACK); // Home again; then leave the tab
    await vi.advanceTimersByTimeAsync(600);
    expect(frames()).toEqual([true]);
    press(UP); press(RIGHT); // the Movies tab: Home stays mounted, hidden
    await tick();
    expect(document.querySelectorAll('[data-tab="home"] iframe')).toHaveLength(0);
  });

  it('takes away the Trailer button and the preview once YouTube refuses a title\'s trailer, and remembers it', async () => {
    const c = catalog();
    c.list = vi.fn(() => Promise.resolve([{ ...card, trailers: ['yt9'] }]));
    c.detail = vi.fn(() => Promise.resolve({ ...card, trailers: ['yt9'], genres: [], cast: [], episodes: [] }));
    const stored = new Map<string, string>();
    const trailers = createTrailerAvailability({ getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => void stored.set(k, v) });
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} trailers={trailers} />);
    await start();
    press(OK); // the title page; its backdrop trailer starts after a rest
    await vi.advanceTimersByTimeAsync(BACKDROP_TRAILER_REST_MS + 300);
    const buttons = () => [...(visible()?.querySelectorAll('.actions .btn, .btns .btn') ?? [])].map((b) => b.textContent);
    expect(buttons()).toContain('Trailer');
    const frame = visible()?.querySelector('iframe') as HTMLIFrameElement;
    window.dispatchEvent(new MessageEvent('message', { data: { source: 'bingeit-trailer', state: 'error', code: 150 }, source: frame.contentWindow }));
    await tick();
    expect(buttons()).not.toContain('Trailer');
    expect(visible()?.querySelector('iframe')).toBeNull();
    expect(stored.get(STORE_KEY)).toBe('["yt9"]');
    press(BACK); // Home: no preview for it either
    await vi.advanceTimersByTimeAsync(600);
    expect(document.querySelector('.tile.expanded iframe')).toBeNull();
  });

  it('follows My List and likes changing, for the personal rows', async () => {
    const c = catalog();
    const library = lib();
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={library} />);
    await start();
    library.toggleLike({ ...card, id: 'tt5', genres: ['Horror'] });
    await tick();
    expect(c.list).toHaveBeenCalledWith('movie', 'top', { genre: 'Horror' });
    expect(progressOf({ playKey: 'tt1', positionMs: 0, durationMs: 10_000 }).label).toBe('1 min left');
  });

  it('goes from a title to its trailer and back, to a person, and to another title', async () => {
    const c = catalog();
    c.detail = vi.fn(() => Promise.resolve({ ...card, trailers: ['yt1'], genres: ['Sci-Fi'], cast: ['Zendaya'], episodes: [] }));
    c.person = vi.fn(() => Promise.resolve([{ id: 'tt7', kind: 'movie' as const, name: 'Challengers' }]));
    c.list = vi.fn(() => Promise.resolve([card, { id: 'tt8', kind: 'movie' as const, name: 'Arrival' }]));
    const e = engine();
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK); // Inception's page
    await tick();
    press(RIGHT); press(RIGHT);
    press(OK); // My List
    expect(screen.getByRole('status').textContent).toBe('Added Inception to My List');
    press(LEFT);
    press(OK); // Trailer
    await tick();
    expect(visible()?.querySelector('.trailer-page iframe')?.getAttribute('src')).toBe('http://127.0.0.1:8642/trailer.html?v=yt1&mode=full');
    press(DOWN);
    press(OK); // Play the film, from the trailer
    await tick();
    expect(e.play).toHaveBeenCalled();
    press(BACK); // the starting screen
    await tick();
    expect(visible()?.querySelector('.page .info')).toBeTruthy();
    press(LEFT);
    press(DOWN); // Cast & crew
    press(OK);
    await tick();
    expect(visible()?.querySelector('.person-head h1')?.textContent).toBe('Zendaya');
    press(OK); // Challengers
    await tick();
    expect(visible()?.querySelector('.info .title-text')?.textContent).toBe('Inception'); // details come from the catalogue
    press(BACK);
    press(BACK);
    press(DOWN); // More like this
    press(OK);
    await tick();
    expect(c.detail).toHaveBeenLastCalledWith({ id: 'tt8', kind: 'movie', name: 'Arrival' });
  });

  describe('from the player', () => {
    const show = { id: 'tt1', kind: 'series' as const, name: 'Show', logo: 'l/1' };
    const eps = [
      { id: 'tt1:1:1', season: 1, episode: 1, name: 'One' },
      { id: 'tt1:1:2', season: 1, episode: 2, name: 'Two' },
    ];
    const s1 = { infoHash: 'h1', quality: '1080p' as const, height: 1080, seeds: 9, release: 'R1' };
    const s2 = { infoHash: 'h2', quality: '720p' as const, height: 720, seeds: 9, release: 'R2' };
    /** Opens the show and plays its first episode, until the picture moves. */
    async function playing(c: Catalog, e: EngineClient) {
      const p = player();
      (p.open as ReturnType<typeof vi.fn>).mockResolvedValue({ durationMs: 3_000_000 });
      p.currentMs = () => 60_000;
      render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={() => p} fetchText={fetchText} history={memory()} library={lib()} />);
      await start();
      press(OK); // the show's page
      await tick();
      press(OK); // Play S1:E1
      await vi.advanceTimersByTimeAsync(1000);
      const emit = (p.onEvent as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as (e: { type: 'time'; ms: number }) => void;
      emit({ type: 'time', ms: 60_000 });
      await tick();
      return { p, emit };
    }
    function show1(): Catalog {
      const c = catalog();
      c.list = vi.fn(() => Promise.resolve([show]));
      c.detail = vi.fn(() => Promise.resolve({ ...show, genres: [], cast: [], episodes: eps }));
      c.streams = vi.fn(() => Promise.resolve([s1]));
      return c;
    }
    const controls = () => [...document.querySelectorAll('.controls .btn')].map((b) => b.textContent);

    it('plays the next episode, and another from the episodes, each racing its versions', async () => {
      const c = show1();
      const e = engine();
      await playing(c, e);
      expect(controls()).toEqual(['Audio & Subtitles', 'Episodes', 'Next episode', 'Version · 1080p']);
      press(DOWN); press(RIGHT); press(RIGHT);
      press(OK); // Next episode
      await tick();
      expect(c.streams).toHaveBeenLastCalledWith({ kind: 'series', id: 'tt1:1:2' });
      expect(e.play).toHaveBeenLastCalledWith('magnet:?xt=urn:btih:h1&dn=R1', undefined);
      expect(visible()?.querySelector('.starting h2')?.textContent).toBe('S1:E2 · Two');
    });

    it('says when nobody shares the next episode, or it cannot be looked up', async () => {
      const c = show1();
      await playing(c, engine());
      (c.streams as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);
      press(DOWN); press(RIGHT); press(RIGHT);
      press(OK);
      await tick();
      expect(screen.getAllByRole('status').some((e) => e.textContent === 'Nobody is sharing S1:E2 right now')).toBe(true);
      (c.streams as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('offline'));
      press(OK);
      await tick();
      expect(screen.getAllByRole('status').some((e) => e.textContent?.startsWith('Could not look up that episode'))).toBe(true);
    });

    it('switches to another version where it was, or back to the best one', async () => {
      const c = show1();
      (c.streams as ReturnType<typeof vi.fn>).mockResolvedValue([s1, s2]);
      const e = engine();
      const { p } = await playing(c, e);
      press(DOWN); press(RIGHT); press(RIGHT); press(RIGHT);
      press(OK); // Version
      await tick();
      expect([...document.querySelectorAll('.opt')].map((o) => o.textContent?.slice(0, 14))).toEqual(['✓Best automati', '1080p9 sharing', '720p9 sharing']);
      press(DOWN); press(DOWN);
      press(OK); // 720p
      await vi.advanceTimersByTimeAsync(1000);
      expect(e.play).toHaveBeenLastCalledWith('magnet:?xt=urn:btih:h2&dn=R2', undefined);
      expect(p.seek).toHaveBeenLastCalledWith(60_000); // where it was
    });

    it('restarts on the best version, or says when there is none or it cannot look', async () => {
      const c = show1();
      const e = engine();
      await playing(c, e);
      const version = async () => {
        press(DOWN); press(RIGHT); press(RIGHT); press(RIGHT);
        press(OK);
        await tick();
        press(OK); // Best automatically
        await tick();
      };
      (c.streams as ReturnType<typeof vi.fn>).mockResolvedValueOnce([s1]).mockResolvedValueOnce([]);
      await version();
      expect(screen.getAllByRole('status').some((e) => e.textContent === 'Nobody is sharing another version right now')).toBe(true);
      (c.streams as ReturnType<typeof vi.fn>).mockResolvedValueOnce([s1]).mockRejectedValueOnce(new Error('offline'));
      press(UP);
      await version();
      expect(screen.getAllByRole('status').some((e) => e.textContent?.startsWith('Could not look up versions'))).toBe(true);
      press(UP);
      await version();
      expect(e.play).toHaveBeenLastCalledWith('magnet:?xt=urn:btih:h1&dn=R1', undefined);
    });

    it('keeps playing without episodes when they cannot be looked up, and lists a film\'s versions without free copies when those cannot', async () => {
      const c = show1();
      const e = engine();
      const p = player();
      render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={() => p} fetchText={fetchText} history={memory()} library={lib()} />);
      await start();
      press(OK);
      await tick();
      (c.detail as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('offline')); // the player's lookup
      press(OK);
      await vi.advanceTimersByTimeAsync(1000);
      (p.onEvent as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0]({ type: 'time', ms: 1 });
      await tick();
      expect(controls()).toEqual(['Audio & Subtitles', 'Version · 1080p']);
      cleanup();
      const film = catalog();
      film.free = vi.fn(() => Promise.reject(new Error('offline')));
      const p2 = player();
      render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={film} createPlayer={() => p2} fetchText={fetchText} history={memory()} library={lib()} />);
      await start();
      press(OK);
      await tick();
      press(OK); // Play
      await vi.advanceTimersByTimeAsync(1000);
      (p2.onEvent as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0]({ type: 'time', ms: 1 });
      await tick();
      press(DOWN); press(RIGHT);
      press(OK);
      await tick();
      expect(screen.getByRole('dialog', { name: 'Versions' })).toBeTruthy();
      expect(document.querySelectorAll('.opt').length).toBeGreaterThan(1);
    });

    it('switches a film to its free copy, and offers the versions from there too', async () => {
      const c = catalog();
      c.free = vi.fn(() => Promise.resolve([{ url: 'https://archive/f.mp4', height: 720, sizeBytes: 1, source: 'Internet Archive', license: 'CC' }]));
      const e = engine();
      const p = player();
      (p.open as ReturnType<typeof vi.fn>).mockResolvedValue({ durationMs: 3_000_000 });
      render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={() => p} fetchText={fetchText} history={memory()} library={lib()} />);
      await start();
      press(OK);
      await tick();
      for (let i = 0; i < 5; i++) press(RIGHT);
      press(OK); // Versions, on the title page
      await tick();
      press(DOWN); press(DOWN);
      press(OK); // the torrent
      await vi.advanceTimersByTimeAsync(1000);
      (p.onEvent as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0]({ type: 'time', ms: 1 });
      await tick();
      const roll = () => (p.onEvent as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0]({ type: 'time', ms: 1 });
      press(DOWN); press(RIGHT);
      press(OK); // Version, in the player
      await tick();
      press(DOWN); press(DOWN);
      press(OK); // the same torrent again: it restarts on it
      await vi.advanceTimersByTimeAsync(1000);
      expect(e.play).toHaveBeenCalledTimes(2);
      roll();
      await tick();
      press(DOWN); press(RIGHT);
      press(OK);
      await tick();
      press(DOWN);
      press(OK); // the free copy
      await tick();
      expect(p.open).toHaveBeenLastCalledWith('https://archive/f.mp4');
      // From the free copy, the torrents are a Version away, as in the mock.
      expect(controls()).toEqual(['Audio & Subtitles', 'Version · 720p']);
    });
  });

  it('plays a free copy straight from its site, without the engine', async () => {
    const e = engine();
    const p = player();
    const c = catalog();
    c.free = vi.fn(() => Promise.resolve([{ url: 'https://archive.org/download/x/x.mp4', height: 1080, sizeBytes: 1, source: 'Internet Archive', license: 'Public domain' }]));
    render(() => <App connect={() => Promise.resolve(health)} engine={e} catalog={c} createPlayer={() => p} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK);
    await tick();
    expect(e.play).not.toHaveBeenCalled();
    expect(p.open).toHaveBeenCalledWith('https://archive.org/download/x/x.mp4');
    await vi.advanceTimersByTimeAsync(2000);
    expect(e.status).not.toHaveBeenCalled(); // a free copy has no download to report
  });

  it('opens search from home, and only the screen on top hears the remote', async () => {
    const c = catalog();
    render(() => <App connect={() => Promise.resolve(health)} engine={engine()} catalog={c} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(UP); // to the tabs
    press(LEFT); // Search
    press(DOWN); // into the keyboard
    expect(visible()?.querySelector('[data-tab="search"]:not(.hidden) .search')).toBeTruthy();
    press(OK); // types "a" in search; home must not open a title
    expect(c.detail).not.toHaveBeenCalled();
    (c.search as ReturnType<typeof vi.fn>).mockImplementation(() => Promise.resolve([card]));
    press(OK);
    await vi.advanceTimersByTimeAsync(400);
    for (let i = 0; i < 6; i++) press(39); // right, off the keyboard into the results
    press(OK); // the result
    await tick();
    expect(visible()?.querySelector('.page .info')).toBeTruthy();
    press(BACK); // the title page
    press(BACK); // Search gives focus to the tabs
    press(BACK); // Home
    expect(document.querySelector('.tab.active')?.getAttribute('aria-label')).toBe('Home');
  });

  it('cancels while finding peers, and reports a title the engine refuses', async () => {
    const slow = engine({ status: vi.fn(() => Promise.resolve({ phase: 'finding' as const, id: 'abc', stats })) });
    render(() => <App connect={() => Promise.resolve(health)} engine={slow} catalog={catalog()} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK);
    await tick();
    press(BACK);
    await tick();
    expect(slow.stop).toHaveBeenCalled();
    expect(visible()?.querySelector('.page .info')).toBeTruthy();
    cleanup();
    const refusing = engine({ play: vi.fn(() => Promise.reject(new Error('not a magnet link'))) });
    render(() => <App connect={() => Promise.resolve(health)} engine={refusing} catalog={catalog()} createPlayer={player} fetchText={fetchText} history={memory()} library={lib()} />);
    await start();
    press(OK);
    await tick();
    press(OK);
    await tick();
    expect(screen.getByRole('alert').textContent).toBe('not a magnet link');
    press(40); // only OK or Back leave the problem screen
    expect(screen.getByRole('alert').textContent).toBe('not a magnet link');
    press(OK);
    expect(visible()?.querySelector('.page .info')).toBeTruthy();
  });
});

describe('defaultBandwidthBps', () => {
  it('assumes 40 Mbit/s unless the build says otherwise', () => {
    expect(DEFAULT_BANDWIDTH_BPS).toBe(40e6);
    expect(defaultBandwidthBps(undefined)).toBe(40e6);
    expect(defaultBandwidthBps('')).toBe(40e6);
    expect(defaultBandwidthBps('fast')).toBe(40e6);
    expect(defaultBandwidthBps('0')).toBe(40e6);
  });

  it("takes a slower TV's own figure, in Mbit/s", () => {
    expect(defaultBandwidthBps('12')).toBe(12e6);
  });
});
