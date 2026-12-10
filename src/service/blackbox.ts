// A flight recorder for the engine: the TV gives no access to its logs and
// can kill the service without warning, so the service writes its recent
// state to a small file every second, and the next start reports it.
import fs from 'fs';

export interface Blackbox {
  /** What the previous run recorded before it ended. */
  previous(): unknown;
  event(message: string): void;
  stop(): void;
}

const BEATS = 10;
const EVENTS = 30;

export function openBlackbox(file: string, sample: () => Record<string, unknown>, now: () => number = Date.now, everyMs = 1000): Blackbox {
  let previous: unknown;
  try {
    previous = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    previous = undefined; // first run, or nothing readable
  }
  const record = { startedAt: now(), beats: [] as unknown[], events: [] as Array<{ at: number; message: string }> };
  const write = () => {
    try {
      fs.writeFileSync(file, JSON.stringify(record));
    } catch {
      // best effort: never let the recorder hurt the engine
    }
  };
  const beat = () => {
    let state: Record<string, unknown>;
    try {
      state = sample();
    } catch (error) {
      state = { sampleError: String(error) };
    }
    record.beats.push({ at: now(), ...state });
    if (record.beats.length > BEATS) record.beats.shift();
    write();
  };
  const timer = setInterval(beat, everyMs).unref(); // never what keeps the process alive
  return {
    previous: () => previous,
    event(message) {
      record.events.push({ at: now(), message });
      if (record.events.length > EVENTS) record.events.shift();
      write();
    },
    stop: () => clearInterval(timer),
  };
}
