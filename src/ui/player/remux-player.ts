// The desktop app's player. A browser's <video> plays few of the files a title comes in (no MKV, no Dolby
// or DTS sound), so the app converts as it plays (scripts/desktop/remux.mjs: the picture as it is, the
// sound as AAC, in fragments a <video> takes). Such a stream has no length and cannot be sought within:
// the file's length comes from a probe, and a seek asks for the stream again from the new place.
import type { PlayerEvent, VideoPlayer } from './video-player';
import { trackLabel } from './video-player';

/** What the converter says of a file. */
export interface Probe {
  durationMs: number;
  /** The audio tracks in the file's order. */
  audio: Array<{ language: string; codec: string; channels: number }>;
}

const isEnglish = (language: string) => /^(eng?|english)$/i.test(language);

export function createRemuxPlayer(video: HTMLVideoElement, remux: string, probe: (url: string) => Promise<Probe>): VideoPlayer {
  const listeners: Array<(event: PlayerEvent) => void> = [];
  const emit = (event: PlayerEvent) => listeners.forEach((listener) => listener(event));
  let source = '';
  let found: Probe = { durationMs: 0, audio: [] };
  let audio = 0;
  /** Where in the file the stream now playing began (ms). */
  let from = 0;
  let loading = false;

  const currentMs = () => from + video.currentTime * 1000;
  /** Asks for the stream from `ms`, with the chosen sound; resolves once it can play. */
  const load = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      from = ms;
      loading = true;
      const ready = () => {
        loading = false;
        video.removeEventListener('error', failed);
        resolve();
      };
      const failed = () => {
        loading = false;
        video.removeEventListener('loadedmetadata', ready);
        reject(new Error('This file cannot be played here.'));
      };
      video.addEventListener('loadedmetadata', ready, { once: true });
      video.addEventListener('error', failed, { once: true });
      video.src = `${remux}/stream?src=${encodeURIComponent(source)}&t=${(ms / 1000).toFixed(3)}&audio=${audio}`;
      video.load();
    });

  video.addEventListener('timeupdate', () => emit({ type: 'time', ms: currentMs() }));
  video.addEventListener('waiting', () => emit({ type: 'buffering', on: true }));
  video.addEventListener('playing', () => emit({ type: 'buffering', on: false }));
  video.addEventListener('ended', () => emit({ type: 'ended' }));
  // While a stream is asked for, its failure is `load`'s to tell; after that, the screen's.
  video.addEventListener('error', () => !loading && emit({ type: 'error', message: 'the video could not be played' }));

  return {
    async open(url) {
      source = url;
      found = await probe(`${remux}/probe?src=${encodeURIComponent(url)}`);
      // Multi-language releases often start on a dubbed track: English if there is one.
      audio = Math.max(0, found.audio.findIndex((track) => isEnglish(track.language)));
      await load(0);
      return { durationMs: found.durationMs };
    },
    audioTracks: () => found.audio.map((track, n) => ({ index: n, label: trackLabel(n, track.language, track.codec, track.channels), language: track.language, selected: n === audio })),
    selectAudio(index) {
      if (index === audio) return;
      audio = index;
      const playing = !video.paused;
      void load(currentMs()).then(() => playing && void video.play(), (error: Error) => emit({ type: 'error', message: error.message }));
    },
    play: () => void video.play(),
    pause: () => video.pause(),
    async seek(ms) {
      const playing = !video.paused;
      await load(Math.max(0, Math.min(ms, found.durationMs)));
      if (playing) void video.play();
    },
    currentMs,
    onEvent: (listener) => void listeners.push(listener),
    close() {
      video.pause();
      video.removeAttribute('src');
      video.load();
    },
  };
}
