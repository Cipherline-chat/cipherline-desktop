/**
 * How the HOST learns that the member acted in an app's frame (contract §4.6, §6.2, M6/M10). The frame is a cross-origin
 * iframe, so its events never reach this document and nothing the app posts is trusted.
 *
 * What the MAIN process saw comes first:
 *  - a mouse press (`pointerDown`, window coordinates) while this frame is the topmost element at that point;
 *  - Enter or Space that counted as a press (`pressKey`, the rule is in electron/miniapps/member-input.ts) while this
 *    frame holds the keyboard.
 *
 * The fallback, for input the host cannot see (a touch tap), is what this document can observe:
 *  - window blur while this frame holds focus: focus moved from the host into the frame;
 *  - with the pointer over the frame (mouseenter / mouseleave on the iframe element), `document.activeElement` flipping to
 *    the frame or `navigator.userActivation.isActive` rising. Polled every 50 ms only while the pointer is inside;
 *  - a trusted `pointerdown` that targets the frame element itself (some embedders deliver one).
 * An app can bring these about for a few seconds after real input (it can move focus then), so the fallback is ignored
 * right after anything the host did see: a press it already counted, a key in an app (`frameKey`: typing must not turn
 * into a click), or Cipherline's own key or press (focus that follows one is Cipherline's doing, e.g. Tab, or a dialog
 * closing).
 *
 * A quick click's request can get here before the press does (the main process's message, or the next poll). So before a
 * request that needs a click is refused, the router asks to look again (`settle`): the same signals, sampled at once and
 * once more a moment later. Nothing new counts as a press.
 */
export interface ActivationWatchDeps {
    frame: HTMLElement;
    /** The host document (its `activeElement` is compared with the frame). */
    doc: {
        activeElement: Element | null;
        elementFromPoint?: (x: number, y: number) => Element | null;
        hasFocus?: () => boolean;
        addEventListener?: (type: string, fn: (e: Event) => void, capture?: boolean) => void;
        removeEventListener?: (type: string, fn: (e: Event) => void, capture?: boolean) => void;
    };
    /** Subscribe to the main process's mouse presses (`electronAPI.miniapps.onPointerDown`); returns the unsubscribe. */
    pointerDown?: (cb: (p: { x: number; y: number }) => void) => () => void;
    /** Subscribe to the Enter and Space presses the main process counted (`electronAPI.miniapps.onPressKey`). */
    pressKey?: (cb: () => void) => () => void;
    /** Subscribe to "a key went to an app's frame" (`electronAPI.miniapps.onFrameKey`). */
    frameKey?: (cb: () => void) => () => void;
    nav?: { userActivation?: { isActive: boolean } };
    /** When the host itself moved the keyboard into the frame (`keyboardHandover.ts`): not a click. */
    handedOverAt?: () => number;
    note: (nowMs: number) => void;
    now?: () => number;
    pollMs?: number;
}

/** Longer than Chromium's few seconds of user activation, in which an app may move focus by itself. */
const QUIET_AFTER_SEEN_INPUT_MS = 6000;
/** Long enough for the focus change that Cipherline's own key or press causes. */
const QUIET_AFTER_OWN_INPUT_MS = 500;
/** How long a press the host saw may take to arrive behind the app's request. */
export const PRESS_SETTLE_MS = 150;

export type ActivationWatch = (() => void) & {
    /** Samples what the host can see now, and again after `PRESS_SETTLE_MS`. */
    settle(): Promise<void>;
};

export function watchActivation(d: ActivationWatchDeps): ActivationWatch {
    const now = d.now ?? (() => Date.now());
    let inside = false;
    let prevActive = false;
    let prevFocused = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    let quietUntil = 0;
    let ownConfirmAt = -Infinity; // Enter or Space that went to Cipherline itself
    let ownKeyAt = -Infinity;
    const quiet = (ms: number) => { quietUntil = Math.max(quietUntil, now() + ms); };
    const fallback = () => { if (now() >= quietUntil && now() - (d.handedOverAt?.() ?? -Infinity) >= QUIET_AFTER_OWN_INPUT_MS) d.note(now()); };
    const sample = () => ({ active: d.nav?.userActivation?.isActive === true, focused: d.doc.activeElement === d.frame });
    const tick = () => {
        if (!inside) return;
        const s = sample();
        if ((s.active && !prevActive) || (s.focused && !prevFocused)) fallback();
        prevActive = s.active; prevFocused = s.focused;
    };
    const onEnter = () => {
        inside = true;
        const s = sample(); // what was already true on entry is not a click
        prevActive = s.active; prevFocused = s.focused;
        timer ??= setInterval(tick, d.pollMs ?? 50);
    };
    const onLeave = () => {
        inside = false;
        if (timer) { clearInterval(timer); timer = null; }
    };
    const onPointerDown = (e: Event) => { if (e.isTrusted && e.target === d.frame) d.note(now()); };
    // `hasFocus` is false when the whole window lost focus (Alt+Tab with the frame focused), which is not a click.
    const onBlur = () => { if (d.doc.activeElement === d.frame && d.doc.hasFocus?.() !== false) fallback(); };
    // Events of this document only: what happens inside a frame never gets here.
    const onOwnKey = (e: Event) => {
        if (!e.isTrusted) return;
        quiet(QUIET_AFTER_OWN_INPUT_MS);
        ownKeyAt = now();
        const k = (e as KeyboardEvent).key;
        if (k === 'Enter' || k === ' ') ownConfirmAt = now();
    };
    const onOwnPress = (e: Event) => { if (e.isTrusted && e.target !== d.frame) quiet(QUIET_AFTER_OWN_INPUT_MS); };
    d.doc.addEventListener?.('keydown', onOwnKey, true);
    d.doc.addEventListener?.('pointerdown', onOwnPress, true);

    const unsubPointer = d.pointerDown?.((p) => {
        if (d.doc.elementFromPoint?.(p.x, p.y) !== d.frame) return;
        d.note(now()); quiet(QUIET_AFTER_SEEN_INPUT_MS);
    });
    const unsubKey = d.pressKey?.(() => {
        // Next cannot tell which web view a key went to, so a key this document saw itself is not the app's.
        if (d.doc.activeElement !== d.frame || now() - ownConfirmAt < QUIET_AFTER_OWN_INPUT_MS) return;
        d.note(now()); quiet(QUIET_AFTER_SEEN_INPUT_MS);
    });
    const unsubFrameKey = d.frameKey?.(() => {
        // Next reports every key in the window: one this document has just seen, with the keyboard outside the frame, was
        // not the app's.
        if (d.doc.activeElement !== d.frame && now() - ownKeyAt < QUIET_AFTER_OWN_INPUT_MS) return;
        quiet(QUIET_AFTER_SEEN_INPUT_MS);
    });

    d.frame.addEventListener('mouseenter', onEnter);
    d.frame.addEventListener('mouseleave', onLeave);
    d.frame.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onBlur);
    const settle = async () => {
        tick();
        await new Promise<void>((done) => setTimeout(done, PRESS_SETTLE_MS));
        tick();
    };
    return Object.assign(() => {
        onLeave();
        unsubPointer?.();
        unsubKey?.();
        unsubFrameKey?.();
        d.doc.removeEventListener?.('keydown', onOwnKey, true);
        d.doc.removeEventListener?.('pointerdown', onOwnPress, true);
        d.frame.removeEventListener('mouseenter', onEnter);
        d.frame.removeEventListener('mouseleave', onLeave);
        d.frame.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('blur', onBlur);
    }, { settle });
}
