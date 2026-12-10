// The engine's HTTP API, for the screens (JSON) and the TV's player (/stream).
import type http from 'http';
import { pipeline } from 'stream';
import type { Engine } from '../engine';
import { DEV_OPEN, DEV_SEARCH, DEV_SEARCH_MAX } from '../../shared/dev-search';
import { createCompanion, parseReport } from './companion';
import { parseRange } from './range';
import { SEARCH_PAGE } from './search-page';

const MAX_BODY = 65536;
/** What the screens reported, newest last: lets a developer see the TV's player from a laptop. */
const LOG_LIMIT = 200;
const uiLog: Array<{ at: number; message: string }> = [];
/**
 * Development builds only: key presses sent from a laptop, each with when it came (ms since 1970); a search typed
 * there is one more, DEV_SEARCH, with its words.
 */
const remoteKeys: Array<{ code: number; at: number; text?: string }> = [];
/** The screens' request for keys, held until a key comes so it reaches them at once (not on a poll). */
let waiter: { res: http.ServerResponse; timer: ReturnType<typeof setTimeout> } | undefined;
/** How long a request for keys is held when none are waiting; the screens ask again straight away. */
const HOLD_MS = 20000;
/** Development builds: the titles the Search tab last found, for the search page. */
const companion = createCompanion(HOLD_MS);

// Every extension pickVideoFile can choose (metadata.ts).
const TYPES: Record<string, string> = {
  mkv: 'video/x-matroska',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mov: 'video/quicktime',
  ts: 'video/mp2t',
  m2ts: 'video/mp2t',
};

function send(res: http.ServerResponse, status: number, body?: unknown): void {
  res.statusCode = status;
  if (body === undefined) {
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

function readBody(req: http.IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    });
    req.on('end', () => resolve(size > MAX_BODY ? undefined : Buffer.concat(chunks).toString('utf8')));
  });
}

async function play(req: http.IncomingMessage, res: http.ServerResponse, engine: Engine): Promise<void> {
  const text = await readBody(req);
  if (text === undefined) return send(res, 413, { error: 'request too large' });
  let body: { magnet?: unknown; fileIndex?: unknown };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return send(res, 400, { error: 'body must be JSON' });
  }
  const { magnet, fileIndex } = body;
  if (typeof magnet !== 'string') return send(res, 400, { error: 'magnet is required' });
  try {
    send(res, 200, await engine.play(typeof fileIndex === 'number' ? { magnet, fileIndex } : { magnet }));
  } catch (error) {
    send(res, 400, { error: (error as Error).message });
  }
}

