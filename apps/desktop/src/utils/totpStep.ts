/** The API's machine-readable `error` for a genuine authenticator code whose 30 s step was already spent (sign-in, an approval, an earlier gate).
 *  Mirrors `TOTP_CODE_ALREADY_USED` in `apps/api/src/auth/two-factor.service.ts`. */
export const TOTP_CODE_ALREADY_USED = 'totp_code_already_used';

export const TOTP_STEP_SECONDS = 30;

/** Whole seconds until the authenticator app shows its next code (1..30), from THIS device's clock. A hint only: the server decides what is accepted,
 *  and a device clock a little off just makes the hint a little off. */
export function secondsUntilNextTotpStep(nowMs: number = Date.now()): number {
    const into = Math.floor(nowMs / 1000) % TOTP_STEP_SECONDS;
    return TOTP_STEP_SECONDS - into;
}

/** What the person typed, ready for the server: an authenticator app SHOWS "123 456"; only six bare digits are a TOTP code. A backup code keeps its dashes. */
export function normaliseTotpInput(raw: string): string {
    // eslint-disable-next-line no-misleading-character-class
    const compact = raw.replace(/[\s​-‍⁠﻿]+/g, '');
    return /^\d{3}-\d{3}$/.test(compact) ? compact.replace('-', '') : compact;
}
