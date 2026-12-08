import { selectQuality } from '../../playback/select-quality';
import { penalty, type StreamOption } from './streams';

const FEATURE_LENGTH = 2 * 3600;

/** "148 min" in seconds; a feature length when unknown. */
export function runtimeSeconds(runtime: string | undefined): number {
  const minutes = Number.parseInt(runtime ?? '', 10);
  return minutes > 0 ? minutes * 60 : FEATURE_LENGTH;
}

/** The version to start: what the TV decodes, at the highest quality the connection sustains. */
export function chooseStream(
  streams: readonly StreamOption[],
  { runtimeSeconds: duration, bandwidthBps }: { runtimeSeconds: number; bandwidthBps: number },
): StreamOption | undefined {
  // The least bad group that exists: clean, then regional, then anything.
  const least = Math.min(...streams.map(penalty));
  const pool = streams.filter((s) => penalty(s) === least);
  // An unknown size counts as fitting: it is usually a small file.
  const options = pool.map((s, index) => ({ label: String(index), height: s.height, sizeBytes: s.sizeBytes ?? 0, seeds: s.seeds }));
  const picked = selectQuality(options, { bandwidthBps, durationSeconds: duration });
  // Listed seed counts go stale: with none seeded, the best-ranked may still have peers.
  return picked === undefined ? pool[0] : pool[Number(picked.label)];
}

const HDR: Record<NonNullable<StreamOption['hdr']>, string> = { 'hdr10+': 'HDR10+', hdr10: 'HDR10', dv: 'Dolby Vision' };

function size(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

/** "2160p · HDR10 · 8.9 GB · 330 seeds", warning about audio this TV cannot decode. */
export function versionLabel(s: StreamOption): string {
  const parts = [s.quality === 'unknown' ? 'Unknown quality' : s.quality];
  if (s.hdr) parts.push(HDR[s.hdr]);
  if (s.audio === 'dts') parts.push('DTS (no sound on this TV)');
  if (s.audio === 'truehd') parts.push('TrueHD (no sound on this TV)');
  if (s.english === false) parts.push(s.languages ? `No English audio (${s.languages.join(', ')})` : 'No English audio');
  if (s.sizeBytes) parts.push(size(s.sizeBytes));
  parts.push(`${s.seeds} ${s.seeds === 1 ? 'seed' : 'seeds'}`);
  return parts.join(' · ');
}

export interface RaceCandidate {
  stream: StreamOption;
  /** Bytes per second it needs (size / runtime); 0 when the size is unknown. */
  bitrateBps: number;
  label: string;
}

const RACE_SIZE = 4;

/**
 * Which versions race when Play is pressed: the best few the TV decodes that
 * the connection can carry, highest quality first, plus the best one of a
 * lower quality, as a fallback.
 */
export function raceCandidates(
  streams: readonly StreamOption[],
  { runtimeSeconds: duration, bandwidthBps, size }: { runtimeSeconds: number; bandwidthBps: number; size?: number | undefined },
): RaceCandidate[] {
  const least = Math.min(...streams.map(penalty));
  const bitrate = (s: StreamOption) => (s.sizeBytes ? s.sizeBytes / duration : 0);
  // The connection's own limit, in bytes per second, with the same headroom selectQuality keeps.
  const carries = (s: StreamOption) => bitrate(s) * 8 <= bandwidthBps * 0.8;
  const pool = streams.filter((s) => penalty(s) === least && carries(s)).sort((a, b) => b.height - a.height || b.seeds - a.seeds);
  // A set size (a slow TV: 2) counts the lower-quality fallback in, and fills with the next best without one;
  // unset, the best RACE_SIZE plus that fallback.
  const picked = pool.slice(0, size === undefined ? RACE_SIZE : Math.max(1, size - 1));
  const top = picked[0];
  const lower = pool.find((s) => top !== undefined && s.height < top.height && !picked.includes(s));
  if (lower) picked.push(lower);
  else if (size !== undefined && pool[picked.length]) picked.push(pool[picked.length] as StreamOption);
  return (size === undefined ? picked : picked.slice(0, size)).map((s) => ({ stream: s, bitrateBps: Math.round(bitrate(s)), label: versionLabel(s) }));
}
