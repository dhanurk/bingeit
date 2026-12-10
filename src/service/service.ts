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
  return {
    start() {
      const listening = http.createServer((req, res) => void respond(req, res, options));
      server = listening;
      return new Promise((resolve, reject) => {
        listening.once('error', reject);
        listening.listen(options.port, options.host, () => {
          resolve((listening.address() as { port: number }).port);
        });
      });
    },
    stop() {
      const closing = server;
      server = undefined;
      return new Promise((resolve) => {
        if (closing === undefined) return resolve();
        closing.close(() => resolve());
      });
    },
  };
}
