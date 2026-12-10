import { describe, expect, it, vi } from 'vitest';
import { createRemuxPlayer, type Probe } from './remux-player';
import { choosePlayer, type PlayerEvent } from './video-player';

function video(paused = true) {
  const el = document.createElement('video');
  let time = 0;
  let stopped = paused;
  Object.defineProperty(el, 'currentTime', { get: () => time, set: (v: number) => (time = v) });
  Object.defineProperty(el, 'paused', { get: () => stopped });
  el.play = vi.fn(() => {
    stopped = false;
    return Promise.resolve();
  });
  el.pause = vi.fn(() => void (stopped = true));
  // A new stream starts at its own zero.
  el.load = vi.fn(() => {
    time = 0;
    el.dispatchEvent(new Event('loadedmetadata'));
  });
  return el;
}

const FILE: Probe = { durationMs: 90_000, audio: [{ language: 'rus', codec: 'ac3', channels: 6 }, { language: 'eng', codec: 'eac3', channels: 6 }] };
const R = 'http://127.0.0.1:9/remux';
const src = (el: HTMLVideoElement) => new URL(el.src).searchParams;

describe('the desktop app\'s player (converted as it plays)', () => {
  it('opens on the English sound, with the length the probe gives', async () => {
    const el = video();
    const probe = vi.fn(async () => FILE);
    const player = createRemuxPlayer(el, R, probe);
    expect(await player.open('http://e/stream/1?a=b')).toEqual({ durationMs: 90_000 });
    expect(probe).toHaveBeenCalledWith(`${R}/probe?src=${encodeURIComponent('http://e/stream/1?a=b')}`);
    expect(el.src.startsWith(`${R}/stream?`)).toBe(true);
    expect([src(el).get('src'), src(el).get('t'), src(el).get('audio')]).toEqual(['http://e/stream/1?a=b', '0.000', '1']);
    expect(player.audioTracks()).toEqual([
      { index: 0, label: 'Russian · Dolby Digital · 5.1', language: 'rus', selected: false },
      { index: 1, label: 'English · Dolby Digital Plus · 5.1', language: 'eng', selected: true },
    ]);
  });

  it('keeps the first sound where none is English, and plays a file without any', async () => {
    const el = video();
    const player = createRemuxPlayer(el, R, async () => ({ durationMs: 1000, audio: [{ language: 'fra', codec: 'aac', channels: 2 }] }));
    await player.open('u');
    expect(src(el).get('audio')).toBe('0');
    const silent = createRemuxPlayer(video(), R, async () => ({ durationMs: 1000, audio: [] }));
    await silent.open('u');
    expect(silent.audioTracks()).toEqual([]);
  });

  it('seeks by asking for the stream from the new place, and counts time from there', async () => {
    const el = video();
    const player = createRemuxPlayer(el, R, async () => FILE);
    const events: PlayerEvent[] = [];
    player.onEvent((e) => events.push(e));
    await player.open('u');
    player.play();
    el.currentTime = 4;
    expect(player.currentMs()).toBe(4000);
    await player.seek(30_000);
    expect(src(el).get('t')).toBe('30.000');
    expect(el.play).toHaveBeenCalledTimes(2); // playing before, playing after
    el.currentTime = 2.5;
    el.dispatchEvent(new Event('timeupdate'));
    expect(events).toEqual([{ type: 'time', ms: 32_500 }]);
    // Kept within the file; and a paused film stays paused.
    player.pause();
    await player.seek(-5);
    expect(src(el).get('t')).toBe('0.000');
    await player.seek(1e9);
    expect(src(el).get('t')).toBe('90.000');
    expect(el.play).toHaveBeenCalledTimes(2);
  });

  it('changes the sound where the film is, and not for the sound already on', async () => {
    const el = video();
    const player = createRemuxPlayer(el, R, async () => FILE);
    await player.open('u');
    player.play();
    el.currentTime = 10;
    player.selectAudio(1);
    expect(el.load).toHaveBeenCalledTimes(1);
    player.selectAudio(0);
    await Promise.resolve();
    expect([src(el).get('t'), src(el).get('audio')]).toEqual(['10.000', '0']);
    expect(player.audioTracks().map((t) => t.selected)).toEqual([true, false]);
    expect(el.play).toHaveBeenCalledTimes(2);
    // Paused: it stays paused on the new sound.
    player.pause();
    player.selectAudio(1);
    await Promise.resolve();
    expect(el.play).toHaveBeenCalledTimes(2);
  });

  it('reports buffering, the end and a failure; and a stream that cannot be loaded', async () => {
    const el = video();
    const player = createRemuxPlayer(el, R, async () => FILE);
    const events: PlayerEvent[] = [];
    player.onEvent((e) => events.push(e));
    await player.open('u');
    el.dispatchEvent(new Event('waiting'));
    el.dispatchEvent(new Event('playing'));
    el.dispatchEvent(new Event('ended'));
    el.dispatchEvent(new Event('error'));
    expect(events).toEqual([{ type: 'buffering', on: true }, { type: 'buffering', on: false }, { type: 'ended' }, { type: 'error', message: 'the video could not be played' }]);
    // A stream that fails as it is asked for: the seek fails, the sound change says so; no second report.
    events.length = 0;
    el.load = vi.fn(() => el.dispatchEvent(new Event('error')));
    await expect(player.seek(5000)).rejects.toThrow('This file cannot be played here.');
    player.selectAudio(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual([{ type: 'error', message: 'This file cannot be played here.' }]);
    player.close();
    expect(el.getAttribute('src')).toBeNull();
  });
});

describe('choosePlayer, on a computer', () => {
  it('is the converting player where the page is told of a converter', async () => {
    const fetched = vi.fn(async () => ({ json: async () => FILE }));
    vi.stubGlobal('fetch', fetched);
    const player = choosePlayer({ bingeitRemux: R }, document);
    const el = document.querySelector('video') as HTMLVideoElement;
    el.load = () => void el.dispatchEvent(new Event('loadedmetadata'));
    expect(await player.open('u')).toEqual({ durationMs: 90_000 });
    expect(fetched).toHaveBeenCalledWith(`${R}/probe?src=u`);
    vi.unstubAllGlobals();
    el.remove();
  });
});
