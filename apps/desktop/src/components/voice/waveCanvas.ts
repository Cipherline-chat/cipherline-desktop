/**
 * Canvas helpers for the voice-note waveforms (player + live recording bar):
 * devicePixelRatio-aware sizing and rounded bars. Colours come from the active
 * theme's palette (theme/engine.ts themeColor) at draw time, so every theme
 * (and Light) draws correctly.
 */

/** Size the backing store for the element's CSS box at the current DPR; returns the 2D context in CSS px units. */
export function fitCanvas(canvas: HTMLCanvasElement, cssW: number, cssH: number): CanvasRenderingContext2D | null {
    const dpr = Math.max(1, Math.min(4, window.devicePixelRatio || 1));
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    return ctx;
}

/** One rounded bar, vertically centred. */
export function bar(ctx: CanvasRenderingContext2D, x: number, w: number, h: number, boxH: number): void {
    const y = (boxH - h) / 2;
    const r = Math.min(w / 2, h / 2);
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);
    ctx.fill();
}

/** How many bars of `barW` + `gap` fit in `width`. */
export function barsThatFit(width: number, barW: number, gap: number): number {
    if (!(width > 0)) return 0;
    return Math.max(1, Math.floor((width + gap) / (barW + gap)));
}
