import { describe, expect, it, vi } from 'vitest';
import { HIDE_BEFORE_END_S, SOUND_FALLBACK_MS, TRAILER_PAGE, runTrailerPage, trailerPage } from './trailer-page';

function fakeBrowser(search: string, quietMs?: number) {
  const posted: Array<Record<string, unknown>> = [];
  const listeners: Array<(e: { data: unknown }) => void> = [];
  const appended: Array<{ src: string }> = [];
  let config: { playerVars: Record<string, unknown>; events: Record<string, (e: unknown) => void> } | undefined;
  const player = { playVideo: vi.fn(), pauseVideo: vi.fn(), seekTo: vi.fn(), mute: vi.fn(), unMute: vi.fn(), loadVideoById: vi.fn(), getDuration: vi.fn(() => 120), getCurrentTime: vi.fn(() => 10), getPlayerState: vi.fn(() => 1) };
  const win: Record<string, unknown> = {
    location: { search },
    parent: { postMessage: (m: Record<string, unknown>, origin: string) => origin === '*' && posted.push(m) },
    addEventListener: (_type: string, f: (e: { data: unknown }) => void) => listeners.push(f),
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
    setInterval: (f: () => void, ms: number) => setInterval(f, ms),
    YT: {
      Player: function Player(this: unknown, el: string, c: typeof config) {
        expect(el).toBe('player');
        config = c;
        return player;
      },
    },
  };
  const doc = { createElement: () => ({ src: '' }), head: { appendChild: (s: { src: string }) => appended.push(s) } };
  if (quietMs === undefined) runTrailerPage(win, doc, HIDE_BEFORE_END_S, SOUND_FALLBACK_MS);
  else runTrailerPage(win, doc, HIDE_BEFORE_END_S, SOUND_FALLBACK_MS, quietMs);
  return {
    posted, player, appended, win,
    ready: () => (win.onYouTubeIframeAPIReady as () => void)(),
    config: () => config as NonNullable<typeof config>,
    send: (data: unknown) => listeners.forEach((f) => f({ data })),
  };
}

