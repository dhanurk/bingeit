import { For, Show, createEffect, createMemo, on, useContext, type JSX } from 'solid-js';
import { smallBackdrop } from '../../shared/catalog/backdrop';
import type { TitleCard } from '../../shared/catalog/catalog';
import { LAYOUT, SIZE, u } from '../design/tokens';
import { useKeys } from '../remote/use-keys';
import { Trailers } from '../trailer/availability';
import { SMALL_REACH, createBrowseState } from './browse-state';
import { Img, KIND_NAME, MetaLine } from './meta';
import { createPreloader, type Preloader } from './preload';
import { Tile, type Progress } from './Tile';
import { isLite } from '../lite';

/** A row of titles: given outright (Continue watching) or loaded when first shown. */
export interface RowSpec {
  id: string;
  title: string;
  /** Muted words beside the title, e.g. "Because you watch Drama". */
  note?: string;
  /** 'grid': all its titles five across (filter results, My List), one title line on top. */
  type?: 'row' | 'top10' | 'continue' | 'grid';
  items?: TitleCard[];
  load?(): Promise<TitleCard[]>;
}

/** Something above the rows that scrolls with them (the filter chips): it gets the keys while focused. */
export interface RowsHeader {
  height: number;
  element: (focused: () => boolean) => JSX.Element;
  /** A key while the header is focused; false when it does not use it (Down leaves it). */
  key(action: string): boolean;
}

export interface BrowseTabProps {
  rows(): RowSpec[];
  progressOf?: ((card: TitleCard) => Progress | undefined) | undefined;
  /** Quality badges for the top section, looked up once focus rests on a title. */
  badgesOf?: ((card: TitleCard) => Promise<string[]>) | undefined;
  /** SERIES or ANIME chips on posters (Home mixes kinds). */
  kindChips?: boolean;
  /** The trailer preview for the focused tile, after a short rest; `active` is false once focus moves on (it pauses). */
  preview?: ((card: TitleCard, active: () => boolean) => JSX.Element) | undefined;
  header?: RowsHeader;
  /** Shown when there are no rows at all (an empty My List). */
  empty?: JSX.Element;
  /** False while something on top (a sheet) has the remote. */
  enabled?: (() => boolean) | undefined;
  /** Fetches images ahead of showing them (preload.ts); the page's own by default. */
  preload?: Preloader | undefined;
  /** Its first title is known: the top section and the first row can be drawn (the launch screen waits for it). */
  onReady?: (() => void) | undefined;
  onOpen(card: TitleCard): void;
  /** OK on Continue watching: play on from where it stopped. */
  onResume?: ((card: TitleCard) => void) | undefined;
  onUp(): void;
}

export { GRID_COLUMNS } from './browse-state';

/** One for the whole page: every tab's images are held together. */
const pagePreload = createPreloader();
/** What a title shows widened and at the top: its backdrop, small first, and its logo. */
const shown = (card: TitleCard) => [smallBackdrop(card.background), card.background, card.logo];
/** What is decoded ahead for the titles one key away: on a lite build the small backdrop and the logo, not the
 * full 1920x1080 one (about 8 MB decoded each); it still comes the moment focus lands there (`aimed`). */
const ahead = (card: TitleCard) => (isLite() ? [smallBackdrop(card.background), card.logo] : shown(card));
export { PREVIEW_REST_MS, REST_MS } from '../design/motion';

