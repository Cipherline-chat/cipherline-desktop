import { describe, it, expect } from 'vitest';
import { rulesToAgree } from './joinRulesStep';

const RULES = [{ title: 'Be respectful', detail: 'No harassment.' }, { title: 'No spam' }];

describe('rulesToAgree: does the join dialog show the rules step (screen 08)?', () => {
    it('yes when the server asks (gate on) and you have not agreed: the rules, in order', () => {
        expect(rulesToAgree({ gate: true, accepted: false, rules_version: 3, rules: RULES })).toEqual(RULES);
    });

    it('yes with an empty list when the gate is on but no rules are written (the step says so)', () => {
        expect(rulesToAgree({ gate: true, accepted: false, rules: [] })).toEqual([]);
        expect(rulesToAgree({ gate: true, accepted: false })).toEqual([]);
    });

    it.each([
        ['the gate is off', { gate: false, accepted: true, rules: RULES }],
        ['the gate is off but the API says not accepted (it reports accepted only for a gated server)', { gate: false, accepted: false, rules: RULES }],
        ['you already agreed', { gate: true, accepted: true, rules: RULES }],
        ['the gate is not a real boolean', { gate: 'yes', accepted: false, rules: RULES }],
        ['no answer', undefined],
        ['null', null],
        ['a string', 'rules'],
    ])('no when %s', (_n, data) => {
        expect(rulesToAgree(data)).toBeNull();
    });

    it('drops malformed rows instead of showing them', () => {
        const rules = [null, 7, { title: '' }, { title: '   ' }, { detail: 'no title' }, { title: 'Kept', detail: 42 }, { title: 'Also kept', detail: '  ' }, RULES[0]];
        expect(rulesToAgree({ gate: true, accepted: false, rules })).toEqual([{ title: 'Kept' }, { title: 'Also kept' }, RULES[0]]);
    });

    it('a list far past the server\'s own limit is cut, not rendered whole', () => {
        const many = Array.from({ length: 500 }, (_, i) => ({ title: `Rule ${i + 1}` }));
        expect(rulesToAgree({ gate: true, accepted: false, rules: many })).toHaveLength(50);
    });
});
