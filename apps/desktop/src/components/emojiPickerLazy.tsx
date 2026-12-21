import React, { Suspense, lazy, useEffect, useLayoutEffect, useState } from 'react';
import type { PickerProps } from './EmojiPicker';
import { loadEmojiPickerModule } from './emojiSearch';

/**
 * Boot-light entry point for the emoji picker.
 *
 * EmojiPicker.tsx pulls in emoji-mart, its React wrapper and the full emoji
 * dataset, and runs emoji-mart's `init()` over that dataset when it loads.
 * Importing it statically put all of that on the startup critical path (see
 * emojiSearch.ts). This wrapper is what the composer imports instead: the
 * heavy module loads on first open, or — normally, long before anyone opens a
 * picker — from prefetchEmojiPicker (emojiSearch.ts) once the app is idle
 * after boot.
 *
 * Opening the picker before the prefetch has finished renders nothing for the
 * few milliseconds the local chunk takes to load; it then appears exactly as
 * before (it positions itself off-screen first and snaps into place anyway).
 */
const LazyPopover = lazy(loadEmojiPickerModule);

// ── One picker, kept alive between opens ────────────────────────────────────
// A fresh emoji-mart picker costs ~55 ms per open on a fast PC and 500+ ms at 4x CPU slowdown (harness/
// emoji-open-bench.mjs). <EmojiPickerHost/> (mounted once, in Dashboard) owns ONE picker. A call site's
// <EmojiPickerPopover/> only posts its props here while it is mounted (= open); the host shows the picker for
// them and hides it again on close, so a repeat open with the same emoji set is a show, not a rebuild.
// With no host mounted (harnesses, tests) the popover mounts in place exactly as before.
type Req = PickerProps | null;
let request: Req = null;
let lastRequest: PickerProps | null = null;
let hosts = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());

function postRequest(next: Req): void {
    if (next && request && shallowEqual(next, request)) return;
    request = next;
    if (next) lastRequest = next;
    notify();
}
function shallowEqual(a: PickerProps, b: PickerProps): boolean {
    const ka = Object.keys(a) as (keyof PickerProps)[];
    return ka.length === Object.keys(b).length && ka.every(k => a[k] === b[k]);
}

/** Mount once near the app root. Renders nothing until the first picker open, then keeps the picker mounted. */
export const EmojiPickerHost: React.FC = () => {
    const [, tick] = useState(0);
    useLayoutEffect(() => {
        hosts += 1;
        const l = () => tick(t => t + 1);
        listeners.add(l);
        return () => { hosts -= 1; listeners.delete(l); };
    }, []);
    const props = request ?? lastRequest;
    if (!props) return null;
    return (
        <Suspense fallback={null}>
            <LazyPopover {...props} active={request !== null} />
        </Suspense>
    );
};

const HostedPopover: React.FC<PickerProps> = (props) => {
    // Every render posts the latest props (the host de-duplicates); unmount = closed.
    useLayoutEffect(() => { postRequest(props); });
    useEffect(() => () => postRequest(null), []);
    return null;
};

const EmojiPickerPopover: React.FC<PickerProps> = (props) => hosts > 0
    ? <HostedPopover {...props} />
    : (
        <Suspense fallback={null}>
            <LazyPopover {...props} />
        </Suspense>
    );

export default EmojiPickerPopover;
