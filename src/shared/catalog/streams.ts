// Torrent options for a film or episode, as listed by Torrentio, and how to
// rank them for this TV.

export type Quality = '2160p' | '1080p' | '720p' | '480p' | 'unknown';

export interface StreamOption {
  infoHash: string;
  /** Which file in the torrent is this film or episode (season packs hold many). */
  fileIndex?: number;
  quality: Quality;
  height: number;
  seeds: number;
  sizeBytes?: number;
  codec?: 'av1' | 'hevc' | 'h264';
  hdr?: 'hdr10+' | 'hdr10' | 'dv';
  audio?: 'eac3' | 'ac3' | 'aac' | 'opus' | 'dts' | 'truehd';
  release: string;
  source?: string;
  /** Countries of the audio tracks, from Torrentio's flags (GB, PL…). */
  languages?: string[];
  /** Whether English audio is listed; absent when nothing says (usually the original audio). */
  english?: boolean;
  /**
   * Made for another market: titled in another script or voiced over (MVO,
   * DVO…). Usually seeded on regional trackers few peers reach.
   */
  regional?: boolean;
  /** The torrent's own trackers, from Torrentio: added to the magnet link, so peers are found sooner. */
  trackers?: string[];
}

export interface TorrentioStream {
  name?: string;
  title?: string;
  infoHash?: string;
  fileIdx?: number;
  /** Where to find peers: "tracker:udp://…" and "dht:<hash>" entries (not on every stream). */
  sources?: string[];
}

const HEIGHTS: Record<Exclude<Quality, 'unknown'>, number> = { '2160p': 2160, '1080p': 1080, '720p': 720, '480p': 480 };
const UNITS: Record<string, number> = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };

function quality(text: string): Quality {
  if (/\b(2160p|4k|uhd)\b/i.test(text)) return '2160p';
  if (/\b1080p\b/i.test(text)) return '1080p';
  if (/\b720p\b/i.test(text)) return '720p';
  if (/\b480p\b/i.test(text)) return '480p';
  return 'unknown';
}

function codec(text: string): StreamOption['codec'] {
  if (/\bav1\b/i.test(text)) return 'av1';
  if (/\b(x265|hevc|h\.?265)\b/i.test(text)) return 'hevc';
  if (/\b(x264|h\.?264|avc)\b/i.test(text)) return 'h264';
  return undefined;
}

function hdr(text: string): StreamOption['hdr'] {
  if (/hdr10\+|hdr10plus/i.test(text)) return 'hdr10+';
  if (/\bhdr(10)?\b/i.test(text)) return 'hdr10';
  if (/\b(dv|dovi|dolby.?vision)\b/i.test(text)) return 'dv';
  return undefined;
}

// Tracks the TV decodes come first: a release with DTS and AC3 still plays.
const AUDIO: Array<[NonNullable<StreamOption['audio']>, RegExp]> = [
  ['eac3', /\b(ddp|e-?ac-?3|dd\+)/i],
  ['ac3', /\b(ac-?3|dd5|dd)\b/i],
  ['aac', /\baac/i],
  ['opus', /\bopus\b/i],
  ['dts', /\bdts/i],
  ['truehd', /\btrue-?hd\b/i],
];

function audio(text: string): StreamOption['audio'] {
  return AUDIO.find(([, pattern]) => pattern.test(text))?.[0];
}

/** Flag emoji are pairs of regional indicator letters: 🇬🇧 is G then B. */
function languages(text: string): string[] {
  const out: string[] = [];
  for (const flag of text.match(/\uD83C[\uDDE6-\uDDFF]\uD83C[\uDDE6-\uDDFF]/g) ?? []) {
    out.push(String.fromCharCode((flag.codePointAt(0) as number) - 0x1f1e6 + 65, (flag.codePointAt(2) as number) - 0x1f1e6 + 65));
  }
  return out;
}

const ENGLISH = ['GB', 'US'];

export function parseTorrentioStream(stream: TorrentioStream): StreamOption | undefined {
  if (!stream.infoHash) return undefined;
  const lines = (stream.title ?? '').split('\n');
  const everything = `${stream.name ?? ''}\n${stream.title ?? ''}`;
  const q = quality(everything);
  const size = /💾\s*([\d.]+)\s*(KB|MB|GB|TB)/.exec(everything);
  const option: StreamOption = {
    infoHash: stream.infoHash.toLowerCase(),
    quality: q,
    height: q === 'unknown' ? 0 : HEIGHTS[q],
    seeds: Number(/👤\s*(\d+)/.exec(everything)?.[1] ?? 0),
    release: lines[0] as string,
  };
  if (stream.fileIdx !== undefined) option.fileIndex = stream.fileIdx;
  if (size) option.sizeBytes = Math.round(Number(size[1]) * (UNITS[size[2] as string] as number));
  const c = codec(everything);
  if (c) option.codec = c;
  const h = hdr(everything);
  if (h) option.hdr = h;
  const a = audio(everything);
  if (a) option.audio = a;
  const source = /⚙️\s*(\S+)/.exec(everything)?.[1];
  if (source) option.source = source;
  const langs = languages(everything);
  if (langs.length > 0) {
    option.languages = langs;
    option.english = langs.some((l) => ENGLISH.includes(l));
  } else if (/\b(dubbed|dub|lektor|дубляж)\b/i.test(everything)) {
    option.english = false;
  }
  const trackers = (stream.sources ?? [])
    .filter((s) => s.startsWith('tracker:'))
    .map((s) => s.slice('tracker:'.length))
    // A tracker on the uploader's own network (retracker.local) answers nobody else.
    .filter((url) => /^(udp|https?|wss?):\/\//.test(url) && !/\.local([:/]|$)/.test(url))
    .slice(0, 10);
  if (trackers.length > 0) option.trackers = trackers;
  if (/[^\u0000-\u024f\s\p{P}\p{S}\p{N}]/u.test(option.release) || /\b\d?x?\s?(mvo|dvo|avo)\b/i.test(option.release)) option.regional = true;
  return option;
}

/**
 * How much worse a version is for this TV and viewer: 2 when it will not
 * play right (2022 Samsung sets decode neither DTS nor TrueHD, show
 * Dolby-Vision-only video wrongly) or has no English audio; 1 for a regional
 * release (few reachable peers); 0 otherwise.
 */
export function penalty(s: StreamOption): number {
  if (s.audio === 'dts' || s.audio === 'truehd' || s.hdr === 'dv' || s.english === false) return 2;
  return s.regional ? 1 : 0;
}

/** Playable first, then higher quality, then more seeds; dead torrents last; at most `perQuality` per quality. */
export function rankStreams(streams: readonly StreamOption[], { perQuality = 4 } = {}): StreamOption[] {
  const sorted = [...streams].sort(
    (a, b) => Number(a.seeds === 0) - Number(b.seeds === 0) || penalty(a) - penalty(b) || b.height - a.height || b.seeds - a.seeds,
  );
  const count = new Map<Quality, number>();
  return sorted.filter((s) => {
    const n = (count.get(s.quality) ?? 0) + 1;
    count.set(s.quality, n);
    return n <= perQuality;
  });
}
