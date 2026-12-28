/**
 * The second window itself: asks the host for it, makes the empty page look like the app, and notices when it is gone.
 * React then draws into it with a portal (CallPopout.tsx). One at a time, for the whole app.
 *
 * Nothing is handed to the other window: it is a page of this same renderer (same origin, same process), and what is drawn
 * in it is drawn by this one. The host sees two things only: "may I open it" and "keep it on top".
 */
import { t } from '../../../i18n';
import { mirrorDocument, type DocumentMirror } from './documentMirror';
import { addViewWindow } from '../../../utils/viewWindows';
import type { CallPopoutBridge } from './popoutBridge';

export type { CallPopoutBridge, PopoutHostState } from './popoutBridge';

export interface PopoutView {
    window: Window;
    /** Grows when the page inside the window was replaced: the portal has to be made anew. */
    generation: number;
}

export interface PopoutWindow {
    open(): Promise<boolean>;
    close(): void;
    current(): PopoutView | null;
    subscribe(l: () => void): () => void;
}

/** Same ids as the app's own page, so the fullscreen view and its styles work there unchanged (index.css). */
export const POPOUT_ROOTS = ['call-popout-bar-root', 'call-fullscreen-root', 'call-fullscreen-controls-root', 'call-popout-cover-root'] as const;

const SETTLE_STEP_MS = 40;
const SETTLE_MAX_MS = 6_000;
const STYLES_MAX_MS = 4_000;
const WATCH_MS = 400;

const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const docOf = (w: Window): Document | null => { try { return w.closed ? null : w.document; } catch { return null; } };

/**
 * The page inside is there and stays there. Electron hands over the finished empty page at once. WebView2 answers
 * `window.open` with a window that has no page yet and swaps the page in when the host is ready, so the same page has to
 * be seen twice in a row, after the host has said that its window is up.
 */
async function settled(w: Window, up: () => boolean): Promise<Document | null> {
    let last: Document | null = null, same = 0;
    for (let t = 0; t < SETTLE_MAX_MS; t += SETTLE_STEP_MS) {
        const doc = docOf(w);
        if (!doc && w.closed) return null;
        if (doc && doc === last && up() && doc.body && doc.readyState === 'complete' && ++same >= 2) return doc;
        if (doc !== last) { last = doc; same = 0; }
        await wait(SETTLE_STEP_MS);
    }
    return null;
}

export function createPopoutWindow(
    bridge: CallPopoutBridge,
    openWindow: (url: string, name: string, features: string) => Window | null = (u, n, f) => window.open(u, n, f),
): PopoutWindow {
    let view: PopoutView | null = null;
    let win: Window | null = null;
    let page: Document | null = null;
    let mirror: DocumentMirror | null = null;
    let forget: (() => void) | null = null;
    let watch: ReturnType<typeof setInterval> | null = null;
    let offState: (() => void) | null = null;
    let busy = false;
    let run = 0;
    const listeners = new Set<() => void>();
    const say = () => { for (const l of [...listeners]) l(); };

    const dress = async (w: Window, doc: Document) => {
        // Never the conversation's name: other programs can read window titles. The strip inside shows it.
        doc.title = t('Cipherline call');
        const meta = doc.createElement('meta');
        meta.name = 'color-scheme'; meta.content = 'dark light';
        doc.head.append(meta);
        doc.body.replaceChildren(...POPOUT_ROOTS.map((id) => { const el = doc.createElement('div'); el.id = id; return el; }));
        doc.body.dataset.clView = 'call-popout';
        // A dropped file or link must never open here.
        for (const t of ['dragover', 'drop'] as const) doc.addEventListener(t, (e) => e.preventDefault());
        mirror?.stop();
        mirror = mirrorDocument(document, doc);
        page = doc;
        await Promise.race([mirror.ready, wait(STYLES_MAX_MS)]);
        return !w.closed;
    };

    const gone = () => {
        run++;
        if (watch) clearInterval(watch);
        mirror?.stop(); forget?.(); offState?.();
        watch = null; mirror = null; forget = null; offState = null; page = null; win = null;
        const had = view;
        view = null;
        if (had) say();
    };

    return {
        async open() {
            if (view || busy) return !!view;
            busy = true;
            const mine = ++run;
            let hostUp = false;
            const off = bridge.onState((s) => { hostUp = s.open; if (!s.open && view) gone(); });
            try {
                const name = await bridge.ticket().catch(() => null);
                if (!name || mine !== run) { off(); return false; }
                const w = openWindow('about:blank', name, 'popup');
                if (!w) { off(); return false; }
                // The name was for the host only.
                try { w.name = ''; } catch { /* no page in it yet */ }
                const doc = await settled(w, () => hostUp);
                if (!doc || mine !== run || !(await dress(w, doc)) || mine !== run) { off(); bridge.control('close'); try { w.close(); } catch { /* gone */ } return false; }
                win = w; offState = off;
                view = { window: w, generation: 1 };
                forget = addViewWindow(w);
                watch = setInterval(() => {
                    const now = docOf(w);
                    if (!now) return gone();
                    if (now === page || !view) return;
                    // The page was swapped under us. Its portal is dead: dress the new one and draw again.
                    page = now;
                    void dress(w, now).then((ok) => {
                        if (!ok || win !== w || !view) return;
                        forget?.(); forget = addViewWindow(w);
                        view = { window: w, generation: view.generation + 1 };
                        say();
                    });
                }, WATCH_MS);
                say();
                return true;
            } finally { busy = false; }
        },
        close() {
            const w = win;
            gone();
            bridge.control('close');
            try { w?.close(); } catch { /* the host closed it */ }
        },
        current: () => view,
        subscribe(l) { listeners.add(l); return () => { listeners.delete(l); }; },
    };
}
