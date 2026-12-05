/**
 * update-quit — "quitting for an update" as one explicit, sticky fact, plus the
 * rule for when an install may start at all.
 *
 * Why (tester, macOS 2026-12-03: "pressing the update button minimizes the app
 * but does not install; closing it entirely then installs"): on macOS
 * Squirrel.Mac only applies an update when the process really quits, and
 * `quitAndInstall` works by closing every window first. Anything that keeps
 * the process or a window alive — a `close` handler that hides to the tray, a
 * "really quit?" confirmation, a quit that was never allowed to complete — and
 * the app just looks minimized. Two guards:
 *   1. `UpdateQuitGate`: set the moment an install is handed over, read by
 *      every close/hide/confirm path, cleared only when the install fails. It
 *      does not depend on the generic isQuitting flag, which other code resets.
 *   2. `canStartInstall`: never hide the window and call quitAndInstall unless
 *      the download finished. electron-updater's MacUpdater otherwise just
 *      queues a listener and waits, with the window already hidden.
 *
 * No `electron` import: unit-testable (update-quit.test.ts).
 */

export class UpdateQuitGate {
    private on = false;
    /** An update install owns the next quit: no close handler may veto it. */
    get active(): boolean { return this.on; }
    begin(): void { this.on = true; }
    /** The installer could not start: back to a normal session. */
    cancel(): void { this.on = false; }
}

/** Only a finished download may be installed (phase 'ready' in updater-state.ts). */
export function canStartInstall(phase: string): boolean {
    return phase === 'ready';
}

/**
 * Should a window `close` be vetoed (hide to tray / ask first)? Never while an
 * update install owns the quit or the app is quitting for any reason.
 */
export function closeMayBeVetoed(o: { updateQuitActive: boolean; isQuitting: boolean }): boolean {
    return !o.updateQuitActive && !o.isQuitting;
}
