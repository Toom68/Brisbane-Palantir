import { useSyncExternalStore } from 'react';

export type Listener<T> = (state: T, prev: T) => void;

export interface Store<T> {
  get(): T;
  set(patch: Partial<T> | ((s: T) => Partial<T>)): void;
  subscribe(fn: Listener<T>): () => void;
}

export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<Listener<T>>();
  return {
    get: () => state,
    set(patch) {
      const p = typeof patch === 'function' ? patch(state) : patch;
      let changed = false;
      for (const k in p) {
        if (!Object.is((p as T)[k], state[k])) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
      const prev = state;
      state = { ...state, ...p };
      for (const l of listeners) l(state, prev);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** React binding: re-renders only when the selected slice changes (Object.is). */
export function useStore<T extends object, S>(store: Store<T>, selector: (s: T) => S): S {
  return useSyncExternalStore(
    (cb) => store.subscribe(cb),
    () => selector(store.get()),
    () => selector(store.get()),
  );
}

/** Subscribe to a derived slice, firing only when it changes. */
export function watch<T extends object, S>(
  store: Store<T>,
  selector: (s: T) => S,
  fn: (next: S, prev: S) => void,
  immediate = false,
): () => void {
  let cur = selector(store.get());
  if (immediate) fn(cur, cur);
  return store.subscribe((s) => {
    const next = selector(s);
    if (Object.is(next, cur)) return;
    const prev = cur;
    cur = next;
    fn(next, prev);
  });
}
