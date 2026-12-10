import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StreamOption } from '../../shared/catalog/streams';
import { magnetOf, raceSize } from './requests';

const stream = (extra: Partial<StreamOption> = {}): StreamOption => ({ infoHash: 'a'.repeat(40), quality: '1080p', height: 1080, seeds: 5, release: 'Film 2026 1080p', ...extra });

afterEach(() => vi.unstubAllEnvs());

describe('magnetOf', () => {
  it('names the torrent and its release', () => {
    expect(magnetOf(stream())).toBe(`magnet:?xt=urn:btih:${'a'.repeat(40)}&dn=Film%202026%201080p`);
  });

  it("carries the torrent's own trackers, so peers are found sooner", () => {
    expect(magnetOf(stream({ trackers: ['udp://opentor.org:2710', 'udp://tracker.opentrackr.org:1337/announce'] }))).toBe(
      `magnet:?xt=urn:btih:${'a'.repeat(40)}&dn=Film%202026%201080p&tr=udp%3A%2F%2Fopentor.org%3A2710&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce`,
    );
  });
});

describe('raceSize', () => {
  it('is unset unless the build gives a whole number above 0', () => {
    expect(raceSize(undefined)).toBeUndefined();
    expect(raceSize('')).toBeUndefined();
    expect(raceSize('two')).toBeUndefined();
    expect(raceSize('0')).toBeUndefined();
    expect(raceSize('1.5')).toBeUndefined();
    expect(raceSize('2')).toBe(2);
  });

  it("reads the build's setting by default", () => {
    expect(raceSize()).toBeUndefined();
    vi.stubEnv('BINGEIT_RACE_SIZE', '2');
    expect(raceSize()).toBe(2);
  });
});
