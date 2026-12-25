/**
 * Is somebody using this app? (contract §9.3). The frame is cross-origin, so the host takes what it can see: the pointer
 * coming onto or leaving the frame, the frame getting the focus, the presses and keys the main process reports, and the
 * window being shown or hidden.
 */
export interface BoardUseDeps {
    frame: HTMLElement;
    doc: {
        hidden: boolean;
        activeElement: Element | null;
        elementFromPoint?: (x: number, y: number) => Element | null;
        addEventListener(type: string, fn: () => void): void;
        removeEventListener(type: string, fn: () => void): void;
    };
    /** Focus moving into a frame shows as the host window's blur. */
    win: { addEventListener(type: string, fn: () => void): void; removeEventListener(type: string, fn: () => void): void };
    pointerDown?: (cb: (p: { x: number; y: number }) => void) => () => void;
    frameKey?: (cb: () => void) => () => void;
    use: () => void;
    rest: () => void;
}

/** Call while the app is on screen at full size. Returns the unsubscribe. */
export function watchBoardUse(d: BoardUseDeps): () => void {
    const use = () => { if (!d.doc.hidden) d.use(); };
    const focused = () => { if (d.doc.activeElement === d.frame) use(); };
    const shown = () => { if (d.doc.hidden) d.rest(); else d.use(); };
    const frameEvents = ['mouseenter', 'mouseleave', 'focus'] as const;
    for (const e of frameEvents) d.frame.addEventListener(e, use);
    d.win.addEventListener('blur', focused);
    d.doc.addEventListener('visibilitychange', shown);
    const offPointer = d.pointerDown?.(p => { if (d.doc.elementFromPoint?.(p.x, p.y) === d.frame) use(); });
    const offKey = d.frameKey?.(focused);
    shown();
    return () => {
        for (const e of frameEvents) d.frame.removeEventListener(e, use);
        d.win.removeEventListener('blur', focused);
        d.doc.removeEventListener('visibilitychange', shown);
        offPointer?.();
        offKey?.();
    };
}
