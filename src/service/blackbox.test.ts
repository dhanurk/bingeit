import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openBlackbox } from './blackbox';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bingeit-bb-'));
  vi.useFakeTimers();
});
afterEach(async () => {
  vi.useRealTimers();
  await fs.rm(dir, { recursive: true, force: true });
});

describe('openBlackbox', () => {
  it('records a beat every second and events, and the next run reads them back', async () => {
    const file = path.join(dir, 'blackbox.json');
    let n = 0;
    const box = openBlackbox(file, () => ({ n: ++n }), () => 1000);
    expect(box.previous()).toBeUndefined();
    vi.advanceTimersByTime(3000);
    box.event('played x');
    box.stop();
    const next = openBlackbox(file, () => ({}), () => 2000);
    expect(next.previous()).toMatchObject({ startedAt: 1000, beats: [{ n: 1 }, { n: 2 }, { n: 3 }], events: [{ at: 1000, message: 'played x' }] });
    next.stop();
  });

  it('beats less often when asked (a TV with slow flash: every 5 s)', () => {
    const file = path.join(dir, 'slow.json');
    let n = 0;
    const box = openBlackbox(file, () => ({ n: ++n }), () => 1, 5000);
    vi.advanceTimersByTime(14_999);
    box.stop();
    expect(n).toBe(2);
  });

  it('keeps only the last beats and events', () => {
    const file = path.join(dir, 'b.json');
    const box = openBlackbox(file, () => ({}), () => 1);
    for (let i = 0; i < 50; i++) box.event(`e${i}`);
    vi.advanceTimersByTime(30_000);
    box.stop();
    const saved = openBlackbox(file, () => ({}), () => 2).previous() as { beats: unknown[]; events: Array<{ message: string }> };
    expect(saved.beats).toHaveLength(10);
    expect(saved.events).toHaveLength(30);
    expect(saved.events[29]!.message).toBe('e49');
  });

  it('never throws, even when it cannot write or the sample fails', () => {
    const box = openBlackbox(path.join(dir, 'missing', 'b.json'), () => {
      throw new Error('no stats');
    });
    vi.advanceTimersByTime(2000);
    box.event('x');
    expect(box.previous()).toBeUndefined();
    box.stop();
  });
});
