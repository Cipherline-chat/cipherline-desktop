/**
 * Cipherline's side for the keyboard test: a message box, a button, and one app frame watched by the REAL modules, wired
 * as AppFrame.tsx wires them. `?broken` removes the checks of contract §4.6 (and counts every Enter or Space), to show
 * that the test catches their absence.
 */
import { watchActivation } from '../../../src/miniapps/bridge/activationWatch';
import { APP_FRAME_ALLOW, guardKeyboard } from '../../../src/miniapps/bridge/keyboardGuard';
import { ActivationTracker } from '../../../src/miniapps/bridge/limits';

type Sub<T> = (cb: (x: T) => void) => () => void;
declare const signals: { onPointerDown: Sub<{ x: number; y: number }>; onPressKey: Sub<void>; onFrameKey: Sub<void> };

const broken = location.search.includes('broken');
const at = (el: HTMLElement, left: number, top: number, width: number, height: number) => {
    Object.assign(el.style, { position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, border: '0' });
    return el;
};
const composer = at(document.createElement('textarea'), 10, 10, 300, 30) as HTMLTextAreaElement;
const button = at(document.createElement('button'), 330, 10, 80, 36);
button.textContent = 'host';
document.body.style.margin = '0';
document.body.append(composer, button);

let stops: (() => void)[] = [];
let wrap: HTMLElement | null = null;
let tracker = new ActivationTracker();
let closed = false;
let typedInApp = '';
let n = 0;
window.addEventListener('message', (e) => { const k = (e.data as { typed?: unknown } | null)?.typed; if (typeof k === 'string') typedInApp += k; });

const T = {
    mount(): void {
        for (const stop of stops) stop();
        wrap?.remove();
        tracker = new ActivationTracker(); closed = false; typedInApp = ''; composer.value = '';
        wrap = at(document.createElement('div'), 10, 80, 600, 400);
        wrap.tabIndex = -1;
        const frame = at(document.createElement('iframe'), 0, 0, 600, 400) as HTMLIFrameElement;
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.setAttribute('allow', broken ? '' : APP_FRAME_ALLOW);
        frame.src = `clapp://keyboard/index.html?${n += 1}`;
        wrap.appendChild(frame);
        document.body.appendChild(wrap);
        const onLeave = () => { if (document.activeElement === frame) wrap?.focus({ preventScroll: true }); };
        frame.addEventListener('mouseleave', onLeave);
        // As before §4.6, the watcher does not listen to Cipherline's own keys and presses either.
        const doc = broken ? { get activeElement() { return document.activeElement; }, elementFromPoint: (x: number, y: number) => document.elementFromPoint(x, y) } : document;
        stops = [watchActivation({ frame, doc, nav: navigator, pointerDown: signals.onPointerDown, pressKey: signals.onPressKey, frameKey: broken ? undefined : signals.onFrameKey, note: (t) => tracker.note(t) })];
        if (!broken) stops.push(guardKeyboard({ frame, doc: document, win: window, pointerDown: signals.onPointerDown, close: () => { closed = true; frame.remove(); } }));
    },
    /** What a request that needs a click would find now; a click is used up (router.ts). */
    open(): boolean {
        const ok = tracker.within(Date.now(), 5000);
        if (ok) tracker.consume();
        return ok;
    },
    state: () => ({ composer: composer.value, typedInApp, closed }),
};
(window as unknown as { T: typeof T }).T = T;
