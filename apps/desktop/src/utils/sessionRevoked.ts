import { msg, tDynamic } from '../i18n';
/**
 * What to tell someone whose live connection the server closed with
 * WS_CLOSE_SESSION_REVOKED (4403).
 *
 * The gateway sends exactly two close reasons on that code:
 *   'Account disabled' - the account itself is blocked (admin disable, ban,
 *                        deletion). Signing in again will not work.
 *   'Session revoked'  - this session ended but the account is fine: a password
 *                        change or "sign out everywhere" on another device, a
 *                        revoked device, or a support/admin sign-out.
 *
 * The second case must not name a cause it cannot know. It used to say "Your
 * password was changed on another device", and a support sign-out was sent as
 * 'Account disabled', so a user in good standing was told their account was
 * disabled (2026-11-25).
 */
export const ACCOUNT_DISABLED_CLOSE_REASON = 'Account disabled';

export const ACCOUNT_DISABLED_MESSAGE = msg('Your account has been disabled. Please contact support.');
export const SIGNED_OUT_MESSAGE = msg('You were signed out. Please sign in again.');

export function sessionRevokedMessage(closeReason: string | undefined | null): string {
    return closeReason === ACCOUNT_DISABLED_CLOSE_REASON ? tDynamic(ACCOUNT_DISABLED_MESSAGE) : tDynamic(SIGNED_OUT_MESSAGE);
}
