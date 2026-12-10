import { For, createEffect, on, useContext, type JSX } from 'solid-js';
import { KeysActive, useKeys } from '../remote/use-keys';
import { OnScreen } from '../trailer/on-screen';
import { Nav } from './Nav';
import { createShellState, type TabId } from './shell-state';

export interface ShellProps {
  /** A tab's content. `onUp` moves focus to the tabs: Up from its top, or Back. */
  content(tab: TabId, onUp: () => void): JSX.Element;
  initial?: TabId;
  now?: (() => Date) | undefined;
  /** A tab to go to now, numbered so the same tab asked twice is gone to twice (a laptop's search). */
  open?: (() => { id: TabId; n: number } | undefined) | undefined;
}

/**
 * The tabs and their content. Moving along the tabs switches tab; Down or OK
 * goes into it; Back from another tab returns Home. A tab stays mounted once
 * visited, so coming back finds it where it was left. What it does is the shell's
 * state (shell-state.ts), which the WebGL screens share.
 */
export function Shell(props: ShellProps) {
  const parent = useContext(KeysActive);
  const shown = useContext(OnScreen);
  const state = createShellState(props.initial);
  const { tab, zone } = state;
  createEffect(on(() => props.open?.(), (asked) => asked && state.open(asked.id)));

  function NavKeys() {
    useKeys(state.key);
    return null;
  }

  return (
    <>
      <KeysActive.Provider value={() => parent() && zone() === 'nav'}>
        <NavKeys />
      </KeysActive.Provider>
      <For each={state.visited()}>
        {(id) => (
          <KeysActive.Provider value={() => parent() && zone() === 'content' && tab() === id}>
            <OnScreen.Provider value={() => shown() && tab() === id}>
              <div class="tab-content" classList={{ hidden: tab() !== id }} data-tab={id}>
                {props.content(id, state.toBar)}
              </div>
            </OnScreen.Provider>
          </KeysActive.Provider>
        )}
      </For>
      <Nav active={tab()} focused={zone() === 'nav' ? tab() : undefined} now={props.now} />
    </>
  );
}
