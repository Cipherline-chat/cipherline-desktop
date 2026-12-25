/**
 * No celebration pop-ups while the first-run setup is on screen, or right after
 * it: an achievement earned by signing up can wait until the person has had a
 * look around. The setup gate holds; achievement toasts and the level-up
 * celebration ask before showing.
 */

/** How long the app stays quiet after the setup closes. */
export const SETUP_QUIET_AFTER_MS = 2 * 60_000;

let holds = 0;
let quietUntil = 0;

/** The setup is up until the returned release is called (idempotent). */
export function holdForSetup(): () => void {
    holds++;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        holds = Math.max(0, holds - 1);
        if (holds === 0) quietUntil = Date.now() + SETUP_QUIET_AFTER_MS;
    };
}

/** 0 = a pop-up may show now; otherwise how long to wait before asking again. */
export function setupQuietMs(now: number = Date.now()): number {
    if (holds > 0) return 5_000;
    return Math.max(0, quietUntil - now);
}

/** Tests only. */
export function __resetSetupQuietForTests(): void { holds = 0; quietUntil = 0; }
