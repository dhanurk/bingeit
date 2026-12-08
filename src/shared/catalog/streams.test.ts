import { describe, expect, it } from 'vitest';
import { parseTorrentioStream, rankStreams, type StreamOption } from './streams';

const raw = (name: string, title: string, infoHash = 'a'.repeat(40), fileIdx?: number) => ({ name, title, infoHash, ...(fileIdx === undefined ? {} : { fileIdx }) });

describe('parseTorrentioStream', () => {
  it('reads quality, seeds, size, codec, HDR and audio from the listing', () => {
    const s = parseTorrentioStream(
      raw('Torrentio\n4k HDR', 'Inception 2010 PROPER Bluray 2160p AV1 HDR10 EN/ITA OPUS 5.1-UH\n👤 330 💾 8.91 GB ⚙️ 1337x\n🇬🇧 / 🇮🇹', 'b'.repeat(40), 0),
    );
    expect(s).toEqual({
      infoHash: 'b'.repeat(40),
      fileIndex: 0,
      quality: '2160p',
      height: 2160,
      seeds: 330,
      sizeBytes: Math.round(8.91 * 1024 ** 3),
      codec: 'av1',
      hdr: 'hdr10',
      audio: 'opus',
      release: 'Inception 2010 PROPER Bluray 2160p AV1 HDR10 EN/ITA OPUS 5.1-UH',
      source: '1337x',
      languages: ['GB', 'IT'],
      english: true,
    });
  });

  it("keeps the torrent's own public trackers, not local ones or DHT entries", () => {
    const s = parseTorrentioStream({
      ...raw('Torrentio\n1080p', 'X 1080p\n👤 5 💾 1 GB'),
      sources: ['tracker:http://retracker.local/announce', 'tracker:udp://opentor.org:2710', 'dht:' + 'a'.repeat(40), 'tracker:udp://tracker.opentrackr.org:1337/announce', 'tracker:ftp://odd'],
    });
    expect(s?.trackers).toEqual(['udp://opentor.org:2710', 'udp://tracker.opentrackr.org:1337/announce']);
    expect(parseTorrentioStream({ ...raw('Torrentio\n1080p', 'X 1080p'), sources: ['dht:x'] })).not.toHaveProperty('trackers');
  });

  it('understands episode listings, MB sizes, x265, Dolby Vision and DTS', () => {
    const s = parseTorrentioStream(
      raw('Torrentio\n1080p', 'The.Office.US.S02.1080p.BluRay.x265\nThe.Office.US.S02E03.1080p.BluRay.x265-RARBG.mp4\n👤 490 💾 343.71 MB ⚙️ ThePirateBay', 'c'.repeat(40), 47),
    );
    expect(s).toMatchObject({ quality: '1080p', height: 1080, seeds: 490, sizeBytes: Math.round(343.71 * 1024 ** 2), codec: 'hevc', fileIndex: 47 });
    expect(parseTorrentioStream(raw('Torrentio\n4k DV', 'X UHD 2160p DV HEVC DTS-HD MA 5.1\n👤 52 💾 25.23 GB'))).toMatchObject({ hdr: 'dv', audio: 'dts' });
    const sdr = parseTorrentioStream(raw('Torrentio\n720p', 'X 720p x264 AAC\n👤 5 💾 1 GB'));
    expect(sdr).toMatchObject({ quality: '720p', codec: 'h264', audio: 'aac' });
    expect(sdr).not.toHaveProperty('hdr');
    expect(parseTorrentioStream(raw('Torrentio\n4k', 'X 2160p TrueHD Atmos\n👤 1 💾 50 GB'))).toMatchObject({ audio: 'truehd' });
    expect(parseTorrentioStream(raw('Torrentio\n1080p', 'X 1080p DDP5.1 HDR10+\n👤 1 💾 5 GB'))).toMatchObject({ audio: 'eac3', hdr: 'hdr10+' });
    expect(parseTorrentioStream(raw('Torrentio\n1080p', 'X 1080p AC3\n👤 1 💾 5 GB'))).toMatchObject({ audio: 'ac3' });
  });

  it('copes with listings missing seeds, size or quality, and skips entries without a torrent', () => {
    expect(parseTorrentioStream(raw('Torrentio\nSCR', 'X CAM'))).toEqual({ infoHash: 'a'.repeat(40), quality: 'unknown', height: 0, seeds: 0, release: 'X CAM' });
    expect(parseTorrentioStream(raw('Torrentio\n480p', 'X 480p\n👤 3 💾 700 KB'))).toMatchObject({ height: 480, sizeBytes: 700 * 1024 });
    expect(parseTorrentioStream({ name: 'x', title: 'y' })).toBeUndefined();
    expect(parseTorrentioStream({ infoHash: 'ABC' })).toEqual({ infoHash: 'abc', quality: 'unknown', height: 0, seeds: 0, release: '' });
  });
});

