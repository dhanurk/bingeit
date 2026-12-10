// Which installed app a build is. Two apps can sit side by side on the TV: `tv` (screens as web pages) and
// `tv-gl` (screens drawn with WebGL); and `desktop` is the app for a computer (scripts/desktop). Each needs its own Tizen package, name, engine port and peer port, and
// with its own package comes its own storage and cache folder. scripts/build.mjs --app picks one.
import apps from './apps.json';

export interface Identity {
  /** The Tizen package id: ten letters or digits. */
  package: string;
  /** The name under the app's icon on the TV. */
  name: string;
  /** The widget id in config.xml. */
  widget: string;
  /** Where the app's engine listens, on loopback. */
  servicePort: number;
  /** Where the engine takes connections from torrent peers. */
  peerPort: number;
  /** Whether its screens are drawn with WebGL, from a worker (docs/tv-rendering.md). */
  gl: boolean;
}

const APPS: Record<string, Identity> = apps;

/** The named app; `tv` when a build names none. */
export function identityOf(app: string | undefined): Identity {
  const identity = APPS[app ?? 'tv'];
  if (!identity) throw new Error(`unknown app "${app}"`);
  return identity;
}
