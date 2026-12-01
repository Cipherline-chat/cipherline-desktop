import { describe, expect, it } from 'vitest';
import { ACCOUNT_DISABLED_MESSAGE, SIGNED_OUT_MESSAGE, sessionRevokedMessage } from './sessionRevoked';

describe('sessionRevokedMessage', () => {
    it('says disabled only for the gateway\'s exact disabled reason', () => {
        expect(sessionRevokedMessage('Account disabled')).toBe(ACCOUNT_DISABLED_MESSAGE);
    });

    it('treats a revoked session as a plain sign-out, not a disable', () => {
        expect(sessionRevokedMessage('Session revoked')).toBe(SIGNED_OUT_MESSAGE);
    });

    it('never guesses a cause for an unknown or missing reason', () => {
        for (const r of ['', undefined, null, 'account disabled', 'Account disabled ', 'something new']) {
            expect(sessionRevokedMessage(r)).toBe(SIGNED_OUT_MESSAGE);
        }
        expect(SIGNED_OUT_MESSAGE).not.toMatch(/password|disabled/i);
    });
});
