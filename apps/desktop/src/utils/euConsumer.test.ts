import { describe, expect, it } from 'vitest';
// Imported by path, not '@cipherline/shared': that alias resolves to the main
// checkout's built dist/, which does not have this module until it is built.
import {
    EU_MEMBER_STATES,
    WITHDRAWAL_DISCLOSURE_VERSION,
    WITHDRAWAL_RIGHT_COUNTRIES,
    priceDisplayIncludesTax,
    proportionateRefundMinor,
    withdrawalConsentPayload,
    withdrawalDeadline,
    withdrawalDisclosure,
    withdrawalRightApplies,
    withinWithdrawalPeriod,
} from '../../../../packages/shared/eu-consumer';

describe('withdrawalRightApplies', () => {
    it('covers all 27 EU states, the EEA three and the UK', () => {
        expect(EU_MEMBER_STATES).toHaveLength(27);
        expect(new Set(WITHDRAWAL_RIGHT_COUNTRIES).size).toBe(31);
        for (const c of ['DE', 'FR', 'IE', 'GR', 'NO', 'IS', 'LI', 'GB']) expect(withdrawalRightApplies(c)).toBe(true);
    });
    it('accepts lower case and the UK alias', () => {
        expect(withdrawalRightApplies('de')).toBe(true);
        expect(withdrawalRightApplies(' uk ')).toBe(true);
    });
    it('is false for non-EEA, unknown and malformed input', () => {
        for (const c of ['US', 'CH', 'CA', 'EL', 'XX', '', 'DEU', null, undefined]) expect(withdrawalRightApplies(c)).toBe(false);
    });
});

describe('priceDisplayIncludesTax', () => {
    it('includes the EEA/UK plus CH/AU/NZ/JP, not the US or CA', () => {
        for (const c of ['DE', 'GB', 'NO', 'CH', 'AU', 'NZ', 'JP']) expect(priceDisplayIncludesTax(c)).toBe(true);
        for (const c of ['US', 'CA', null]) expect(priceDisplayIncludesTax(c)).toBe(false);
    });
});

describe('withdrawalDisclosure', () => {
    it('is stable text tied to its version (bump the version if this snapshot changes)', () => {
        const d = withdrawalDisclosure();
        expect(d.version).toBe(WITHDRAWAL_DISCLOSURE_VERSION);
        expect(WITHDRAWAL_DISCLOSURE_VERSION).toBe('wd-2026-12-01');
        expect(d.text).toBe([d.heading, d.body, d.consentLabel].join('\n'));
        expect(d.text).toMatchInlineSnapshot(`
          "Your right to withdraw
          You can withdraw from this subscription within 14 days of subscribing, without giving a reason, using "Withdraw from contract here" at cipherline.chat/account or by telling us at hello@cipherline.chat. Because Pro starts as soon as you pay, if you withdraw you pay only for the days you used, and we refund the rest within 14 days to your original payment method.
          I ask for Cipherline Pro to start immediately, during the 14-day withdrawal period, and I understand that if I withdraw I will pay for the days I have used."
        `);
    });
    it('payload carries the current version and literal true', () => {
        expect(withdrawalConsentPayload()).toEqual({ accepted: true, disclosure_version: WITHDRAWAL_DISCLOSURE_VERSION });
    });
});

describe('withdrawal period', () => {
    const start = new Date('2026-12-01T22:30:00Z');
    it('ends at the end of the 14th day after the day of conclusion (UTC)', () => {
        expect(withdrawalDeadline(start).toISOString()).toBe('2026-12-15T23:59:59.999Z');
    });
    it('boundaries', () => {
        expect(withinWithdrawalPeriod(start, new Date('2026-12-01T22:29:59Z'))).toBe(false);
        expect(withinWithdrawalPeriod(start, start)).toBe(true);
        expect(withinWithdrawalPeriod(start, new Date('2026-12-15T23:59:59.999Z'))).toBe(true);
        expect(withinWithdrawalPeriod(start, new Date('2026-12-16T00:00:00Z'))).toBe(false);
    });
});

describe('proportionateRefundMinor', () => {
    const periodStart = new Date('2026-12-01T00:00:00Z');
    const periodEnd = new Date('2026-12-31T00:00:00Z'); // 30 days
    const at = (iso: string) => proportionateRefundMinor({ amountPaidMinor: 499, periodStart, periodEnd, withdrawnAt: new Date(iso) });
    it('full refund at or before the start, none at or after the end', () => {
        expect(at('2026-11-30T00:00:00Z')).toBe(499);
        expect(at('2026-12-01T00:00:00Z')).toBe(499);
        expect(at('2026-12-31T00:00:00Z')).toBe(0);
        expect(at('2027-01-05T00:00:00Z')).toBe(0);
    });
    it('pro-rata, rounding the charge down (in the consumer\'s favour)', () => {
        // 3 of 30 days used: charge floor(49.9) = 49, refund 450.
        expect(at('2026-12-04T00:00:00Z')).toBe(450);
        // 15 of 30: charge floor(249.5) = 249, refund 250.
        expect(at('2026-12-16T00:00:00Z')).toBe(250);
    });
    it('yearly plan, 10 days in', () => {
        expect(proportionateRefundMinor({
            amountPaidMinor: 4999,
            periodStart: new Date('2026-01-01T00:00:00Z'),
            periodEnd: new Date('2027-01-01T00:00:00Z'),
            withdrawnAt: new Date('2026-01-11T00:00:00Z'),
        })).toBe(4999 - Math.floor((4999 * 10) / 365));
    });
    it('degenerate input refunds everything rather than nothing', () => {
        expect(proportionateRefundMinor({ amountPaidMinor: 499, periodStart, periodEnd: periodStart, withdrawnAt: periodEnd })).toBe(499);
        expect(proportionateRefundMinor({ amountPaidMinor: 499, periodStart, periodEnd, withdrawnAt: new Date('bad') })).toBe(499);
        expect(proportionateRefundMinor({ amountPaidMinor: -5, periodStart, periodEnd, withdrawnAt: periodEnd })).toBe(0);
    });
});
