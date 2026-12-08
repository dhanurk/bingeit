import { describe, expect, it } from 'vitest';
import { chooseStream, raceCandidates, runtimeSeconds, versionLabel } from './choose';
import type { StreamOption } from './streams';

const GB = 1024 ** 3;
const sizeless = (o: StreamOption): StreamOption => {
  const { sizeBytes: _, ...rest } = o;
  return rest;
};
const s = (release: string, height: number, sizeGb: number, seeds = 50, extra: Partial<StreamOption> = {}): StreamOption => ({
  infoHash: release,
  quality: height === 2160 ? '2160p' : height === 1080 ? '1080p' : '720p',
  height,
  seeds,
  sizeBytes: sizeGb * GB,
  release,
  ...extra,
});

describe('chooseStream', () => {
  const two = 2 * 3600;

  it('takes the highest quality the connection can keep up with', () => {
    const streams = [s('remux', 2160, 60), s('4k', 2160, 15), s('1080', 1080, 4)];
    expect(chooseStream(streams, { runtimeSeconds: two, bandwidthBps: 40e6 })?.release).toBe('4k');
    expect(chooseStream(streams, { runtimeSeconds: two, bandwidthBps: 10e6 })?.release).toBe('1080');
  });

  it('prefers versions the TV can decode, unless there is nothing else', () => {
    const dts = s('dts', 1080, 4, 500, { audio: 'dts' });
    expect(chooseStream([dts, s('ok', 720, 1)], { runtimeSeconds: two, bandwidthBps: 40e6 })?.release).toBe('ok');
    expect(chooseStream([dts], { runtimeSeconds: two, bandwidthBps: 40e6 })?.release).toBe('dts');
    const regional = s('ru', 2160, 4, 89, { regional: true });
    expect(chooseStream([regional, s('en', 1080, 1.2, 28)], { runtimeSeconds: two, bandwidthBps: 40e6 })?.release).toBe('en');
    expect(chooseStream([regional, dts], { runtimeSeconds: two, bandwidthBps: 40e6 })?.release).toBe('ru');
    const dub = s('dub', 1080, 4, 500, { english: false });
    expect(chooseStream([dub, s('en', 720, 1)], { runtimeSeconds: two, bandwidthBps: 40e6 })?.release).toBe('en');
  });

  it('treats an unknown size as fitting, and returns nothing for an empty list', () => {
    expect(chooseStream([sizeless(s('x', 1080, 1))], { runtimeSeconds: two, bandwidthBps: 1e6 })?.release).toBe('x');
    expect(chooseStream([], { runtimeSeconds: two, bandwidthBps: 1e6 })).toBeUndefined();
    expect(chooseStream([s('dead', 1080, 2, 0)], { runtimeSeconds: two, bandwidthBps: 1e6 })?.release).toBe('dead');
  });
});

describe('runtimeSeconds', () => {
  it('reads "148 min" and assumes a feature length otherwise', () => {
    expect(runtimeSeconds('148 min')).toBe(8880);
    expect(runtimeSeconds(undefined)).toBe(7200);
    expect(runtimeSeconds('soon')).toBe(7200);
  });
});

describe('versionLabel', () => {
  it('describes a version in a few words', () => {
    expect(versionLabel(s('x', 2160, 8.9, 330, { hdr: 'hdr10', codec: 'hevc' }))).toBe('2160p · HDR10 · 8.9 GB · 330 seeds');
    expect(versionLabel({ ...s('x', 720, 0.7, 1), quality: '720p', sizeBytes: 700 * 1024 ** 2 })).toBe('720p · 700 MB · 1 seed');
    expect(versionLabel(sizeless({ ...s('x', 0, 0, 0), quality: 'unknown', audio: 'dts' }))).toBe('Unknown quality · DTS (no sound on this TV) · 0 seeds');
    expect(versionLabel(s('x', 1080, 2, 2, { hdr: 'dv', audio: 'truehd' }))).toBe('1080p · Dolby Vision · TrueHD (no sound on this TV) · 2.0 GB · 2 seeds');
    expect(versionLabel(s('x', 1080, 2, 2, { hdr: 'hdr10+' }))).toBe('1080p · HDR10+ · 2.0 GB · 2 seeds');
    expect(versionLabel(s('x', 1080, 2, 2, { english: false, languages: ['PT', 'ES'] }))).toBe('1080p · No English audio (PT, ES) · 2.0 GB · 2 seeds');
    expect(versionLabel(s('x', 1080, 2, 2, { english: false }))).toBe('1080p · No English audio · 2.0 GB · 2 seeds');
  });
});

describe('raceCandidates', () => {
  const two = { runtimeSeconds: 2 * 3600, bandwidthBps: 40e6 };

  it('races the best few the connection carries, highest quality first, plus a lower-quality fallback', () => {
    const list = [
      s('remux', 2160, 60), // too big for 40 Mbps
      s('4k-a', 2160, 15, 30),
      s('4k-b', 2160, 12, 90),
      s('4k-c', 2160, 10, 5),
      s('4k-d', 2160, 9, 3),
      s('1080', 1080, 4),
      s('ru', 2160, 8, 900, { regional: true }),
    ];
    const race = raceCandidates(list, two);
    expect(race.map((c) => c.stream.release)).toEqual(['4k-b', '4k-a', '4k-c', '4k-d', '1080']);
    expect(race[0]!.bitrateBps).toBe(Math.round((12 * GB) / 7200));
    expect(race[0]!.label).toBe('2160p · 12.0 GB · 90 seeds');
  });

  it('races a set number in all on a slow TV: the best, then a lower-quality fallback, else the next best', () => {
    const list = [s('4k-a', 2160, 15, 30), s('4k-b', 2160, 12, 90), s('4k-c', 2160, 10, 5), s('1080', 1080, 4)];
    expect(raceCandidates(list, { ...two, size: 2 }).map((c) => c.stream.release)).toEqual(['4k-b', '1080']);
    // No lower quality to fall back on: the next best fills the second place.
    expect(raceCandidates(list.slice(0, 3), { ...two, size: 2 }).map((c) => c.stream.release)).toEqual(['4k-b', '4k-a']);
    expect(raceCandidates(list, { ...two, size: 1 }).map((c) => c.stream.release)).toEqual(['4k-b']);
    expect(raceCandidates(list.slice(0, 1), { ...two, size: 2 }).map((c) => c.stream.release)).toEqual(['4k-a']);
  });

  it('works with one version, unknown sizes, or nothing at all', () => {
    expect(raceCandidates([sizeless(s('x', 1080, 1))], two)).toEqual([{ stream: sizeless(s('x', 1080, 1)), bitrateBps: 0, label: '1080p · 50 seeds' }]);
    expect(raceCandidates([], two)).toEqual([]);
  });
});
