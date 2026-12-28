/**
 * Whose keyboard it is (contract §4.6): an app must never end up with what the member types into Cipherline. The frame
 * refuses `focus()` (APP_FRAME_ALLOW, with Chromium's BlockingFocusWithoutUserActivation switched on by the host), but
 * Chromium still allows it for a few seconds after real input in that frame. So when the keyboard leaves one of
 * Cipherline's text fields for this app and the member did not move it, it goes back; an app that keeps taking it is
 * closed. The hand-back happens a moment later on purpose: calling `focus()` inside the blur handler moves the
 * document's idea of focus but not the browser's, and the keys keep going to the app.
 */

/**
 * The frame's `allow` attribute. One thing is granted, keeping the screen awake (a game, a recipe, a timer); the rest are
 * refusals. Controllers reach an app through the host (§42).
 */
export const APP_FRAME_ALLOW = "focus-without-user-activation 'none'; gamepad 'none'; screen-wake-lock";

/** The member's own press reaches this window from the main process, which may be a little behind the focus change. */
const DECIDE_AFTER_MS = 100;
const MOVED_WITHIN_MS = 500;
const TYPING_WITHIN_MS = 3000;
const GRABS_WITHIN_MS = 5000;
const GRABS_BEFORE_CLOSING = 3;

const TEXT_INPUTS = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number']);

/** A thing the member writes into. */
export function isTextEntry(el: unknown): boolean {
    const e = el as { tagName?: string; type?: string; isContentEditable?: boolean } | null;
    if (!e || typeof e.tagName !== 'string') return false;
    if (e.tagName === 'TEXTAREA' || e.isContentEditable === true) return true;
    return e.tagName === 'INPUT' && TEXT_INPUTS.has((e.type ?? '').toLowerCase());
}

type Listen = (type: string, fn: (e: Event) => void, capture?: boolean) => void;

export interface KeyboardGuardDeps {
    frame: HTMLElement;
    doc: { activeElement: Element | null; elementFromPoint?: (x: number, y: number) => Element | null; addEventListener: Listen; removeEventListener: Listen };
    win: { addEventListener: Listen; removeEventListener: Listen };
    /** The main process's mouse presses (`electronAPI.miniapps.onPointerDown`). */
    pointerDown?: (cb: (p: { x: number; y: number }) => void) => () => void;
    /** A touch screen: the host cannot see a tap on the app, so it only acts while the member is typing. */
    touch?: boolean;
    /** The app kept taking the keyboard. */
    close: () => void;
    now?: () => number;
}

export function guardKeyboard(d: KeyboardGuardDeps): () => void {
    const now = d.now ?? (() => Date.now());
    let field: HTMLElement | null = isTextEntry(d.doc.activeElement) ? d.doc.activeElement as HTMLElement : null;
    let movedAt = -Infinity; // a press on the app, or a key of Cipherline's that moves focus
    let typedAt = -Infinity;
    let grabs: number[] = [];
    const timers = new Set<ReturnType<typeof setTimeout>>();

    const onFocusIn = (e: Event) => { field = isTextEntry(e.target) ? e.target as HTMLElement : null; };
    const onKey = (e: Event) => {
        if (!e.isTrusted) return;
        typedAt = now();
        // Tab only. Enter is how a message is sent: an app grabbing right after it is still grabbing, and a field that
        // Enter or Escape did close is gone by the time this is decided.
        if ((e as KeyboardEvent).key === 'Tab') movedAt = now();
    };
    const onBlur = () => {
        const target = field;
        if (!target || d.doc.activeElement !== d.frame) return;
        const at = now();
        const timer = setTimeout(() => {
            timers.delete(timer);
            if (movedAt >= at - MOVED_WITHIN_MS || d.doc.activeElement !== d.frame || !target.isConnected) return;
            if (d.touch && at - typedAt > TYPING_WITHIN_MS) return;
            grabs = grabs.filter((t) => at - t < GRABS_WITHIN_MS).concat(at);
            if (grabs.length >= GRABS_BEFORE_CLOSING) {
                d.close();
                // Once the frame is gone nothing holds the keyboard; give it back then, not only now.
                setTimeout(() => { if (target.isConnected) target.focus({ preventScroll: true }); }, DECIDE_AFTER_MS);
            }
            target.focus({ preventScroll: true });
        }, DECIDE_AFTER_MS);
        timers.add(timer);
    };

    const unsubPointer = d.pointerDown?.((p) => { if (d.doc.elementFromPoint?.(p.x, p.y) === d.frame) movedAt = now(); });
    d.doc.addEventListener('focusin', onFocusIn, true);
    d.doc.addEventListener('keydown', onKey, true);
    d.win.addEventListener('blur', onBlur);
    return () => {
        unsubPointer?.();
        for (const t of timers) clearTimeout(t);
        d.doc.removeEventListener('focusin', onFocusIn, true);
        d.doc.removeEventListener('keydown', onKey, true);
        d.win.removeEventListener('blur', onBlur);
    };
}
