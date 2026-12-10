import { For, Show, type JSX } from 'solid-js';
import type { TitleCard } from '../../shared/catalog/catalog';

export { KIND_NAME, badgesFrom, runtimeText } from './describe';
import { runtimeText } from './describe';
import { isLite } from '../lite';

/** Rating, year, running time, genres and badges, leaving out what is unknown. */
export function MetaLine(props: { card: TitleCard; badges?: string[] | undefined; extra?: JSX.Element }) {
  return (
    <div class="meta">
      <Show when={props.card.rating}>{(r) => <span class="imdb">{r().toFixed(1)}</span>}</Show>
      <Show when={props.card.year}>{(y) => <span>{y()}</span>}</Show>
      <Show when={runtimeText(props.card.runtime)}>{(t) => <span>{t()}</span>}</Show>
      <Show when={props.card.genres?.length}>
        <span>{(props.card.genres as string[]).slice(0, 3).join(' · ')}</span>
      </Show>
      <For each={props.badges ?? []}>{(b) => <span class="badge">{b}</span>}</For>
      {props.extra}
    </div>
  );
}

/** An image that fades in once loaded and hides itself if it fails. A `still` one that is already loaded
 * when it is made (fetched ahead) shows at once instead: fading in what is there reads as loading. */
export function Img(props: { src: string | undefined; class?: string; alt?: string; still?: boolean }) {
  // Asked once the address is set: an image the page already holds is complete at once.
  const there = (el: HTMLImageElement) => props.still && queueMicrotask(() => el.complete && el.naturalWidth > 0 && el.classList.add('in', 'still'));
  return (
    <Show when={props.src}>
      {(src) => (
        <img
          ref={there}
          class={`fade ${props.class ?? ''}`}
          src={src()}
          alt={props.alt ?? ''}
          // Lite builds: posters far off screen wait until they come near, and decode off the page's thread.
          {...(isLite() ? { loading: 'lazy' as const, decoding: 'async' as const } : {})}
          onLoad={(e) => e.currentTarget.classList.add('in')}
          onError={(e) => e.currentTarget.classList.add('broken')}
        />
      )}
    </Show>
  );
}
