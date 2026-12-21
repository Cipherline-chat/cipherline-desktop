/**
 * A tiny external store for a `Record<string, T>` that lives OUTSIDE React state.
 *
 * Why: channel messages and unread counts used to be `useState` inside
 * Dashboard, so every incoming message, reaction or edit in ANY channel
 * re-rendered the whole Dashboard (~240 components). Here the record lives in
 * a module-level store; code that needs "the latest value right now" reads
 * `get()`, and components subscribe to just the key (or derived value) they
 * show, with `useSyncExternalStore`, so a change in channel A re-renders only
 * what shows channel A.
 *
 * `set` takes the same value-or-updater a `useState` setter takes, so the
 * existing call sites keep working. Updaters run synchronously and must stay
 * pure (they always were). Unchanged keys keep their reference.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

export type KeyedState<T> = Record<string, T>;
type Updater<T> = KeyedState<T> | ((prev: KeyedState<T>) => KeyedState<T>);

export interface KeyedStore<T> {
    get(): KeyedState<T>;
    set(next: Updater<T>): void;
    /** Back to `{}` (sign-out, or a fresh Dashboard mount). Notifies. */
    reset(initial?: KeyedState<T>): void;
    /** Any change at all. */
    subscribe(fn: () => void): () => void;
    /** Only when this key's value changed (reference). */
    subscribeKey(key: string, fn: () => void): () => void;
}

export function createKeyedStore<T>(initial: KeyedState<T> = {}): KeyedStore<T> {
    let state: KeyedState<T> = initial;
    const all = new Set<() => void>();
    const byKey = new Map<string, Set<() => void>>();

    const publish = (prev: KeyedState<T>, next: KeyedState<T>) => {
        // Collect first, then call: a listener may unsubscribe while we notify.
        const woken: Array<() => void> = [];
        if (byKey.size) {
            for (const [key, set] of byKey) {
                if (prev[key] !== next[key]) for (const fn of set) woken.push(fn);
            }
        }
        for (const fn of woken) fn();
        for (const fn of [...all]) fn();
    };

    return {
        get: () => state,
        set(next) {
            const prev = state;
            const value = typeof next === 'function' ? (next as (p: KeyedState<T>) => KeyedState<T>)(prev) : next;
            if (Object.is(value, prev)) return;
            state = value;
            publish(prev, value);
        },
        reset(init = {}) {
            const prev = state;
            if (prev === init) return;
            state = init;
            publish(prev, init);
        },
        subscribe(fn) {
            all.add(fn);
            return () => { all.delete(fn); };
        },
        subscribeKey(key, fn) {
            let set = byKey.get(key);
            if (!set) { set = new Set(); byKey.set(key, set); }
            set.add(fn);
            return () => {
                const s = byKey.get(key);
                if (!s) return;
                s.delete(fn);
                if (s.size === 0) byKey.delete(key);
            };
        },
    };
}

/** Subscribe to ONE key. Re-renders only when that key's value changes. */
export function useStoreKey<T>(store: KeyedStore<T>, key: string | null | undefined): T | undefined {
    const subscribe = useCallback(
        (fn: () => void) => (key ? store.subscribeKey(key, fn) : () => {}),
        [store, key],
    );
    return useSyncExternalStore(subscribe, () => (key ? store.get()[key] : undefined));
}

/**
 * Subscribe to a value DERIVED from the whole record. `select` runs on every
 * store change; the component re-renders only when `equal(prevSelected,
 * nextSelected)` is false. Keep `select` cheap, or use `throttleMs`.
 *
 * `throttleMs` (leading + trailing): the first change goes through at once; later
 * changes inside the window collapse into one update when it ends. For values
 * that feed ranking or warming, where a few seconds of lag is invisible.
 * `enabled=false` unsubscribes and returns the last value computed.
 */
export function useStoreSelector<T, S>(
    store: KeyedStore<T>,
    select: (state: KeyedState<T>) => S,
    equal: (a: S, b: S) => boolean = Object.is,
    opts: { throttleMs?: number; enabled?: boolean } = {},
): S {
    const { throttleMs = 0, enabled = true } = opts;
    const selectRef = useRef(select);
    selectRef.current = select;
    const equalRef = useRef(equal);
    equalRef.current = equal;

    const [value, setValue] = useState<S>(() => select(store.get()));
    const valueRef = useRef(value);

    const apply = useCallback(() => {
        const next = selectRef.current(store.get());
        if (equalRef.current(valueRef.current, next)) return;
        valueRef.current = next;
        setValue(next);
    }, [store]);

    // `select` itself changing (new deps from the caller) re-derives at once.
    const lastSelect = useRef(select);
    useEffect(() => {
        if (lastSelect.current !== select) { lastSelect.current = select; apply(); }
    });

    useEffect(() => {
        if (!enabled) return;
        apply(); // catch up with anything that changed while disabled / before subscribing
        if (throttleMs <= 0) return store.subscribe(apply);
        let timer: ReturnType<typeof setTimeout> | null = null;
        let pending = false;
        const onChange = () => {
            if (timer) { pending = true; return; }
            apply();
            timer = setTimeout(function tick() {
                timer = null;
                if (pending) { pending = false; apply(); timer = setTimeout(tick, throttleMs); }
            }, throttleMs);
        };
        const off = store.subscribe(onChange);
        return () => { off(); if (timer) clearTimeout(timer); };
    }, [store, enabled, throttleMs, apply]);

    return value;
}

/** A whole-record copy that follows the store at most once per `ms` (leading + trailing). */
export function useCoalescedStoreState<T>(store: KeyedStore<T>, ms: number): KeyedState<T> {
    return useStoreSelector(store, s => s, Object.is, { throttleMs: ms });
}

/** Shallow equality for flat records / arrays of primitives. */
export function shallowEqualRecord<V>(a: Record<string, V>, b: Record<string, V>): boolean {
    if (a === b) return true;
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    for (const k of ka) if (!Object.is(a[k], b[k])) return false;
    return true;
}
