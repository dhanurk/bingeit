// The desktop app's converter (src/ui/player/remux-player.ts plays what it makes). A browser's <video> plays
// few of the files a title comes in, so ffmpeg repackages each as it plays: the picture copied as it is
// (H.264, HEVC, AV1, VP9; anything else is encoded as H.264), the sound as stereo AAC, in MP4 fragments.
//   GET /remux/probe?src=<url>                      -> { durationMs, audio: [{ language, codec, channels }] }
//   GET /remux/stream?src=<url>&t=<seconds>&audio=<n>  -> video/mp4, from that place, with that sound
import { spawn } from 'node:child_process';

/**
 * What the converter will open: the engine on this computer (a torrent's stream) and the Internet Archive's
 * free copies (src/shared/catalog/free.ts). Nothing else: not a file of this computer, not another site.
 */
export const convertible = (src) => /^http:\/\/127\.0\.0\.1:\d+\//.test(src) || /^https:\/\/archive\.org\/download\//.test(src);

const COPIED = /^(h264|hevc|av1|vp9)\b/;
const CHANNELS = { mono: 1, stereo: 2, '5.1': 6, '7.1': 8 };

/** What ffmpeg prints of a file (`ffmpeg -i`), as the page's player wants it. */
export function readProbe(text) {
  const [, h = 0, m = 0, s = 0] = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text) ?? [];
  const audio = [];
  let video = '';
  for (const [, language = '', kind, rest] of text.matchAll(/Stream #\d+:\d+(?:\[[^\]]*\])?(?:\((\w+)\))?: (Audio|Video): ([^\n]*)/g)) {
    if (kind === 'Video') video ||= rest.trim();
    else {
      const layout = /Hz, ([^,\s(]+)/.exec(rest)?.[1] ?? '';
      audio.push({ language: language === 'und' ? '' : language, codec: rest.split(/[ ,]/)[0], channels: CHANNELS[layout] ?? 2 });
    }
  }
  return { durationMs: Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000), audio, video };
}

/** ffmpeg's arguments for a stream of `src` from `seconds`, with the `audio`th sound. */
export function streamArgs(src, seconds, audio, video) {
  const picture = COPIED.test(video) ? ['-c:v', 'copy', ...(video.startsWith('hevc') ? ['-tag:v', 'hvc1'] : [])] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p'];
  return ['-hide_banner', '-loglevel', 'error', '-ss', String(seconds), '-i', src, '-map', '0:v:0', '-map', `0:a:${audio}?`, ...picture, '-c:a', 'aac', '-ac', '2', '-b:a', '192k', '-sn', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'pipe:1'];
}

/** A handler for the screens' server: true where the request was the converter's. `ffmpeg` is its path. */
export function remuxRoutes(ffmpeg) {
  const probes = new Map();
  const probe = (src) => {
    if (!probes.has(src)) {
      probes.set(
        src,
        new Promise((resolve) => {
          // `ffmpeg -i` with no output prints the file's description and exits with an error: that is its way.
          const child = spawn(ffmpeg, ['-hide_banner', '-i', src]);
          let text = '';
          child.stderr.on('data', (chunk) => (text += chunk));
          child.on('close', () => resolve(readProbe(text)));
          child.on('error', () => resolve(readProbe('')));
        }),
      );
    }
    return probes.get(src);
  };
  return (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (!url.pathname.startsWith('/remux/')) return false;
    const src = url.searchParams.get('src') ?? '';
    if (!convertible(src)) {
      res.writeHead(400).end();
      return true;
    }
    if (url.pathname === '/remux/probe') {
      void probe(src).then(({ durationMs, audio }) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ durationMs, audio }));
      });
      return true;
    }
    void probe(src).then(({ video }) => {
      const child = spawn(ffmpeg, streamArgs(src, Number(url.searchParams.get('t')) || 0, Number(url.searchParams.get('audio')) || 0, video));
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
      child.stdout.pipe(res);
      child.stderr.on('data', (chunk) => console.error(`ffmpeg: ${String(chunk).trim()}`));
      child.on('error', () => res.end());
      // The page moved on (a seek, another sound, the film closed): stop converting.
      res.on('close', () => child.kill('SIGKILL'));
    });
    return true;
  };
}