describe('trailer page, where a trailer is shown late (the desktop app)', () => {
  it('keeps a video silent until that long after it plays, each time it plays', () => {
    vi.useFakeTimers();
    const b = fakeBrowser('?v=yt1', 4400);
    b.ready();
    b.config().events.onReady?.({ target: b.player });
    expect(b.player.mute).toHaveBeenCalledTimes(1); // before it starts
    b.config().events.onStateChange?.({ data: 3 });
    b.config().events.onStateChange?.({ data: 1 });
    vi.advanceTimersByTime(4399);
    expect(b.player.unMute).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(b.player.unMute).toHaveBeenCalledTimes(1);
    // Played again (a loop, a resume): silent again, the earlier wait dropped.
    b.config().events.onStateChange?.({ data: 1 });
    vi.advanceTimersByTime(1000);
    b.config().events.onStateChange?.({ data: 1 });
    vi.advanceTimersByTime(4399);
    expect(b.player.unMute).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(b.player.unMute).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('is silent as the kept player loads a video, and stays so where sound was refused', () => {
    vi.useFakeTimers();
    const b = fakeBrowser('?mode=kept', 4400);
    b.ready();
    b.player.getPlayerState.mockReturnValue(-1); // refused: not playing
    b.send({ target: 'bingeit-trailer', cmd: 'load', id: 'yt2' });
    expect(b.player.mute).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(SOUND_FALLBACK_MS); // muted for want of sound
    b.config().events.onStateChange?.({ data: 1 });
    vi.advanceTimersByTime(4400);
    expect(b.player.unMute).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('trailer page', () => {
  it('loads YouTube\'s API and embeds a preview with sound, looping', () => {
    const b = fakeBrowser('?v=yt1');
    expect(b.appended[0]?.src).toBe('https://www.youtube.com/iframe_api');
    b.ready();
    expect(b.config().playerVars).toMatchObject({ autoplay: 1, mute: 0, controls: 0, loop: 1, playlist: 'yt1' });
  });

  it('shows a preview the moment it plays (YouTube\'s controls may show at first), and hides it on any other state', () => {
    vi.useFakeTimers();
    const b = fakeBrowser('?v=yt1');
    b.ready();
    b.config().events.onStateChange?.({ data: 1 });
    expect(b.posted.filter((m) => m.state === 'clean')).toHaveLength(1);
    b.config().events.onStateChange?.({ data: 3 }); // buffering
    b.config().events.onStateChange?.({ data: 0 }); // ended
    b.config().events.onError?.({ data: 150 });
    expect(b.posted.slice(-3).map((m) => m.state)).toEqual(['hidden', 'ended', 'error']);
    expect(b.posted.every((m) => m.source === 'bingeit-trailer')).toBe(true);
    vi.useRealTimers();
  });

  it('reports the time twice a second, and hides a preview just before its end', () => {
    vi.useFakeTimers();
    const b = fakeBrowser('?v=yt1');
    b.ready();
    vi.advanceTimersByTime(500);
    expect(b.posted.at(-1)).toEqual({ source: 'bingeit-trailer', id: 'yt1', state: 'time', time: 10, duration: 120, playing: true });
    b.player.getCurrentTime.mockReturnValue(118);
    b.player.getPlayerState.mockReturnValue(2);
    vi.advanceTimersByTime(500);
    expect(b.posted.slice(-2).map((m) => m.state)).toEqual(['time', 'hidden']);
    b.player.getDuration.mockReturnValue(0); // not known yet
    b.player.getCurrentTime.mockReturnValue(0);
    vi.advanceTimersByTime(500);
    expect(b.posted.at(-1)).toMatchObject({ state: 'time', duration: 0 });
    vi.useRealTimers();
  });

  it('plays a full trailer with sound, clean at once, and takes play, pause and seek', () => {
    vi.useFakeTimers();
    const b = fakeBrowser('?v=yt2&mode=full');
    b.send({ target: 'bingeit-trailer', cmd: 'play' }); // before the player exists: ignored
    b.ready();
    expect(b.config().playerVars).toMatchObject({ mute: 0, loop: 0 });
    b.config().events.onReady?.({ target: b.player });
    expect(b.player.playVideo).toHaveBeenCalledTimes(1);
    b.config().events.onStateChange?.({ data: 1 });
    vi.advanceTimersByTime(0);
    expect(b.posted.at(-1)?.state).toBe('clean');
    b.player.getCurrentTime.mockReturnValue(119);
    vi.advanceTimersByTime(500);
    expect(b.posted.at(-1)?.state).toBe('time'); // a full trailer is not hidden near its end
    b.send({ target: 'bingeit-trailer', cmd: 'pause' });
    b.send({ target: 'bingeit-trailer', cmd: 'play' });
    b.send({ target: 'bingeit-trailer', cmd: 'seek', to: 42 });
    b.send({ target: 'someone-else', cmd: 'pause' });
    b.send(null);
    expect(b.player.pauseVideo).toHaveBeenCalledTimes(1);
    expect(b.player.playVideo).toHaveBeenCalledTimes(2);
    expect(b.player.seekTo).toHaveBeenCalledWith(42, true);
    vi.useRealTimers();
  });

  it('plays a preview when ready, and mutes it if sound keeps it from starting', () => {
    vi.useFakeTimers();
    const b = fakeBrowser('');
    b.ready();
    b.player.getPlayerState.mockReturnValue(-1); // refused to start with sound
    b.config().events.onReady?.({ target: b.player });
    expect(b.player.playVideo).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(SOUND_FALLBACK_MS);
    expect(b.player.mute).toHaveBeenCalled();
    expect(b.player.playVideo).toHaveBeenCalledTimes(2);
    expect(b.config().playerVars).toMatchObject({ playlist: '' });
    const started = fakeBrowser('?v=yt1');
    started.ready();
    started.config().events.onReady?.({ target: started.player }); // it plays: sound stays on
    vi.advanceTimersByTime(SOUND_FALLBACK_MS);
    expect(started.player.mute).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('keeps one player for every preview: it waits for a video, plays the one it is sent, and loops it', () => {
    vi.useFakeTimers();
    const b = fakeBrowser('?mode=kept');
    b.ready();
    expect(b.config().playerVars).toMatchObject({ loop: 0 });
    b.config().events.onReady?.({ target: b.player });
    expect(b.player.playVideo).not.toHaveBeenCalled();
    expect(b.posted).toEqual([{ source: 'bingeit-trailer', id: '', state: 'ready' }]);
    b.send({ target: 'bingeit-trailer', cmd: 'load', id: 'yt7' });
    expect(b.player.loadVideoById).toHaveBeenCalledWith('yt7');
    b.config().events.onStateChange?.({ data: 1 });
    expect(b.posted[b.posted.length - 1]).toEqual({ source: 'bingeit-trailer', id: 'yt7', state: 'clean' }); // its reports say which video
    b.player.getPlayerState.mockReturnValue(-1); // the next one is refused sound: muted rather than none
    b.send({ target: 'bingeit-trailer', cmd: 'load', id: 'yt8' });
    vi.advanceTimersByTime(SOUND_FALLBACK_MS);
    expect(b.player.mute).toHaveBeenCalled();
    // The next video tries with sound again.
    b.player.getPlayerState.mockReturnValue(1);
    b.send({ target: 'bingeit-trailer', cmd: 'load', id: 'yt8' });
    expect(b.player.unMute).toHaveBeenCalledTimes(1);
    b.send({ target: 'bingeit-trailer', cmd: 'load', id: 'yt8' });
    expect(b.player.unMute).toHaveBeenCalledTimes(1); // only once muted here
    // Moved away from while it started (paused): it does not start again by itself, muted, hidden.
    b.player.mute.mockClear();
    b.player.playVideo.mockClear();
    b.player.getPlayerState.mockReturnValue(2);
    b.send({ target: 'bingeit-trailer', cmd: 'load', id: 'yt9' });
    b.send({ target: 'bingeit-trailer', cmd: 'pause' });
    vi.advanceTimersByTime(SOUND_FALLBACK_MS);
    expect(b.player.mute).not.toHaveBeenCalled();
    expect(b.player.playVideo).not.toHaveBeenCalled();
    b.send({ target: 'bingeit-trailer', cmd: 'play' }); // asked again: it plays
    expect(b.player.playVideo).toHaveBeenCalledTimes(1);
    b.send({ target: 'bingeit-trailer', cmd: 'load', id: 'yt8' });
    // Near its end it is hidden and sent back to the start: YouTube's end screen never shows.
    b.player.getCurrentTime.mockReturnValue(118.5);
    vi.advanceTimersByTime(500);
    expect(b.posted[b.posted.length - 1]).toEqual({ source: 'bingeit-trailer', id: 'yt8', state: 'hidden' });
    expect(b.player.seekTo).toHaveBeenCalledWith(0, true);
    // The full trailer in the same player: it plays to its end, neither hidden nor sent back.
    b.player.seekTo.mockClear();
    b.send({ target: 'bingeit-trailer', cmd: 'load', id: 'yt8', whole: true });
    vi.advanceTimersByTime(500);
    expect(b.posted[b.posted.length - 1]).toEqual({ source: 'bingeit-trailer', id: 'yt8', state: 'time', time: 118.5, duration: 120, playing: false });
    expect(b.player.seekTo).not.toHaveBeenCalled();
    b.config().events.onStateChange?.({ data: 0 });
    expect(b.posted[b.posted.length - 1]).toEqual({ source: 'bingeit-trailer', id: 'yt8', state: 'ended' });
    b.send({ target: 'bingeit-trailer', cmd: 'load', id: 'yt9' }); // a preview again: it loops
    vi.advanceTimersByTime(500);
    expect(b.player.seekTo).toHaveBeenCalledWith(0, true);
    vi.useRealTimers();
  });

  it('is a complete page carrying its own script', () => {
    expect(TRAILER_PAGE).toContain('<div id="player"></div>');
    expect(TRAILER_PAGE).toContain('iframe_api');
    expect(TRAILER_PAGE).toContain(`})(window, document, ${HIDE_BEFORE_END_S}, ${SOUND_FALLBACK_MS}, 0);`);
    expect(trailerPage(4400)).toContain(`${SOUND_FALLBACK_MS}, 4400);`);
  });
});
