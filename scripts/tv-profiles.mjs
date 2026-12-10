// The TV model profiles in tvs/: one .env file of build settings per model (tvs/README.md).
import { readFileSync, readdirSync } from 'node:fs';

export const PROFILE_DIR = 'tvs';
/** Settings a profile may set: anything else in an environment is left alone. */
export const PROFILE_KEYS = /^(BINGEIT_|NODE12$)/;

/** Every profile's name: the file's name without .env. */
export const profileNames = () =>
  readdirSync(PROFILE_DIR).filter((f) => f.endsWith('.env')).map((f) => f.slice(0, -4)).sort();

/** A profile's settings, the models it was written for ("# Models: A, B") and its year ("# Year: 2021"). */
export function readProfile(name) {
  const text = readFileSync(`${PROFILE_DIR}/${name}.env`, 'utf8');
  const vars = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) vars[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
  const models = /^# Models:\s*(.+)$/m.exec(text)?.[1].split(',').map((s) => s.trim()).filter(Boolean) ?? [];
  const year = Number(/^# Year:\s*(\d{4})/m.exec(text)?.[1]) || undefined;
  return { name, vars, models, year, chrome: Number(vars.BINGEIT_CHROME ?? 85), node: vars.NODE12 ?? 'v12.16.3' };
}

/** The environment a profile's build runs in: this one, less any other profile's settings, plus its own. */
export function profileEnv(profile, env = process.env) {
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !PROFILE_KEYS.test(k) && k !== 'TV_MODEL'));
  return { ...clean, ...profile.vars };
}

/**
 * What Samsung ships in each year's TVs: Tizen, its web engine (Samsung's "Web Engine Specifications") and,
 * where measured on a real TV, the Node.js its service apps run.
 */
export const SAMSUNG_YEARS = {
  2017: { tizen: '3.0', chrome: 47 },
  2018: { tizen: '4.0', chrome: 56 },
  2019: { tizen: '5.0', chrome: 63 },
  2020: { tizen: '5.5', chrome: 69 },
  2021: { tizen: '6.0', chrome: 76, node: 'v12.4.0' },
  2022: { tizen: '6.5', chrome: 85, node: 'v12.16.3' },
  2023: { tizen: '7.0', chrome: 94 },
  2024: { tizen: '8.0', chrome: 108 },
  2025: { tizen: '9.0', chrome: 120 },
};
