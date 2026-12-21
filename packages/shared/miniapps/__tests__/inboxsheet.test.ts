import { describe, expect, it } from 'vitest';
import { describeAnswer, validateParams } from '..';

describe('what the send sheet shows (contract §16.5)', () => {
    const body = { a: { b1: 'Bobby', b2: 'o1', b3: ['o1', 'o2'], b4: { r1: 'o2' }, b5: 7 }, form: 'f3' };
    const labels = { fields: { a: '', b1: 'Your name', b2: 'Team', b3: 'Days', b4: 'How is it', r1: 'Events', b5: 'Hours', form: 'Form' }, values: { o1: 'Monday', o2: 'Good', f3: 'Club' } };

    it('raw without labels, readable with them, and never a value less', () => {
        expect(describeAnswer(body).values[1]).toEqual({ label: 'a · b2', value: 'o1' });
        expect(describeAnswer(body, labels)).toEqual({ more: 0, values: [
            { label: 'Your name', value: 'Bobby' }, { label: 'Team', value: 'Monday' }, { label: 'Days', value: 'Monday, Good' },
            { label: 'How is it · Events', value: 'Good' }, { label: 'Hours', value: '7' }, { label: 'Form', value: 'Club' },
        ] });
        expect(describeAnswer(body, { fields: { a: '', b1: '' } }).values[0].label).toBe('a · b1'); // nothing left to say: the ids
    });

    it('what a person typed is not renamed, hidden marks go, and odd keys do nothing', () => {
        expect(describeAnswer({ b1: 'my secret word' }, { values: { 'my secret word': 'nothing' } }).values[0].value).toBe('my secret word');
        expect(describeAnswer({ b1: 'x' }, { fields: { b1: 'Na\u202eme\n' } }).values[0].label).toBe('Na me');
        expect(describeAnswer({ constructor: 'toString' }).values[0]).toEqual({ label: 'constructor', value: 'toString' });
        expect(describeAnswer({ b1: 'o1' }, { values: { o1: '' } }).values[0].value).toBe('o1'); // a value cannot be blanked out
    });

    it('says how much did not fit', () => {
        const r = describeAnswer(Object.fromEntries(Array.from({ length: 320 }, (_, i) => [`k${i}`, i])));
        expect([r.values.length, r.more]).toEqual([300, 20]);
    });

    it('the bridge takes labels of a sane size only', () => {
        const ok = { box: 'f1', body: {}, client_id: 'client-000001' };
        expect(validateParams('inbox.submit', { ...ok, labels })).toEqual([]);
        expect(validateParams('inbox.submit', { ...ok, labels: { fields: { 'a b': 'x' } } })).not.toEqual([]);
        expect(validateParams('inbox.submit', { ...ok, labels: { values: { a: 'x'.repeat(161) } } })).not.toEqual([]);
        expect(validateParams('inbox.submit', { ...ok, labels: { other: {} } })).not.toEqual([]);
    });
});
