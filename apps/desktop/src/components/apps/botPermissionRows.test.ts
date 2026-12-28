import { describe, expect, it } from 'vitest';
import { BotConsent } from '@cipherline/shared';
import { NEVER_TEXT, PERMISSION_TEXT, SCOPE_TEXT, permissionRows, scopeRows } from './botPermissionRows';

// The desktop words are an i18n mirror of the shared consent catalogue; English must match it exactly.
describe('bot consent rows mirror packages/shared/bot-consent.ts', () => {
    it('every permission has the same English label and hint', () => {
        for (const p of BotConsent.BOT_PERMISSIONS) {
            expect(PERMISSION_TEXT[p.key]?.label(), p.key).toBe(p.label);
            expect(PERMISSION_TEXT[p.key]?.hint(), p.key).toBe(p.hint);
        }
        expect(Object.keys(PERMISSION_TEXT).sort()).toEqual(BotConsent.BOT_PERMISSIONS.map((p) => p.key).sort());
    });
    it('every scope and never-see line matches', () => {
        for (const s of BotConsent.SCOPE_INFO) expect([SCOPE_TEXT[s.scope]?.label(), SCOPE_TEXT[s.scope]?.hint()]).toEqual([s.label, s.hint]);
        expect(NEVER_TEXT.map((n) => [n.label(), n.hint()])).toEqual(BotConsent.NEVER_SEES.map((n) => [n.label, n.hint]));
    });
    it('puts high-risk permissions first and drops unknown bits', () => {
        const rows = permissionRows((1n << 17n) | (1n << 5n) | (1n << 60n));
        expect(rows.map((r) => r.id)).toEqual(['ban_members', 'send_messages']);
        expect(rows[0].danger).toBe(true);
        expect(scopeRows(['voice.state'])[0]).toMatchObject({ id: 'voice-state', label: 'See who is in calls' });
        for (const s of BotConsent.SCOPE_INFO) expect(scopeRows([s.scope])[0].label).toMatch(/^See /);
    });
});
