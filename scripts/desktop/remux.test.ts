import { describe, expect, it } from 'vitest';
import { convertible, readProbe, streamArgs } from './remux.mjs';

const LISTING = `
  Duration: 01:52:33.12, start: 0.000000, bitrate: 5000 kb/s
  Stream #0:0(eng): Video: hevc (Main 10), yuv420p10le(tv), 3840x1608
  Stream #0:1(rus): Audio: ac3, 48000 Hz, 5.1(side), fltp, 640 kb/s (default)
  Stream #0:2(eng): Audio: eac3, 48000 Hz, stereo, fltp
  Stream #0:3: Audio: aac (LC), 44100 Hz, mono, fltp
  Stream #0:4(und): Audio: mp3, 44100 Hz, 7.1, fltp
`;

describe('what the converter will open', () => {
  it('is the engine on this computer and the Internet Archive\'s downloads, and nothing else', () => {
    expect(convertible('http://127.0.0.1:8644/stream/abc')).toBe(true);
    expect(convertible('https://archive.org/download/Night.Of.The.Living.Dead_1080p/NightOfTheLivingDead_PS3.mp4')).toBe(true);
    for (const refused of ['file:///etc/passwd', 'http://example.com/a.mp4', 'https://archive.org.evil.example/download/x', 'https://archive.org/details/x', 'http://127.0.0.1.evil.example/x', 'http://192.168.0.10:8644/x', '']) {
      expect(convertible(refused), refused).toBe(false);
    }
  });
});

describe('what ffmpeg says of a file', () => {
  it('gives the length, the first picture and every sound with its language, codec and channels', () => {
    expect(readProbe(LISTING)).toEqual({
      durationMs: 6_753_120,
      video: 'hevc (Main 10), yuv420p10le(tv), 3840x1608',
      audio: [
        { language: 'rus', codec: 'ac3', channels: 6 },
        { language: 'eng', codec: 'eac3', channels: 2 },
        { language: '', codec: 'aac', channels: 1 },
        { language: '', codec: 'mp3', channels: 8 },
      ],
    });
  });

  it('gives nothing for what is not a media file', () => {
    expect(readProbe('')).toEqual({ durationMs: 0, video: '', audio: [] });
  });
});

describe('the stream ffmpeg makes', () => {
  const at = (video: string) => streamArgs('http://x/f.mkv', 12.5, 1, video).join(' ');

  it('copies a picture a browser plays, and tags HEVC so it plays', () => {
    expect(at('h264 (High)')).toContain('-c:v copy');
    expect(at('h264 (High)')).not.toContain('hvc1');
    expect(at('hevc (Main 10)')).toContain('-c:v copy -tag:v hvc1');
    for (const codec of ['av1', 'vp9 (Profile 0)']) expect(at(codec)).toContain('-c:v copy');
  });

  it('encodes any other picture as H.264', () => {
    expect(at('mpeg4 (Simple Profile)')).toContain('-c:v libx264');
    expect(at('')).toContain('-c:v libx264');
  });

  it('starts at the asked place with the asked sound, as stereo AAC, in fragments', () => {
    const args = streamArgs('http://x/f.mkv', 12.5, 1, 'h264');
    expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4)).toEqual(['-ss', '12.5', '-i', 'http://x/f.mkv']);
    expect(args).toContain('0:a:1?');
    expect(args.join(' ')).toContain('-c:a aac -ac 2');
    expect(args.join(' ')).toContain('frag_keyframe+empty_moov');
    expect(args.at(-1)).toBe('pipe:1');
  });
});
