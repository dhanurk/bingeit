import { languageName } from '../../shared/languages';
import type { AudioTrack } from '../../shared/play';
import { CANVAS } from '../design/tokens';
import { createRemuxPlayer, type Probe } from './remux-player';

// One interface over the TV's two ways to play video: Samsung's AVPlay
// (hardware decoding, MKV, 4K/HDR) and a plain <video> element as fallback.

export type PlayerEvent =
  | { type: 'time'; ms: number }
  | { type: 'buffering'; on: boolean }
  | { type: 'ended' }
  | { type: 'error'; message: string };

export type { AudioTrack } from '../../shared/play';

export interface VideoPlayer {
  open(url: string): Promise<{ durationMs: number }>;
  /** The file's audio tracks, once open; empty where the player cannot list them. */
  audioTracks(): AudioTrack[];
  selectAudio(index: number): void;
  play(): void;
  pause(): void;
  seek(ms: number): Promise<void>;
  currentMs(): number;
  onEvent(listener: (event: PlayerEvent) => void): void;
  close(): void;
}

/** The slice of webapis.avplay used here (Samsung TV web API). */
export interface AvPlayApi {
  open(url: string): void;
  setDisplayRect(x: number, y: number, width: number, height: number): void;
  setStreamingProperty(name: string, value: string): void;
  setListener(listener: {
    onbufferingstart?(): void;
    onbufferingcomplete?(): void;
    oncurrentplaytime?(ms: number): void;
    onstreamcompleted?(): void;
    onerror?(type: string): void;
  }): void;
  prepareAsync(ok: () => void, fail: (error: Error) => void): void;
  play(): void;
  pause(): void;
  seekTo(ms: number, ok: () => void, fail: (error: Error) => void): void;
  getDuration(): number;
  getCurrentTime(): number;
  /** Every track in the file; extra_info is JSON with e.g. {"language":"eng"}. */
  getTotalTrackInfo?(): Array<{ index: number; type: string; extra_info: string }>;
  setSelectTrack?(type: 'AUDIO' | 'TEXT', index: number): void;
  stop(): void;
  close(): void;
}

interface TrackInfo {
  language?: string;
  fourCC?: string;
  channels?: number | string;
}

const info = (extraInfo: string): TrackInfo => {
  try {
    return JSON.parse(extraInfo) as TrackInfo;
  } catch {
    return {};
  }
};

const isEnglish = (extraInfo: string) => /^(eng?|english)$/i.test(String(info(extraInfo).language));

/** Multi-language releases often start on a dubbed track: switch to English if there is one and it is not first. Returns the track playing. */
function preferEnglishAudio(avplay: AvPlayApi): number | undefined {
  try {
    const audio = (avplay.getTotalTrackInfo?.() ?? []).filter((t) => t.type === 'AUDIO');
    const english = audio.find((t) => isEnglish(t.extra_info));
    if (english && english !== audio[0]) avplay.setSelectTrack?.('AUDIO', english.index);
    return english && english !== audio[0] ? english.index : audio[0]?.index;
  } catch {
    return undefined; // older firmware without track info: keep the default track
  }
}

const CODECS: Array<[RegExp, string]> = [
  [/e-?ac-?3/i, 'Dolby Digital Plus'],
  [/ac-?3/i, 'Dolby Digital'],
  [/dts/i, 'DTS'],
  [/truehd/i, 'TrueHD'],
  [/opus/i, 'Opus'],
  [/mpeg|aac|mp4a/i, 'AAC'],
];
const CHANNELS: Record<string, string> = { '1': 'Mono', '2': 'Stereo', '6': '5.1', '8': '7.1' };

/** "English · Dolby Digital · 5.1": the `n`th audio track's name, from what the file says of it. */
export function trackLabel(n: number, language: string, codecName: string, channelCount: number | string | undefined): string {
  const codec = CODECS.find(([pattern]) => pattern.test(codecName))?.[1];
  const channels = channelCount ? (CHANNELS[String(channelCount)] ?? `${channelCount} ch`) : undefined;
  return [language ? languageName(language) : `Track ${n + 1}`, codec, channels].filter(Boolean).join(' · ');
}

function audioTracksOf(avplay: AvPlayApi, selected: number | undefined): AudioTrack[] {
  try {
    return (avplay.getTotalTrackInfo?.() ?? [])
      .filter((t) => t.type === 'AUDIO')
      .map((t, n) => {
        const i = info(t.extra_info);
        const language = String(i.language ?? '');
        return { index: t.index, label: trackLabel(n, language, String(i.fourCC ?? ''), i.channels), language, selected: t.index === selected };
      });
  } catch {
    return [];
  }
}

