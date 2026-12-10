// The trailer page the engine serves at /trailer.html. The screens load from
// file://, which sends no referrer, and YouTube refuses embeds without one
// (Error 153); this page comes from http://127.0.0.1:8642, which it accepts.
// YouTube's embedded player draws its own controls (pause, previous, next)
// over the video for about 4.1 s after every start, seek or resume, whatever
// the settings (measured, 2026-11-27). Waiting them out before showing a
// preview made it start late, and on the TV the hidden video showed through
// first; the product owner prefers the preview at once, controls and all, with
// sound (2026-11-27). Its source runs in the TV's web engine (Chromium 85) as
// written here, so it keeps to plain ES2019.
// With mode=kept the page holds one player for every preview (docs/loading.md): loading a player blocks
// the screens' thread for about a second on the TV, so it is done once, and each preview only changes
// the video ("load"). Its reports carry the video's id, so one about the last video is not taken for
// the next. The same player plays the full trailer (a "load" with `whole`): to its end, never hidden or
// sent back to its start, so the screens need no second player for it.

/** A preview hides this long before its end, so YouTube's end screen never shows; it loops by itself. */
export const HIDE_BEFORE_END_S = 2.5;
/** A trailer not playing this long after it was asked to may be refused sound: it plays muted instead. */
export const SOUND_FALLBACK_MS = 2000;

/* eslint-disable @typescript-eslint/no-explicit-any -- the browser and YouTube's API, as the page sees them */
/** The page's script: embeds the trailer, reports its state to the screens, takes their commands. */
/** `quietMs`: a video is silent until this long after it plays (0: sound at once). Where the screens show a
 * trailer only once YouTube's controls are gone (the desktop app), its sound comes with its picture. */
export function runTrailerPage(win: any, doc: any, hideBeforeEndS: number, soundFallbackMs: number, quietMs = 0): void {
  const query = new URLSearchParams(win.location.search);
  const id = query.get('v') || '';
  const full = query.get('mode') === 'full';
  const kept = query.get('mode') === 'kept';
  let current = id;
  /** The kept player's video is to play to its end (the full trailer), not to loop as a preview does. */
  let whole = false;
  let player: any;
  const post = (message: Record<string, unknown>) => win.parent.postMessage(Object.assign({ source: 'bingeit-trailer', id: current }, message), '*');
  /** The video is to play: loaded or played, not paused since. A paused one never starts again by itself. */
  let wanted = false;
  /** Muted here, for want of sound: the next video tries with sound again. */
  let mutedHere = false;
  let fallback: unknown;
  let quiet: unknown;
  /** Silent from now (a video is about to start, or has just started playing). */
  const hush = () => {
    if (quietMs > 0) player.mute();
  };
  /** Playing: sound once the screens show it, unless it plays muted for want of sound. */
  const soundLater = () => {
    if (quietMs <= 0) return;
    hush();
    win.clearTimeout(quiet);
    quiet = win.setTimeout(() => !mutedHere && player.unMute(), quietMs);
  };
  // Autoplay with sound can be refused: rather a silent trailer than none. Only while still wanted: a
  // preview the viewer moved away from (paused) used to start again here, hidden and muted, and every
  // preview after it stayed silent (found 2026-11-28).
  const orMuted = () => {
    win.clearTimeout(fallback);
    fallback = win.setTimeout(() => {
      if (wanted && player.getPlayerState() !== 1) {
        player.mute();
        mutedHere = true;
        player.playVideo();
      }
    }, soundFallbackMs);
  };

  win.onYouTubeIframeAPIReady = () => {
    player = new win.YT.Player('player', {
      videoId: id,
      width: '100%',
      height: '100%',
      host: 'https://www.youtube-nocookie.com',
      // Previews loop by themselves (the kept player's are sent back to their start here); all play with sound.
      playerVars: { autoplay: 1, mute: 0, controls: 0, disablekb: 1, playsinline: 1, rel: 0, iv_load_policy: 3, fs: 0, loop: full || kept ? 0 : 1, playlist: id },
      events: {
        onReady: (event: any) => {
          // The kept player waits for its first video.
          if (kept) return post({ state: 'ready' });
          wanted = true;
          hush();
          event.target.playVideo();
          orMuted();
        },
        onStateChange: (event: any) => {
          if (event.data === 1) soundLater();
          post({ state: event.data === 1 ? 'clean' : event.data === 0 ? 'ended' : 'hidden' });
        },
        onError: (event: any) => post({ state: 'error', code: event.data }),
      },
    });
    win.setInterval(() => {
      const duration = player.getDuration() || 0;
      const time = player.getCurrentTime() || 0;
      post({ state: 'time', time, duration, playing: player.getPlayerState() === 1 });
      if (!full && !whole && duration > 0 && time > duration - hideBeforeEndS) {
        post({ state: 'hidden' });
        if (kept) player.seekTo(0, true);
      }
    }, 500);
  };

  win.addEventListener('message', (event: any) => {
    const message = event.data || {};
    if (!player || message.target !== 'bingeit-trailer') return;
    if (message.cmd === 'load') {
      current = message.id;
      whole = message.whole === true;
      wanted = true;
      if (mutedHere) {
        player.unMute();
        mutedHere = false;
      }
      hush();
      player.loadVideoById(current);
      orMuted();
    }
    if (message.cmd === 'play') {
      wanted = true;
      player.playVideo();
    }
    if (message.cmd === 'pause') {
      wanted = false;
      win.clearTimeout(fallback);
      player.pauseVideo();
    }
    if (message.cmd === 'seek') player.seekTo(message.to, true);
  });

  const api = doc.createElement('script');
  api.src = 'https://www.youtube.com/iframe_api';
  doc.head.appendChild(api);
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export const trailerPage = (quietMs = 0): string => `<!doctype html>
<html><head><meta charset="utf-8"><title>Trailer</title>
<style>html,body{margin:0;width:100%;height:100%;background:#000;overflow:hidden}#player{position:absolute;left:0;top:0;width:100%;height:100%}</style>
</head><body><div id="player"></div>
<script>(${runTrailerPage.toString()})(window, document, ${HIDE_BEFORE_END_S}, ${SOUND_FALLBACK_MS}, ${quietMs});</script>
</body></html>`;

export const TRAILER_PAGE = trailerPage();
