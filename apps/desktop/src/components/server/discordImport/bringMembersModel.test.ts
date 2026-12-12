import { describe, expect, it } from 'vitest';
import { bringMembersAnnouncement, joinedLine, pickLastingInvite, type BringInvite } from './bringMembersModel';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const inv = (o: Partial<BringInvite>): BringInvite => ({ code: 'abc', created_at: '2026-12-01T00:00:00Z', expires_at: null, max_uses: null, uses: 0, ...o });

describe('pickLastingInvite', () => {
    it('takes the newest never-expiring, uncapped invite', () => {
        const rows = [inv({ code: 'old' }), inv({ code: 'new', created_at: '2026-12-09T00:00:00Z' })];
        expect(pickLastingInvite(rows, NOW)?.code).toBe('new');
    });
    it('skips links that expire or have a use cap, even unused ones', () => {
        const rows = [
            inv({ code: 'week', created_at: '2026-12-09T00:00:00Z', expires_at: '2026-12-16T00:00:00Z' }),
            inv({ code: 'capped', created_at: '2026-12-09T00:00:00Z', max_uses: 50 }),
        ];
        expect(pickLastingInvite(rows, NOW)).toBeNull();
    });
    it('returns null for an empty list', () => {
        expect(pickLastingInvite([], NOW)).toBeNull();
    });
});

describe('bringMembersAnnouncement', () => {
    it('puts the link on its own line and keeps the claims from the approved copy', () => {
        const t = bringMembersAnnouncement('https://cipherline.chat/invite/XyZ');
        expect(t).toContain('\nJoin with this invite: https://cipherline.chat/invite/XyZ\n');
        expect(t).toMatch(/end-to-end encrypted/);
        expect(t).toMatch(/no ID or face scan/);
        // The link is never followed by a full stop (some chat apps would include it in the URL).
        expect(t).not.toMatch(/XyZ\./);
    });
});

describe('joinedLine', () => {
    it('is a loading line until the roster is in', () => {
        expect(joinedLine(null, 340, false)).toMatch(/Counting/);
    });
    it('says N of M when the Discord count is known and not exceeded', () => {
        expect(joinedLine(12, 340, false)).toBe('12 of your 340 Discord members have joined');
        expect(joinedLine(0, 1, false)).toBe('0 of your 1 Discord member has joined');
    });
    it('marks a capped Discord count as a floor', () => {
        expect(joinedLine(10, 49999, true)).toBe('10 of your 49,999+ Discord members have joined');
    });
    it('drops "of M" when it would not be true or M is unknown', () => {
        expect(joinedLine(5, 3, false)).toBe('5 people have joined');
        expect(joinedLine(1, null, false)).toBe('1 person has joined');
        expect(joinedLine(0, 0, false)).toBe('Nobody has joined yet');
    });
});