/** Home, Movies, TV and Anime: a fixed top section for the focused title, rows of posters sliding beneath it. */
export function BrowseTab(props: BrowseTabProps) {
  const trailers = useContext(Trailers);
  const { rows, tops, r, col, settled, aimed, calm, settledBadges, neighbours, inReach, isFocused, isFocusedRow, resting, wideIn, offset, stepOf, key } = createBrowseState(props);
  useKeys(key, () => props.enabled?.() ?? true);
  // What the next moments show is fetched before they come (docs/loading.md): the focused title's images
  // as soon as focus pauses on it; after each rest, once its motion has ended, those of the titles one key
  // away, and the small backdrop of every title in reach.
  createEffect(on(() => settled().card !== undefined, (ready) => ready && props.onReady?.()));
  const preload = () => props.preload ?? pagePreload;
  createEffect(on(aimed, (card) => card && preload().now(shown(card))));
  createEffect(
    on(calm, () => {
      // The small ones first, fetched only: they are what keeps a tile from opening empty. Then the titles
      // one key away in full, decoded: the next key shows them.
      preload().fetch(inReach(SMALL_REACH).map((card) => smallBackdrop(card.background)));
      preload().ahead(neighbours().flatMap(ahead));
    }),
  );

  return (
    <div class="browse-tab">
      <Show when={settled().card} keyed>
        {(card) => <Hero card={card} badges={settledBadges()} />}
      </Show>
      <div class="region">
        <div class="column" style={{ transform: `translateY(${u(-offset())})` }}>
          <Show when={props.header}>
            {(header) => (
              <section class="row" style={{ top: '0' }} classList={{ above: r() >= 0 }}>
                {header().element(() => r() < 0)}
              </section>
            )}
          </Show>
          <Show when={rows().length === 0 && props.empty}>
            <section class="row" style={{ top: u(props.header ? props.header.height : 0) }} data-testid="empty">
              {props.empty}
            </section>
          </Show>
          <For each={rows()}>
            {(line, i) => {
              const step = stepOf(line);
              const wide = wideIn(line, i);
              return (
                <section class="row" classList={{ above: i() < r(), grid: line.grid }} style={{ top: u(tops()[i()] as number) }} data-testid="row">
                  <Show when={line.title}>
                    <h3 class="row-title">
                      {line.spec.title}
                      <Show when={line.spec.note}>{(note) => <small>{note()}</small>}</Show>
                    </h3>
                  </Show>
                  <div class="track">
                    <div class="strip" style={{ transform: `translateX(${u(line.grid ? 0 : -col(line) * step)})` }}>
                      <Show when={line.items} fallback={<For each={[0, 1, 2, 3, 4, 5]}>{() => <div class="skeleton" data-testid="skeleton" />}</For>}>
                        {(list) => (
                          <For each={list()}>
                            {(card, c) => {
                              const on = () => isFocused(`${i()}:${c()}`);
                              // One preview per rest: created once, not on every read (each is a video player).
                              const preview = createMemo(() =>
                                !line.grid && resting() === `${i()}:${c()}` && trailers.usable(card) && props.preview ? props.preview(card, on) : undefined,
                              );
                              return (
                                <Tile
                                  card={card}
                                  focused={on()}
                                  expanded={wide() === c()}
                                  x={c() * step + (wide() >= 0 && c() > wide() ? LAYOUT.wideExtra : 0)}
                                  rank={line.spec.type === 'top10' ? c() + 1 : undefined}
                                  progress={props.progressOf?.(card)}
                                  kindChip={!!props.kindChips}
                                  preview={preview()}
                                />
                              );
                            }}
                          </For>
                        )}
                      </Show>
                    </div>
                    {/* The focus ring, drawn once and still: the focused tile always sits here (the strip slides
                        under it), so a move repaints no tile. Only a grid line, which does not slide, moves it. */}
                    <Show when={isFocusedRow(i()) && line.items}>
                      <div
                        class="focus-ring"
                        classList={{ widened: wide() >= 0 }}
                        style={{ transform: `translateX(${u((line.grid ? col(line) * step : 0) + (line.spec.type === 'top10' ? SIZE.rankWidth : 0))})` }}
                      />
                    </Show>
                  </div>
                </section>
              );
            }}
          </For>
        </div>
      </div>
    </div>
  );
}

/** The focused title, fixed at the top while the rows move beneath it. */
function Hero(props: { card: TitleCard; badges?: string[] | undefined }) {
  return (
    <div class="hero" data-testid="hero">
      <div class="hero-art">
        <Img src={props.card.background} />
      </div>
      <div class="hero-info">
        <div class="kind">{KIND_NAME[props.card.kind]}</div>
        <Show when={props.card.logo} fallback={<div class="title-text">{props.card.name}</div>}>
          <Img class="logo" src={props.card.logo} alt={props.card.name} />
        </Show>
        <MetaLine card={props.card} badges={props.badges} />
        <p class="desc">{props.card.description}</p>
      </div>
    </div>
  );
}