export function createAvPlayer(avplay: AvPlayApi): VideoPlayer {
  const listeners: Array<(event: PlayerEvent) => void> = [];
  let selectedAudio: number | undefined;
  const emit = (event: PlayerEvent) => listeners.forEach((l) => l(event));
  return {
    open(url) {
      avplay.open(url);
      avplay.setDisplayRect(0, 0, CANVAS.width, CANVAS.height); // AVPlay works in the 1920x1080 app canvas
      try {
        avplay.setStreamingProperty('SET_MODE_4K', 'TRUE'); // lets UHD files decode at full resolution
      } catch {
        // a set without 4K
      }
      avplay.setListener({
        onbufferingstart: () => emit({ type: 'buffering', on: true }),
        onbufferingcomplete: () => emit({ type: 'buffering', on: false }),
        oncurrentplaytime: (ms) => emit({ type: 'time', ms }),
        onstreamcompleted: () => emit({ type: 'ended' }),
        onerror: (type) => emit({ type: 'error', message: type }),
      });
      return new Promise((resolve, reject) =>
        avplay.prepareAsync(() => {
          selectedAudio = preferEnglishAudio(avplay);
          resolve({ durationMs: avplay.getDuration() });
        }, reject),
      );
    },
    audioTracks: () => audioTracksOf(avplay, selectedAudio),
    selectAudio(index) {
      avplay.setSelectTrack?.('AUDIO', index);
      selectedAudio = index;
    },
    play: () => avplay.play(),
    pause: () => avplay.pause(),
    seek: (ms) => new Promise((resolve, reject) => avplay.seekTo(ms, resolve, reject)),
    currentMs: () => avplay.getCurrentTime(),
    onEvent: (listener) => void listeners.push(listener),
    close() {
      try {
        avplay.stop();
      } catch {
        // never started
      }
      avplay.close();
    },
  };
}

export function createHtmlVideoPlayer(video: HTMLVideoElement): VideoPlayer {
  const listeners: Array<(event: PlayerEvent) => void> = [];
  const emit = (event: PlayerEvent) => listeners.forEach((l) => l(event));
  video.addEventListener('timeupdate', () => emit({ type: 'time', ms: video.currentTime * 1000 }));
  video.addEventListener('waiting', () => emit({ type: 'buffering', on: true }));
  video.addEventListener('playing', () => emit({ type: 'buffering', on: false }));
  video.addEventListener('ended', () => emit({ type: 'ended' }));
  video.addEventListener('error', () => emit({ type: 'error', message: 'the video could not be played' }));
  return {
    open(url) {
      return new Promise((resolve, reject) => {
        const loaded = () => {
          video.removeEventListener('error', failed);
          resolve({ durationMs: video.duration * 1000 });
        };
        const failed = () => {
          video.removeEventListener('loadedmetadata', loaded);
          reject(new Error('the video could not be loaded'));
        };
        video.addEventListener('loadedmetadata', loaded, { once: true });
        video.addEventListener('error', failed, { once: true });
        video.src = url;
        video.load();
      });
    },
    // Chromium 85 does not expose a video's audio tracks to pages.
    audioTracks: () => [],
    selectAudio: () => {},
    play: () => void video.play(),
    pause: () => video.pause(),
    seek: (ms) =>
      new Promise((resolve) => {
        video.addEventListener('seeked', () => resolve(), { once: true });
        video.currentTime = ms / 1000;
      }),
    currentMs: () => video.currentTime * 1000,
    onEvent: (listener) => void listeners.push(listener),
    close() {
      video.pause();
      video.removeAttribute('src');
      video.load();
    },
  };
}

/**
 * The element AVPlay draws its video plane in the place of, behind the page: first in the page, as the DOM
 * build's HTML has it, with its rule in the stylesheet (legacy.css). The WebGL build's page holds none and
 * has it made once its script needs Samsung's player (as Samsung's script is read, and as a film starts): in
 * the page's HTML it was laid out before the worker started, an unstyled 300x150 plugin box with a line of
 * the body's face and a placeholder document of its own.
 */
export function placeAvPlayer(doc: Document): void {
  if (doc.getElementById('av-player')) return;
  const object = doc.createElement('object');
  object.id = 'av-player';
  object.type = 'application/avplayer';
  doc.body.prepend(object);
}

/** Samsung's player on the TV; a <video> element in a desktop browser during development. */
/** `tv`: where Samsung's web APIs are, read when a film starts (the WebGL build's page reads them late). */
/** `remux`: the desktop app's own converter (scripts/desktop/remux.mjs), where the page is told of one. */
export function choosePlayer(tv: { webapis?: { avplay?: AvPlayApi } | undefined; bingeitRemux?: string }, doc: Document): VideoPlayer {
  const webapis = tv.webapis;
  if (webapis?.avplay) {
    placeAvPlayer(doc);
    return createAvPlayer(webapis.avplay);
  }
  const video = doc.createElement('video');
  video.className = 'fallback-video';
  doc.body.prepend(video);
  return tv.bingeitRemux ? createRemuxPlayer(video, tv.bingeitRemux, (url) => fetch(url).then((res) => res.json() as Promise<Probe>)) : createHtmlVideoPlayer(video);
}
