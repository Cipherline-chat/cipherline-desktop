import { describe, it, expect } from 'vitest';
import { describeAuditEntry, AUDIT_FILTER_OPTIONS, viaAutomod, type AuditEntryLike } from './auditLog';

const e = (over: Partial<AuditEntryLike>): AuditEntryLike => ({
    id: 'e1', action: 'automod.verify', actor_username: 'Alice', target_username: 'Bob', target_channel_name: 'general',
    created_at: '2026-12-04T10:00:00.000Z', ...over,
});

describe('automod audit sentences (moderation 5.3)', () => {
    it('a message sent from a modified app names the moderator whose device checked it, the rule and what happened', () => {
        const d = describeAuditEntry(e({ data_jsonb: {
            via: 'automod', verdict: 'bypass', rule_id: 'preset.invite_links', version: 4, stamped_version: 4, deleted: 1, actions: ['timeout'],
        } }));
        expect(d.sentence).toBe("Automod, checked by Alice's device: Bob sent a message from a modified app in #general");
        expect(d.details).toEqual(['Rule: Block invite links', 'Message deleted', 'Timed out', 'Rules version 4']);
        expect(d.tone).toBe('danger');
    });

    it('an ordinary confirmed hit; a custom rule is not named (its name is part of the encrypted rule set)', () => {
        const d = describeAuditEntry(e({ data_jsonb: { via: 'automod', verdict: 'confirmed', rule_id: 'custom.3f2a', version: 2, deleted: 0, actions: [] } }));
        expect(d.sentence).toBe("Automod, checked by Alice's device: confirmed a rule hit on Bob's message in #general");
        expect(d.details).toEqual(['Rule: one of your custom rules', 'Rules version 2']);
    });

    it('a moderation action carried out by automod says so, once', () => {
        const d = describeAuditEntry(e({ action: 'member.mute', data_jsonb: { via: 'automod', duration_seconds: 3600, reason: 'Automod: No invite links' } }));
        expect(d.sentence).toBe("Alice timed out Bob for 1 hour (automod, checked on Alice's device)");
        expect(viaAutomod(e({ data_jsonb: { via: 'automod' } }))).toBe(true);
        expect(viaAutomod(e({ data_jsonb: { via: 'mcp' } }))).toBe(false);
        // The verify row already names the device: no suffix on top.
        expect(describeAuditEntry(e({ data_jsonb: { via: 'automod', verdict: 'confirmed' } })).sentence).not.toMatch(/\(automod/);
    });

    it('switching automod on or off on a device', () => {
        expect(describeAuditEntry(e({ action: 'automod.verifier', target_username: null, data_jsonb: { enabled: true, device_id: 'x' } })).sentence)
            .toBe('Alice turned on automod on one of their devices');
        expect(describeAuditEntry(e({ action: 'automod.verifier', target_username: null, data_jsonb: { enabled: false } })).sentence)
            .toBe('Alice turned off automod on one of their devices');
    });

    it('a thin or odd payload still reads as a sentence, and both actions are filterable', () => {
        expect(describeAuditEntry(e({ data_jsonb: null })).sentence).toBe("Automod, checked by Alice's device: confirmed a rule hit on Bob's message in #general");
        expect(AUDIT_FILTER_OPTIONS.map(o => o.value)).toEqual(expect.arrayContaining(['automod.verify', 'automod.verifier']));
    });
});
