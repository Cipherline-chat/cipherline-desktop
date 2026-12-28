/**
 * Is this app's board really on screen (contract §9.3)? Then the call's sound track stays ready, idle or not.
 * `document.hidden` alone does not say: the window runs with backgroundThrottling off, so a minimised or tray-hidden
 * window is only told about by the main process.
 */
import { isWindowAway } from '../../utils/idleMotion';

type Bridge = Partial<Record<'onWindowMinimize' | 'onWindowHide' | 'onWindowFocus', (cb: () => void) => (() => void)>>;

export interface BoardUseDeps {
    doc: {
        hidden: boolean;
        addEventListener(type: string, fn: () => void): void;
        removeEventListener(type: string, fn: () => void): void;
    };
    /** The preload bridge; absent in a browser. */
    api?: Bridge;
    use: () => void;
    rest: () => void;
    /** Minimised or in the tray already when the watch starts. */
    away?: () => boolean;
}

/** Call while the app is on screen at full size. Returns the unsubscribe. */
export function watchBoardUse(d: BoardUseDeps): () => void {
    let away = (d.away ?? isWindowAway)();
    const sync = () => { if (away || d.doc.hidden) d.rest(); else d.use(); };
    const gone = () => { away = true; sync(); };
    const back = () => { away = false; sync(); };
    d.doc.addEventListener('visibilitychange', sync);
    const offs = [d.api?.onWindowMinimize?.(gone), d.api?.onWindowHide?.(gone), d.api?.onWindowFocus?.(back)];
    sync();
    return () => {
        d.doc.removeEventListener('visibilitychange', sync);
        for (const off of offs) off?.();
    };
}