describe('languages', () => {
  it('reads the audio languages from the flags, and tells whether English is among them', () => {
    const multi = parseTorrentioStream(raw('Torrentio\n4k', 'X 2160p\n👤 9 💾 1 GB\nMulti Audio / 🇬🇧 / 🇵🇱'));
    expect(multi).toMatchObject({ languages: ['GB', 'PL'], english: true });
    expect(parseTorrentioStream(raw('Torrentio\n4k', 'X 2160p\n👤 9 💾 1 GB\n🇺🇸'))).toMatchObject({ english: true });
    expect(parseTorrentioStream(raw('Torrentio\n4k', 'X 2160p\n👤 9 💾 1 GB\n🇵🇹 / 🇪🇸'))).toMatchObject({ languages: ['PT', 'ES'], english: false });
    expect(parseTorrentioStream(raw('Torrentio\n1080p', 'X 1080p\nDubbed'))).toMatchObject({ english: false });
    const plain = parseTorrentioStream(raw('Torrentio\n1080p', 'X 1080p\n👤 710 💾 1.91 GB'));
    expect(plain).not.toHaveProperty('languages');
    expect(plain).not.toHaveProperty('english'); // unknown: most likely the original language
  });
});

describe('regional releases', () => {
  it('marks releases titled in another script or voiced over', () => {
    const ru = parseTorrentioStream(raw('Torrentio\n4k', 'Ломка / Dopesick / Сезон: 1 [2160p] 2x MVO + Original (Eng)\nЛомка.S01E01.mkv\n👤 89 💾 3.58 GB ⚙️ Rutracker\n🇬🇧 / 🇷🇺'));
    expect(ru).toMatchObject({ regional: true, english: true });
    expect(parseTorrentioStream(raw('Torrentio\n1080p', 'Film 2020 1080p DVO\n👤 5 💾 2 GB'))).toMatchObject({ regional: true });
    expect(parseTorrentioStream(raw('Torrentio\n1080p', 'Amélie 2001 1080p BluRay — Director’s Cut\n👤 5 💾 2 GB'))).not.toHaveProperty('regional');
  });
});

describe('rankStreams', () => {
  const s = (o: Partial<StreamOption>): StreamOption => ({
    infoHash: o.release ?? 'x', quality: '1080p', height: 1080, seeds: 50, release: 'x', ...o,
  });

  it('puts what the TV can play first: DTS, TrueHD and Dolby-Vision-only last', () => {
    const ranked = rankStreams([s({ release: 'dts', audio: 'dts', seeds: 900 }), s({ release: 'ok', seeds: 40 }), s({ release: 'dv', hdr: 'dv' }), s({ release: 'thd', audio: 'truehd' })]);
    expect(ranked.map((r) => r.release)).toEqual(['ok', 'dts', 'dv', 'thd']);
  });

  it('then prefers higher quality, then more seeds, and drops dead torrents to the end', () => {
    const ranked = rankStreams([s({ release: '720', quality: '720p', height: 720, seeds: 999 }), s({ release: '1080-few', seeds: 10 }), s({ release: '1080-many', seeds: 300 }), s({ release: 'dead-4k', quality: '2160p', height: 2160, seeds: 0 })]);
    expect(ranked.map((r) => r.release)).toEqual(['1080-many', '1080-few', '720', 'dead-4k']);
  });

  it('puts releases without English audio with the ones the TV cannot play', () => {
    const ranked = rankStreams([s({ release: 'pt', english: false, seeds: 900 }), s({ release: 'unknown', seeds: 10 }), s({ release: 'en', english: true, seeds: 5 })]);
    expect(ranked.map((r) => r.release)).toEqual(['unknown', 'en', 'pt']);
  });

  it('puts regional releases after clean ones, before unplayable ones', () => {
    const ranked = rankStreams([s({ release: 'ru', regional: true, seeds: 900 }), s({ release: 'dts', audio: 'dts' }), s({ release: 'clean', seeds: 3 })]);
    expect(ranked.map((r) => r.release)).toEqual(['clean', 'ru', 'dts']);
  });

  it('keeps the best few per quality', () => {
    const many = Array.from({ length: 9 }, (_, i) => s({ release: `r${i}`, seeds: 100 - i }));
    expect(rankStreams(many, { perQuality: 3 }).map((r) => r.release)).toEqual(['r0', 'r1', 'r2']);
  });
});
