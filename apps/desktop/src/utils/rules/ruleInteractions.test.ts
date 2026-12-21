import { describe, expect, it } from 'vitest';
import { buildRules, emptyPresetState } from './rulePresets';
import { joinedAtSecs, memberFacts } from './authorFacts';
import type { RuleDef } from '@cipherline/shared';

const HOLD: RuleDef = { id: 'rule.links_new_members', name: 'Hold links from brand-new members', kind: 'links', params: { mode: 'allow', domains: [] }, scope: { channels: 'exclude', channel_ids: ['general'] }, conditions: [{ type: 'member_age', op: 'lt', secs: 86400 }], actions: [{ type: 'block' }] } as RuleDef;

describe('invite exception vs hold-links rule', () => {
    it('adds the invite-links exception channels to the hold rule, without touching the original', () => {
        const st = emptyPresetState();
        st.enabled.invite_links = true;
        st.advanced.invite_links = { scope: { channels: 'exclude', channel_ids: ['servers'] } };
        const b = buildRules(st, { rules: [HOLD], lists: [] });
        const hold = b.rules.find(r => r.id === HOLD.id)!;
        expect(hold.scope).toEqual({ channels: 'exclude', channel_ids: ['general', 'servers'] });
        expect(HOLD.scope!.channel_ids).toEqual(['general']);
    });
    it('does nothing when invite links has no channel exception', () => {
        const st = emptyPresetState();
        st.enabled.invite_links = true;
        const b = buildRules(st, { rules: [HOLD], lists: [] });
        expect(b.rules.find(r => r.id === HOLD.id)!.scope).toEqual(HOLD.scope);
    });
});

describe('author age facts', () => {
    it('turns a roster joined_at into unix seconds, and stays empty when unknown', () => {
        expect(joinedAtSecs('2026-11-14T00:00:00.000Z')).toBe(Date.parse('2026-11-14T00:00:00Z') / 1000);
        expect(memberFacts({ joined_at: 'garbage' })).toEqual({});
        expect(memberFacts(null)).toEqual({});
    });
});
