/**
 * A mouse press reaches the main process in window DIPs; the renderer's `elementFromPoint` wants CSS px. They differ by the
 * page zoom (Settings, Accessibility, Size). This is the divisor, 1 when the zoom cannot be read or is nonsense.
 */
export function pressZoom(wc: { getZoomFactor(): number }): number {
    try { const z = wc.getZoomFactor(); return Number.isFinite(z) && z > 0.1 ? z : 1; } catch { return 1; }
}
