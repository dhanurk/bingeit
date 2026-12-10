// Entry point of the Tizen background service (bundled for the TV's Node 12).
// The platform calls these lifecycle functions; see tizen/config.xml.
import path from 'path';
import { openBlackbox } from './blackbox';
import { sampleState } from './diagnostics';
import { SERVICE_PORT } from '../shared/protocol';
import { CONFIG } from './config';
import { createEngine } from './engine';
import { createHashPool } from './hashing/hash-pool';
import { createService } from './service';
import { connectTo } from './torrent/connect';
import { createDiscovery } from './torrent/discovery';

let stopAll: (() => Promise<void>) | undefined;


export async function onStart(): Promise<number> {
  // Not process.uptime(): on the TV one wrt-service process hosts every app's service.
  const startedAt = Date.now();
  const dataDir = process.env.BINGEIT_DATA ?? CONFIG.dataDir;
  const hashPool = createHashPool({ workers: CONFIG.hashWorkers });
  const engine = createEngine({
    cacheRoot: path.join(dataDir, 'cache'),
    titleCacheBytes: CONFIG.titleCacheBytes,
    cacheBudgetBytes: CONFIG.cacheBudgetBytes,
    maxAgeMs: CONFIG.maxAgeMs,
    hashPool,
    port: CONFIG.peerPort,
    trackers: CONFIG.trackers,
    connect: connectTo,
    discover: createDiscovery,
    memory: CONFIG.memory,
  });
  const blackbox = openBlackbox(path.join(dataDir, 'blackbox.json'), sampleState.bind(null, engine, hashPool), Date.now, CONFIG.blackboxMs);
  const onUncaught = (error: Error) => blackbox.event(`uncaught: ${String(error.stack).slice(0, 600)}`);
  const onRejection = (reason: unknown) => blackbox.event(`unhandled rejection: ${String(reason).slice(0, 600)}`);
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejection);
  const service = createService({
    port: SERVICE_PORT,
    // Loopback only, so the engine is not reachable from the network. A
    // development build sets BINGEIT_LISTEN=0.0.0.0 to test from the laptop.
    host: process.env.BINGEIT_LISTEN ?? '127.0.0.1',
    version: process.env.BINGEIT_VERSION ?? '0.0.0-dev',
    runtime: `node ${process.version}`,
    uptimeSeconds: () => (Date.now() - startedAt) / 1000,
    engine,
    // Development builds listen on the LAN and take key presses from a laptop.
    devRemote: process.env.BINGEIT_LISTEN === '0.0.0.0',
    diagnostics: () => ({ previous: blackbox.previous() }),
  });
  stopAll = async () => {
    stopAll = undefined;
    blackbox.event('stopping');
    blackbox.stop();
    process.off('uncaughtException', onUncaught);
    process.off('unhandledRejection', onRejection);
    await service.stop();
    await engine.stop();
    await hashPool.close();
  };
  const port = await service.start();
  try {
    await engine.start(); // clean the cache: old titles, leftovers of a killed run
  } catch {
    // An unreadable cache must not stop playback; sessions report their own errors.
  }
  return port;
}

export function onRequest(): void {
  // Launch requests while running need no action: the server is already up.
}

export async function onStop(): Promise<void> {
  await stopAll?.();
}

export const onExit = onStop;
