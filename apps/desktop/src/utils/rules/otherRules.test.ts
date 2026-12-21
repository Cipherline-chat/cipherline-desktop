import { describe, expect, it } from 'vitest';
import type { RuleDef } from '@cipherline/shared';
import { describeOtherRule, spanText, withRuleMode } from './otherRules';

const look = { roleName: (id: string) => (id === 'r1' ? 'Mods' : 'a deleted role'), channelName: (id: string) => (id === 'c1' ? 'general' : 'x') };
const holdLinks: RuleDef = {
    id: 'rule.links_new_members', name: 'Hold links from brand-new members', category: 'protect', kind: 'links',
    params: { mode: 'allow', domains: [] }, scope: { channels: 'exclude', channel_ids: ['c1'] },
    conditions: [{ type: 'member_age', op: 'lt', secs: 86400 }], actions: [{ type: 'block' }], explanation: 'Links unlock after 1 day in the server.',
};

describe('other rules on the Filters page', () => {
    it('describes the template "hold links" rule in plain words', () => {
        const v = describeOtherRule(holdLinks, look);
        expect(v.name).toBe('Hold links from brand-new members');
        expect(v.when).toBe('A message has any link');
        expect(v.then).toMatch(/^Stop it before it is sent/);
        expect(v.who).toBe('Only members who joined less than 1 day ago');
        expect(v.where).toBe('Everywhere except #general');
        expect(v.note).toBe('Links unlock after 1 day in the server.');
        expect(v.testOnly).toBe(false);
    });
    it('names exempt roles, unknown kinds and alert-only rules', () => {
        const v = describeOtherRule({ id: 'x', kind: 'future_kind', exempt_roles: ['r1'] }, look);
        expect(v.name).toBe('Unnamed rule');
        expect(v.when).toMatch(/cannot describe \(future_kind\)/);
        expect(v.then).toBe('Alert the moderators');
        expect(v.who).toBe('Skips Mods');
    });
    it('pauses and resumes one rule only', () => {
        const rules = [holdLinks, { id: 'other', kind: 'caps' } as RuleDef];
        const paused = withRuleMode(rules, holdLinks.id, true);
        expect(paused[0].mode).toBe('test');
        expect(paused[1]).toBe(rules[1]);
        expect('mode' in withRuleMode(paused, holdLinks.id, false)[0]).toBe(false);
    });
    it('spells spans', () => {
        expect(spanText(3600)).toBe('1 hour');
        expect(spanText(1209600)).toBe('2 weeks');
        expect(spanText(90)).toBe('90 seconds');
    });
});
