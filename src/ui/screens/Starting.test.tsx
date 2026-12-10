import { cleanup, render, screen } from '@solidjs/testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineStatus, RaceEntry } from '../../service/engine';
import type { EngineClient } from '../service-client';
import { Starting } from './Starting';
import { isOwnStatus } from './starting-state';

const stats = { peers: 3, discovered: 9, verifiedPieces: 0, badPieces: 0, evictedPieces: 0, downloadedBytes: 0, downloadBps: 2 * 1048576, errors: 0 };
const status = () => screen.getByTestId('start-status').textContent;
function client(statuses: EngineStatus[]): EngineClient {
  return {
    play: vi.fn(),
    race: vi.fn(),
    stop: vi.fn(() => Promise.resolve()),
    streamUrl: (id) => `u/${id}`,
    log: vi.fn(),
    seekHint: vi.fn(),
    status: vi.fn(() => Promise.resolve(statuses.length > 1 ? (statuses.shift() as EngineStatus) : (statuses[0] as EngineStatus))),
  };
}
const press = (keyCode: number) => document.dispatchEvent(new KeyboardEvent('keydown', { keyCode }));
const racer = (id: string, extra: Partial<RaceEntry> = {}): RaceEntry => ({ id, label: `${id} version`, neededBps: 1e6, height: 1080, metadata: true, peers: 4, downloadBps: 2e6, ...extra });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Starting', () => {
  it('shows the title, the episode and where it resumes, then downloads the first minutes and hands over the file', async () => {
    const onReady = vi.fn();
    const engine = client([
      { phase: 'finding', id: 'x', stats },
      { phase: 'ready', id: 'x', name: 'Sintel', stats, files: [], fileIndex: 5, fileLength: 1e9, bufferedBytes: 2 * 1048576 },
      { phase: 'ready', id: 'x', name: 'Sintel', stats, files: [], fileIndex: 5, fileLength: 1e9, bufferedBytes: 8 * 1048576 },
    ]);
    render(() => <Starting engine={engine} title="Sintel" logo="l/1" subtitle="S1:E1 · Pilot" resumeAtMs={600_000} label="1080p · 2 GB" backdrop="b/1" onReady={onReady} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector('.start-info img.logo')?.getAttribute('src')).toBe('l/1');
    expect(screen.getByText('S1:E1 · Pilot')).toBeTruthy();
    expect(screen.getByText('Resuming at 10:00')).toBeTruthy();
    expect(status()).toBe('Connecting to 1080p · 2 GB…');
    expect(screen.getByTestId('live').textContent).toBe('3 peers · 2.0 MB/s');
    await vi.advanceTimersByTimeAsync(500);
    expect(status()).toBe('Playing 1080p · 2 GB · downloading the first minutes');
    expect(screen.getByTestId('percent').textContent).toBe('25%');
    expect(onReady).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(onReady).toHaveBeenCalledWith('x', 'Sintel', 5);
  });

  it('shows the versions racing with their speed against what they need, then the winner', async () => {
    const engine = client([
      { phase: 'racing', id: 'race', candidates: [racer('a', { metadata: false, peers: 0, downloadBps: 0 }), racer('b', { metadata: false, peers: 0, downloadBps: 0 })] },
      { phase: 'racing', id: 'race', candidates: [racer('a', { downloadBps: 0.5e6, peers: 1 }), racer('b', { neededBps: 0 })] },
      { phase: 'ready', id: 'b', name: 'B', stats, files: [], fileIndex: 0, fileLength: 1e9, bufferedBytes: 0 },
    ]);
    render(() => <Starting engine={engine} title="T" onReady={() => {}} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(status()).toBe('Connecting to people sharing it…');
    expect(document.querySelector('.title-text')?.textContent).toBe('T');
    await vi.advanceTimersByTimeAsync(500);
    expect(status()).toBe('Trying the best versions at once…');
    const lines = screen.getAllByTestId('racer');
    expect(lines.map((l) => l.textContent)).toEqual(['a version1 peer488 KB/s', 'b version4 peers1.9 MB/s']);
    expect(lines[0]?.querySelector('i')?.classList.contains('slow')).toBe(true); // slower than it needs
    expect((lines[0]?.querySelector('b') as HTMLElement).style.left).toBe('40%'); // 1 MB/s of a 2.5 MB/s scale
    expect(lines[1]?.querySelector('b')).toBeNull(); // unknown need: no mark
    expect(screen.getByText(/White mark/)).toBeTruthy();
    expect(screen.queryByTestId('live')).toBeNull(); // the race lines say it
    await vi.advanceTimersByTimeAsync(500);
    expect(lines.map((l) => [l.classList.contains('won'), l.classList.contains('lost')])).toEqual([[false, true], [true, false]]);
    expect(status()).toBe('Playing b version · downloading the first minutes');
    // The winner's line goes on live (3 peers, 2 MB/s now), not frozen at its last racing figures.
    const won = screen.getAllByTestId('racer')[1] as HTMLElement;
    expect(won.textContent).toBe('b version3 peers2.0 MB/s');
  });

  it('names the single racer, and a winner it never saw', async () => {
    const engine = client([
      { phase: 'racing', id: 'race', candidates: [racer('a')] },
      { phase: 'ready', id: 'z', stats, files: [], fileIndex: 0, fileLength: 1e9, bufferedBytes: 0 },
    ]);
    render(() => <Starting engine={engine} title="T" onReady={() => {}} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(status()).toBe('Connecting to a version…');
    await vi.advanceTimersByTimeAsync(500);
    expect(status()).toBe('Playing it · downloading the first minutes');
    cleanup();
    render(() => <Starting engine={client([{ phase: 'racing', id: 'race', candidates: [] }])} title="T" onReady={() => {}} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(status()).toBe('Connecting to people sharing it…');
  });

  it('says so when the title fails or has nothing to play, and Back cancels', async () => {
    const onCancel = vi.fn();
    render(() => <Starting engine={client([{ phase: 'failed', id: 'x', error: 'no network' }])} title="T" onReady={() => {}} onCancel={onCancel} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByRole('alert').textContent).toBe('no network');
    press(10009);
    expect(onCancel).toHaveBeenCalled();
    press(13); // only Back
    expect(onCancel).toHaveBeenCalledTimes(1);
    cleanup();
    render(() => <Starting engine={client([{ phase: 'ready', id: 'x', stats, files: [] }])} title="T" onReady={() => {}} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByRole('alert').textContent).toBe('This title has no video file BingeIt can play.');
  });

  it('keeps waiting through an engine that is briefly unreachable or idle', async () => {
    const engine = client([{ phase: 'idle' }, { phase: 'finding', id: 'x', stats }]);
    (engine.status as ReturnType<typeof vi.fn>).mockImplementationOnce(() => Promise.reject(new Error('busy')));
    render(() => <Starting engine={engine} title="T" onReady={() => {}} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(status()).toBe('Connecting to people sharing it…');
    expect(screen.queryByTestId('live')).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(screen.getByTestId('live').textContent).toBe('3 peers · 2.0 MB/s');
  });

  it('opens a film smaller than the buffer once it is all here', async () => {
    const onReady = vi.fn();
    render(() => <Starting engine={client([{ phase: 'ready', id: 'x', stats: { ...stats, peers: 1 }, files: [], fileIndex: 0, fileLength: 1000, bufferedBytes: 1000 }])} title="T" onReady={onReady} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(onReady).toHaveBeenCalledWith('x', undefined, 0);
  });

  it('says nobody is sharing a single version after 25 s without a peer', async () => {
    render(() => <Starting engine={client([{ phase: 'finding', id: 'x', stats: { ...stats, peers: 0 } }])} title="T" onReady={() => {}} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(status()).toBe('Connecting to people sharing it…');
    await vi.advanceTimersByTimeAsync(25_000);
    expect(screen.getByRole('alert').textContent).toBe('Nobody is sharing this version right now. Press Back to choose another.');
    cleanup();
    render(() => <Starting engine={client([{ phase: 'finding', id: 'x' }])} title="T" onReady={() => {}} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(26_000);
    expect(screen.getByRole('alert')).toBeTruthy(); // no stats at all: nobody either
  });

  it('keeps waiting past 25 s while someone is connected', async () => {
    render(() => <Starting engine={client([{ phase: 'finding', id: 'x', stats: { ...stats, peers: 1 } }])} title="T" onReady={() => {}} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(26_000);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('live').textContent).toBe('1 peer · 2.0 MB/s');
  });
});

describe('isOwnStatus', () => {
  const ready = (id: string): EngineStatus => ({ phase: 'ready', id, stats, files: [], fileIndex: 0, fileLength: 1, bufferedBytes: 1 });
  it('counts every status when the start named no versions', () => {
    expect(isOwnStatus(ready('old'), undefined)).toBe(true);
  });

  it("knows its own versions' statuses from others'", () => {
    const ids = ['a', 'b'];
    expect(isOwnStatus({ phase: 'idle' }, ids)).toBe(true);
    expect(isOwnStatus(ready('b'), ids)).toBe(true);
    expect(isOwnStatus(ready('old'), ids)).toBe(false);
    expect(isOwnStatus({ phase: 'racing', id: 'race', candidates: [racer('a')] }, ids)).toBe(true);
    expect(isOwnStatus({ phase: 'racing', id: 'race', candidates: [racer('old')] }, ids)).toBe(false);
    expect(isOwnStatus({ phase: 'failed', id: 'race', error: 'Nobody', raced: ['a', 'z'] }, ids)).toBe(true);
    expect(isOwnStatus({ phase: 'failed', id: 'race', error: 'Nobody', raced: ['old'] }, ids)).toBe(false);
    // An engine that does not say which versions raced: its failure is taken as this start's.
    expect(isOwnStatus({ phase: 'failed', id: 'race', error: 'Nobody' }, ids)).toBe(true);
    expect(isOwnStatus({ phase: 'failed', id: 'old', error: 'gone' }, ids)).toBe(false);
  });
});

describe('Starting, while the start request is still being retried', () => {
  it("waits past an earlier title's ready and failed statuses, then plays its own", async () => {
    const onReady = vi.fn();
    const engine = client([
      { phase: 'ready', id: 'old', name: 'Earlier film', stats, files: [], fileIndex: 0, fileLength: 1, bufferedBytes: 1 },
      { phase: 'failed', id: 'race', error: 'Nobody is sharing this title right now.', raced: ['older'] },
      { phase: 'ready', id: 'new', name: 'This film', stats, files: [], fileIndex: 2, fileLength: 1, bufferedBytes: 1 },
    ]);
    render(() => <Starting engine={engine} title="This film" ids={['new']} onReady={onReady} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(onReady).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(onReady).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await vi.advanceTimersByTimeAsync(500);
    expect(onReady).toHaveBeenCalledWith('new', 'This film', 2);
  });
});

describe('Starting, resuming', () => {
  it("counts the minutes ready from the resume point, not the file's first ones", async () => {
    const onReady = vi.fn();
    const resumed: EngineStatus = { phase: 'ready', id: 'x', name: 'Film', stats, files: [], fileIndex: 0, fileLength: 1e9, bufferedBytes: 1048576, aheadBytes: 8 * 1048576 };
    render(() => <Starting engine={client([resumed])} title="Film" resumeAtMs={600_000} onReady={onReady} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(onReady).toHaveBeenCalledWith('x', 'Film', 0);
  });

  it('from the start, still waits for the first minutes', async () => {
    const onReady = vi.fn();
    const fromStart: EngineStatus = { phase: 'ready', id: 'x', name: 'Film', stats, files: [], fileIndex: 0, fileLength: 1e9, bufferedBytes: 1048576, aheadBytes: 8 * 1048576 };
    render(() => <Starting engine={client([fromStart])} title="Film" onReady={onReady} onCancel={() => {}} />);
    await vi.advanceTimersByTimeAsync(0);
    expect(onReady).not.toHaveBeenCalled();
  });
});