function stream(req: http.IncomingMessage, res: http.ServerResponse, engine: Engine, id: string): void {
  const opened = engine.open(id);
  if (opened === undefined) return send(res, 404, { error: 'not playing' });
  const { session, file } = opened;
  const range = parseRange(req.headers.range, file.length);
  res.setHeader('Accept-Ranges', 'bytes');
  if (range === undefined) {
    res.setHeader('Content-Range', `bytes */${file.length}`);
    return send(res, 416);
  }
  const extension = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
  res.setHeader('Content-Type', TYPES[extension] as string);
  res.setHeader('Content-Length', String(range.end - range.start + 1));
  if (range.partial) {
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.length}`);
  }
  if (req.method === 'HEAD') return void res.end();
  // A player that hangs up (seek, stop) destroys the response, which ends the read.
  pipeline(session.createReadStream(file, { start: range.start, end: range.end }), res, () => {});
}

interface RaceBody {
  candidates?: Array<{ magnet?: unknown; fileIndex?: unknown; bitrateBps?: unknown; height?: unknown; label?: unknown; preferred?: unknown }>;
}

async function race(req: http.IncomingMessage, res: http.ServerResponse, engine: Engine): Promise<void> {
  let body: RaceBody;
  try {
    body = JSON.parse(String(await readBody(req))) as RaceBody;
  } catch {
    return send(res, 400, { error: 'body must be JSON' });
  }
  const list = Array.isArray(body.candidates) ? body.candidates : [];
  if (list.length === 0 || list.some((c) => typeof c.magnet !== 'string')) return send(res, 400, { error: 'candidates need a magnet each' });
  try {
    await engine.race(
      list.map((c) => ({
        source: typeof c.fileIndex === 'number' ? { magnet: c.magnet as string, fileIndex: c.fileIndex } : { magnet: c.magnet as string },
        bitrateBps: Number(c.bitrateBps) || 0,
        height: Number(c.height) || 0,
        label: String(c.label ?? ''),
        preferred: c.preferred === true,
      })),
    );
    send(res, 204);
  } catch (error) {
    send(res, 400, { error: (error as Error).message });
  }
}

async function seekHint(req: http.IncomingMessage, res: http.ServerResponse, engine: Engine): Promise<void> {
  let fraction = NaN;
  let resume = false;
  try {
    const body = JSON.parse(String(await readBody(req))) as { fraction?: unknown; resume?: unknown };
    fraction = Number(body.fraction);
    resume = body.resume === true;
  } catch {
    // not JSON (or too large): answered below
  }
  if (!Number.isFinite(fraction)) return send(res, 400, { error: 'fraction is required' });
  engine.seekHint(fraction, resume);
  send(res, 204);
}

async function log(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const text = await readBody(req);
  if (text === undefined) return send(res, 413, { error: 'request too large' });
  uiLog.push({ at: Date.now(), message: text.slice(0, 500) });
  if (uiLog.length > LOG_LIMIT) uiLog.shift();
  send(res, 204);
}

async function pressKeys(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const text = await readBody(req);
  const at = Date.now();
  // "search:<words>" (scripts/remote.sh, the search page) or a form's search=<words> (an Apple Shortcut, for
  // Siri): words for the Search tab, not keys.
  // "open:<id>": open a title the Search tab found (a poster tapped on the search page).
  if (text?.startsWith('open:')) {
    const id = text.slice('open:'.length).trim().slice(0, DEV_SEARCH_MAX);
    if (id) remoteKeys.push({ code: DEV_OPEN, at, text: id });
    if (waiter && remoteKeys.length > 0) answerWaiter();
    return send(res, 200, { queued: id ? 1 : 0 });
  }
  const asked = text?.startsWith('search:') ? text.slice('search:'.length) : text?.startsWith('search=') ? new URLSearchParams(text).get('search') : undefined;
  if (typeof asked === 'string') {
    const words = asked.trim().slice(0, DEV_SEARCH_MAX);
    if (words) remoteKeys.push({ code: DEV_SEARCH, at, text: words });
    if (waiter && remoteKeys.length > 0) answerWaiter();
    return send(res, 200, { queued: words ? 1 : 0 });
  }
  const codes = text === undefined ? [] : text.split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  remoteKeys.push(...codes.map((code) => ({ code, at })));
  if (waiter && remoteKeys.length > 0) answerWaiter();
  send(res, 200, { queued: codes.length });
}

function answerWaiter(): void {
  const { res, timer } = waiter as NonNullable<typeof waiter>;
  waiter = undefined;
  clearTimeout(timer);
  send(res, 200, remoteKeys.splice(0));
}

/** Keys waiting, at once; otherwise the request is held until one comes, or `?hold=` ms (HOLD_MS) pass. */
function takeKeys(req: http.IncomingMessage, res: http.ServerResponse): void {
  if (remoteKeys.length > 0) return send(res, 200, remoteKeys.splice(0));
  if (waiter) answerWaiter(); // a newer request replaces the one held (a reloaded page)
  const hold = Number(new URL(String(req.url), 'http://x').searchParams.get('hold') ?? HOLD_MS);
  waiter = { res, timer: setTimeout(answerWaiter, Math.min(hold, HOLD_MS)) };
}

export interface RouteOptions {
  /** Development builds: accept key presses from a laptop (see scripts/remote.sh). */
  devRemote?: boolean;
}

/** Handles the request if it is an engine route; false if it is not. */
export async function handleEngineRoute(req: http.IncomingMessage, res: http.ServerResponse, path: string, engine: Engine, options: RouteOptions = {}): Promise<boolean> {
  const method = String(req.method);
  if (options.devRemote && path === '/api/remote') {
    if (method === 'POST') await pressKeys(req, res);
    else takeKeys(req, res);
    return true;
  }
  // The titles the Search tab last found, reported by the screens and asked for by the search page (companion.ts).
  if (options.devRemote && path === '/api/companion') {
    if (method === 'POST') {
      const body = await readBody(req);
      const report = body === undefined ? undefined : parseReport(body);
      if (report === undefined) send(res, 400, { error: 'expected {query, titles}' });
      else send(res, 200, { n: companion.report(report.query, report.titles).n });
    } else {
      const params = new URL(String(req.url), 'http://x').searchParams;
      companion.next(Number(params.get('after')) || 0, Number(params.get('hold') ?? HOLD_MS), (results) => send(res, 200, results));
    }
    return true;
  }
  // A page to search from a phone or laptop on the network (search-page.ts).
  if (options.devRemote && method === 'GET' && path === '/search') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(SEARCH_PAGE);
    return true;
  }
  if (method === 'GET' && path === '/api/status') send(res, 200, engine.status());
  else if (method === 'POST' && path === '/api/play') await play(req, res, engine);
  else if (method === 'POST' && path === '/api/stop') send(res, 204, await engine.stop());
  else if (method === 'POST' && path === '/api/seek') await seekHint(req, res, engine);
  else if (method === 'POST' && path === '/api/race') await race(req, res, engine);
  else if (method === 'POST' && path === '/api/log') await log(req, res);
  else if (method === 'GET' && path === '/api/log') send(res, 200, uiLog);
  else if ((method === 'GET' || method === 'HEAD') && path.startsWith('/stream/')) stream(req, res, engine, path.slice(8));
  else return false;
  return true;
}
