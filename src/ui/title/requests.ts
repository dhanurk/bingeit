// Building what to play, shared by the title page and the player (next
// episode, another episode, another version): the best version racing the
// top ones, or one version, for a film or an episode.
import type { Catalog, Episode, Playable, TitleCard } from '../../shared/catalog/catalog';
import { chooseStream, raceCandidates, runtimeSeconds, versionLabel } from '../../shared/catalog/choose';
import type { FreeStream } from '../../shared/catalog/free';
import type { StreamOption } from '../../shared/catalog/streams';
import { versionOptions, type VersionOption } from './model';
import type { PlayRequest } from './play';

export const magnetOf = (s: StreamOption): string =>
  `magnet:?xt=urn:btih:${s.infoHash}&dn=${encodeURIComponent(s.release)}${(s.trackers ?? []).map((t) => `&tr=${encodeURIComponent(t)}`).join('')}`;

/** What a request needs to know about the title. */
export interface TitleBasics {
  card: TitleCard;
  name: string;
  logo?: string | undefined;
  runtime?: string | undefined;
}

export interface RequestOptions {
  bandwidthBps: number;
  fromStart?: boolean;
  /** Start here instead of where it was stopped (switching version mid-play). */
  startAtMs?: number;
}

/**
 * How many versions race when Play is pressed, from the build (BINGEIT_RACE_SIZE): unset, the usual
 * (choose.ts). A slow link split many ways lets none of them pass, so a slow TV races 2.
 */
export function raceSize(env: string | undefined = import.meta.env.BINGEIT_RACE_SIZE): number | undefined {
  const n = Number(env);
  return env && Number.isInteger(n) && n > 0 ? n : undefined;
}

export const targetOf = (title: TitleBasics, episode: Episode | undefined): Playable => (episode ? { kind: 'series', id: episode.id } : { kind: 'movie', id: title.card.id });

/** Plays `stream`; with `race`, the top versions of that list race and the best healthy one plays. */
export function requestFor(title: TitleBasics, stream: StreamOption, episode: Episode | undefined, race: StreamOption[] | undefined, options: RequestOptions): PlayRequest {
  const label = episode ? `S${episode.season}:E${episode.episode} · ${episode.name}` : undefined;
  const target = targetOf(title, episode);
  const candidates = race
    ? raceCandidates(race, { runtimeSeconds: runtimeSeconds(title.runtime), bandwidthBps: options.bandwidthBps, size: raceSize() }).map((c) => ({
        magnet: magnetOf(c.stream),
        ...(c.stream.fileIndex === undefined ? {} : { fileIndex: c.stream.fileIndex }),
        bitrateBps: c.bitrateBps,
        height: c.stream.height,
        label: c.label,
      }))
    : [];
  return {
    ...(candidates.length > 1 ? { candidates } : {}),
    card: { ...title.card, ...(title.logo ? { logo: title.logo } : {}) },
    playKey: target.id,
    ...(label ? { episodeTitle: label } : {}),
    title: label ? `${title.name} · ${label}` : title.name,
    magnet: magnetOf(stream),
    release: stream.release,
    height: stream.height,
    label: versionLabel(stream),
    ...(stream.fileIndex === undefined ? {} : { fileIndex: stream.fileIndex }),
    subtitles: target,
    ...(options.fromStart ? { fromStart: true } : {}),
    ...(options.startAtMs === undefined ? {} : { startAtMs: options.startAtMs }),
  };
}

/** A free copy, streamed straight from its site. */
export function freeRequest(title: TitleBasics, free: FreeStream, options: Omit<RequestOptions, 'bandwidthBps'>): PlayRequest {
  return {
    card: { ...title.card, ...(title.logo ? { logo: title.logo } : {}) },
    playKey: title.card.id,
    title: title.name,
    magnet: '',
    release: '',
    directUrl: free.url,
    label: `${free.height}p · ${free.source}`,
    subtitles: { kind: 'movie', id: title.card.id },
    ...(options.fromStart ? { fromStart: true } : {}),
    ...(options.startAtMs === undefined ? {} : { startAtMs: options.startAtMs }),
  };
}

/** The best version this TV would play from a list, racing the top ones; undefined when nobody shares any. */
export function bestRequest(title: TitleBasics, list: StreamOption[], episode: Episode | undefined, options: RequestOptions): PlayRequest | undefined {
  const best = chooseStream(list, { runtimeSeconds: runtimeSeconds(title.runtime), bandwidthBps: options.bandwidthBps });
  return best ? requestFor(title, best, episode, list, options) : undefined;
}

/** The versions of what a request plays, for the player's Version button: a film's free copies (none when
 * they cannot be looked up), then its torrents. */
export function versionsOf(catalog: Pick<Catalog, 'free' | 'streams'>, request: Pick<PlayRequest, 'card' | 'subtitles'>): Promise<VersionOption[]> {
  const free = request.subtitles.kind === 'movie' ? catalog.free(request.card).catch(() => []) : Promise.resolve([]);
  return Promise.all([free, catalog.streams(request.subtitles)]).then(([copies, list]) => versionOptions(copies, list));
}
