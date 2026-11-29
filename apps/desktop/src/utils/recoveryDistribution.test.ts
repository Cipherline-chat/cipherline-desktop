import { describe, it, expect } from 'vitest';
import { recoveryEpochs, pinnedRecoveryRecipients, decideRecoveryMint } from './recoveryDistribution';

const r = (user_id: string, device_id: string, identity_pub_b64: string) => ({ user_id, device_id, identity_pub_b64, spk_pub_b64: 's', sig_b64: 'g' });

describe('C-07 recovery distribution guard', () => {
    it('sends only the locally minted epoch, never older held epochs', () => {
        expect(recoveryEpochs(7)).toEqual([7]);
        expect(recoveryEpochs(0)).toEqual([]);
        expect(recoveryEpochs(NaN)).toEqual([]);
    });

    it('keeps only devices pinned with exactly the listed key', () => {
        const pins: Record<string, string> = { 'u1/d1': 'K1', 'u2/d2': 'OLD' };
        const out = pinnedRecoveryRecipients(
            [r('u1', 'd1', 'K1'), r('u2', 'd2', 'NEW'), r('u3', 'd3', 'K3')],
            (u, d) => pins[`${u}/${d}`] ?? null,
        );
        expect(out.map(x => x.device_id)).toEqual(['d1']); // d2 key differs, d3 never pinned
    });

    it('an unreadable pin store fails closed (nothing is pushed)', () => {
        expect(pinnedRecoveryRecipients([r('u1', 'd1', 'K1')], () => { throw new Error('locked'); })).toEqual([]);
    });
});

describe('decideRecoveryMint — the delivery plan comes before the mint', () => {
    const r = (user_id: string, device_id: string, identity_pub_b64: string) => ({ user_id, device_id, identity_pub_b64 });
    const pins: Record<string, string> = { 'u1/d1': 'K1' };
    const pinned = (u: string, d: string) => pins[`${u}/${d}`] ?? null;

    it('2026-11-19 shape: others listed, none pinned -> no mint (would leave the minter as the only holder)', () => {
        expect(decideRecoveryMint([r('u2', 'd2', 'K2'), r('u3', 'd3', 'K3')], pinned)).toEqual({ mint: false, why: 'no_pinned_recipient' });
    });

    it('a listed key that differs from the pin does not count as pinned', () => {
        expect(decideRecoveryMint([r('u1', 'd1', 'CHANGED')], pinned)).toEqual({ mint: false, why: 'no_pinned_recipient' });
    });

    it('at least one pinned recipient -> mint, and push only to the pinned', () => {
        const d = decideRecoveryMint([r('u1', 'd1', 'K1'), r('u2', 'd2', 'K2')], pinned);
        expect(d).toEqual({ mint: true, recipients: [r('u1', 'd1', 'K1')] });
    });

    it('alone in the channel (nobody else listed) -> mint with nobody to push to', () => {
        expect(decideRecoveryMint([], pinned)).toEqual({ mint: true, recipients: [] });
    });

    it('recipient list could not be read -> no mint', () => {
        expect(decideRecoveryMint(null, pinned)).toEqual({ mint: false, why: 'recipients_unknown' });
        expect(decideRecoveryMint(undefined, pinned)).toEqual({ mint: false, why: 'recipients_unknown' });
    });

    it('a throwing pin store fails closed (no mint)', () => {
        expect(decideRecoveryMint([r('u1', 'd1', 'K1')], () => { throw new Error('locked'); })).toEqual({ mint: false, why: 'no_pinned_recipient' });
    });
});
