/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set by scripts/build.mjs --dev. */
  readonly BINGEIT_DEV?: boolean;
  /** Set by scripts/build.mjs --app: which installed app this build is (src/shared/identity.ts). */
  readonly BINGEIT_APP?: string;
  /** Set by scripts/build.mjs from BINGEIT_BANDWIDTH_MBPS: the connection assumed before one is measured. */
  readonly BINGEIT_BANDWIDTH_MBPS?: string;
  /** Set by scripts/build.mjs from BINGEIT_RACE_SIZE: how many versions race (src/ui/title/requests.ts). */
  readonly BINGEIT_RACE_SIZE?: string;
  /** Set by scripts/build.mjs: '1' when BINGEIT_MEMORY=low, for a lighter page (src/ui/lite.ts). */
  readonly BINGEIT_LITE?: string;
}
