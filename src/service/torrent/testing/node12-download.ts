// Run by scripts/check-node12.mjs on the TV's exact runtime (Node 12.16.3):
// a magnet link, metadata from a loopback peer, every piece verified in
// worker threads, cached, and streamed back byte-identical.
import { promises as fs } from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { createHashPool } from '../../hashing/hash-pool';
import { openSession } from '../session';
import { makeTorrent, randomData, Seeder } from './seeder';

(async () => {
  const pool = createHashPool({ workers: 4 });
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bingeit-node12-'));
  const t = await makeTorrent([{ name: 'film.mp4', data: randomData(40 * 32768 + 500, 1) }], 32768);
  const seeder = new Seeder(t.info, t.data);
  const session = openSession({
    source: { magnet: `magnet:?xt=urn:btih:${t.info.infoHash}` },
    cacheRoot: root,
    cacheBytes: 12 * 32768, // smaller than the film: the rolling window must work
    hashPool: pool,
    connect: (address) => net.connect(Number(address.split(':')[1]), '127.0.0.1'),
    port: 6881,
  });
  session.addPeer(await seeder.start());
  const info = await session.ready();
  const chunks: Buffer[] = [];
  for await (const chunk of session.createReadStream(info.files[0]!)) chunks.push(chunk as Buffer);
  const same = Buffer.concat(chunks).equals(t.data);
  const stats = session.stats();
  await session.close();
  await seeder.stop();
  await pool.close();
  // `recursive` arrived in Node 12.10: on an older TV runtime (12.4) the temporary folder is left behind.
  await fs.rmdir(root, { recursive: true }).catch(() => {});
  console.log(JSON.stringify({ same, runtime: process.version, ...stats }));
  process.exit(same && stats.evictedPieces > 0 ? 0 : 1);
})();
