import http from 'http';
import type { Engine } from './engine';
import { handleEngineRoute } from './http/api';
import { serveImage } from './http/images';
import { trailerPage } from './http/trailer-page';
import { route, type RouteContext } from './routes';

export interface ServiceOptions extends RouteContext {
  port: number;
  host: string;
  engine?: Engine;
  /** Development builds: key presses from a laptop. */
  devRemote?: boolean;
  /** Served at /api/blackbox: what the previous run recorded before it ended. */
  diagnostics?: () => unknown;
  /**
   * While the port is still held, try again this many times (default 120), this far apart (default 500 ms).
   * Reopening the app can start a new engine while the TV is still stopping the old one in its shared service
   * process; giving up at once left the screens with no engine (seen on a 2021 TU7000, Tizen 6.0).
   */
  listenRetries?: number;
  listenRetryMs?: number;
}

export interface Service {
  /** Resolves with the port actually bound (useful when `port` is 0). */
  start(): Promise<number>;
  stop(): Promise<void>;
}

async function respond(req: http.IncomingMessage, res: http.ServerResponse, context: ServiceOptions): Promise<void> {
  // The screens are a file:// page, a different origin from this server.
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  // A server-side request always has a method and URL; Node types them as optional.
  const { pathname, searchParams } = new URL(String(req.url), 'http://loopback');
  if (pathname === '/trailer.html') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    // The desktop app shows a trailer late (once YouTube's controls are gone): its sound waits as long.
    res.end(trailerPage(Number(process.env.BINGEIT_TRAILER_QUIET_MS) || 0));
    return;
  }
  if (pathname === '/img') {
    serveImage(res, searchParams.get('u') ?? '');
    return;
  }
  if (pathname === '/api/blackbox' && context.diagnostics) {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(context.diagnostics()));
    return;
  }
  if (context.engine && (await handleEngineRoute(req, res, pathname, context.engine, { devRemote: context.devRemote === true }))) return;
  const reply = route(String(req.method), pathname, context);
  res.statusCode = reply.status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(reply.body));
}

/** The background service: an HTTP server the screens talk to. */
export function createService(options: ServiceOptions): Service {
  let server: http.Server | undefined;
  /** The next try for a port still held, while waiting for it: stop() cancels it, and the start fails. */
  let retry: { timer: ReturnType<typeof setTimeout>; reject: (error: Error) => void } | undefined;
  return {
    start() {
      const attempt = (left: number): Promise<number> =>
        new Promise((resolve, reject) => {
          const listening = http.createServer((req, res) => void respond(req, res, options));
          server = listening;
          listening.once('error', (error: NodeJS.ErrnoException) => {
            if (error.code !== 'EADDRINUSE' || left <= 0) return reject(error);
            const timer = setTimeout(() => {
              retry = undefined;
              attempt(left - 1).then(resolve, reject);
            }, options.listenRetryMs ?? 500);
            retry = { timer, reject };
          });
          listening.listen(options.port, options.host, () => {
            resolve((listening.address() as { port: number }).port);
          });
        });
      return attempt(options.listenRetries ?? 120);
    },
    stop() {
      if (retry) {
        clearTimeout(retry.timer);
        retry.reject(new Error('stopped while waiting for the port'));
        retry = undefined;
      }
      const closing = server;
      server = undefined;
      return new Promise((resolve) => {
        if (closing === undefined) return resolve();
        closing.close(() => resolve());
      });
    },
  };
}
