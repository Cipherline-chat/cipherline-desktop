import { describe, expect, it } from 'vitest';
import {
    BRIDGE_METHODS, applyPreset, checkFingerprint, eventAllowed, forbiddenFieldsInBridge, normalizeWord, planFor, textsFor, triesFor, validateManifest, validateParams,
    verifyConfigProblems, verifyPreset, waitAfter, workBitsFor, type VerifyAnswers, type VerifyConfig, type VerifyStep,
} from '../index';

const none: VerifyAnswers = { quiz: {}, words: {} };
const withSteps = (steps: VerifyStep[]): VerifyConfig => ({ ...verifyPreset('easy'), preset: 'custom', doors: [{ id: 'member', name: 'Member', about: '', steps }] });
const quizStep: VerifyStep = {
    need: 'all',
    checks: [{ id: 'quiz1', kind: 'quiz', pass: 1, questions: [{ id: 'q1', q: 'Where are the rules?', options: [{ id: 'a1', t: 'In #rules' }, { id: 'a2', t: 'Nowhere' }] }] }],
};

describe('presets', () => {
    it.each(['easy', 'balanced', 'strict'] as const)('%s may be saved as it is, is off until somebody turns it on, and offers a person', (p) => {
        const c = verifyPreset(p);
        expect(verifyConfigProblems(c, none)).toEqual([]);
        expect(c.on).toBe(false);
        expect(c.help).toBe(true);
        expect(c.again_days).toBe(0);
    });
    it('laying a preset over settings keeps texts, look, roles and the other doors', () => {
        const c: VerifyConfig = {
            ...verifyPreset('easy'), look: { accent: '#ff8800', scene: 'night', texts: { default: { title: 'Hi', intro: '', done: '' } } },
            doors: [...verifyPreset('easy').doors.map((d) => ({ ...d, name: 'Citizen' })), { id: 'artist', name: 'Artist', about: '', steps: [{ need: 'all', checks: [{ id: 'rv', kind: 'review' }] }] }],
        };
        const n = applyPreset(c, 'strict');
        expect(n.look).toEqual(c.look);
        expect(n.doors[0].name).toBe('Citizen');
        expect(n.doors[1]).toEqual(c.doors[1]);
        expect(n.tries).toBe(3);
        expect(verifyConfigProblems(n, none)).toEqual([]);
    });
});

describe('settings validator', () => {
    const texts = (c: unknown, a: unknown = none, stored?: ReadonlySet<string>) => verifyConfigProblems(c, a, stored).map((p) => p.text).join(' | ');
    it('refuses unknown fields, wrong types and out-of-range numbers', () => {
        expect(texts({ ...verifyPreset('easy'), admin: true })).toMatch(/unknown field/);
        expect(texts({ ...verifyPreset('easy'), tries: 1 })).toMatch(/below 2/);
        expect(texts({ ...verifyPreset('easy'), tries: '5' })).toMatch(/number/);
        expect(texts(null)).toMatch(/object/);
        expect(texts({ ...verifyPreset('easy'), look: { accent: 'red;background:url(x)', scene: 'gate', texts: { default: { title: '', intro: '', done: '' } } } })).toMatch(/pattern/);
    });
    it('a quiz needs right answers that exist, and not all of them', () => {
        const c = withSteps([quizStep]);
        expect(texts(c)).toMatch(/Mark the right answer/);
        expect(texts(c, { quiz: { quiz1: { q1: ['zz'] } }, words: {} })).toMatch(/not there/);
        expect(texts(c, { quiz: { quiz1: { q1: ['a1', 'a2'] } }, words: {} })).toMatch(/Every answer is right/);
        expect(texts(c, { quiz: { quiz1: { q1: ['a1'] } }, words: {} })).toBe('');
        expect(texts(c, { quiz: { quiz1: { q1: ['a1'] }, other: {} }, words: {} })).toMatch(/not there/);
    });
    it('secret words: at least four letters after normalising; null only keeps words that exist', () => {
        const c = withSteps([{ need: 'all', checks: [{ id: 'word1', kind: 'word', prompt: 'Who sent you?' }] }]);
        expect(texts(c)).toMatch(/at least one accepted word/);
        expect(texts(c, { quiz: {}, words: { word1: null } })).toMatch(/at least one accepted word/);
        expect(texts(c, { quiz: {}, words: { word1: null } }, new Set(['word1']))).toBe('');
        expect(texts(c, { quiz: {}, words: { word1: ['a b!'] } })).toMatch(/at least 4/);
        expect(texts(c, { quiz: {}, words: { word1: ['Ünïted'] } })).toBe('');
    });
    it('staff checks only in the last step; a one-click way round a step is pointed out', () => {
        expect(texts(withSteps([{ need: 'all', checks: [{ id: 'rv', kind: 'review' }] }, { need: 'all', checks: [{ id: 'ru', kind: 'rules' }] }]))).toMatch(/last step/);
        expect(texts(withSteps([{ need: 'any', checks: [{ id: 'ru', kind: 'rules' }, { id: 'pic', kind: 'picture', level: 'hard' }] }]))).toMatch(/one click/);
        expect(texts(withSteps([{ need: 'any', checks: [{ id: 'vo', kind: 'vouch', count: 1 }, { id: 'pic', kind: 'picture', level: 'hard' }] }]))).toBe('');
    });
    it('ids are unique over all doors (a finished check belongs to one place)', () => {
        const d = verifyPreset('easy').doors[0];
        expect(texts({ ...verifyPreset('easy'), doors: [d, { ...d, id: 'second' }] })).toMatch(/same id/);
        expect(texts({ ...verifyPreset('easy'), doors: [d, { ...d, steps: [{ need: 'all', checks: [{ id: 'other', kind: 'rules' }] }] }] })).toMatch(/Two doors/);
    });
});

describe('the plan', () => {
    const door = (c: VerifyConfig) => c.doors[0];
    const kinds = (st: VerifyStep[]) => st.map((x) => x.checks.map((k) => (k.kind === 'picture' ? `picture:${k.level}` : k.kind)).join('+'));
    it('is the settings as they are without raid mode', () => {
        const c = verifyPreset('balanced');
        expect(planFor(c, door(c), false)).toBe(door(c).steps);
    });
    it('raid: a puzzle is added when there is none, an easy one becomes hard', () => {
        const e = verifyPreset('easy'); const b = verifyPreset('balanced');
        expect(kinds(planFor(e, door(e), true))).toEqual(['rules', 'picture:hard']);
        expect(kinds(planFor(b, door(b), true))).toEqual(['rules', 'picture:hard']);
    });
    it('raid: a puzzle somebody can choose to skip ("any of") does not count as one', () => {
        const c = withSteps([{ need: 'any', checks: [{ id: 'vo', kind: 'vouch', count: 1 }, { id: 'pic', kind: 'picture', level: 'easy' }] }]);
        expect(kinds(planFor(c, door(c), true))).toEqual(['vouch+picture:hard', 'picture:hard']);
    });
    it('raid with staff: adds a look by staff once, and keeps staff steps last', () => {
        const c = { ...withSteps([{ need: 'all', checks: [{ id: 'rv', kind: 'review' }] }]), raid: { with_lockdown: true, auto: true, minutes: 60, staff: true } } as VerifyConfig;
        expect(kinds(planFor(c, door(c), true))).toEqual(['picture:hard', 'review']);
        const e = { ...verifyPreset('easy'), raid: { with_lockdown: true, auto: true, minutes: 60, staff: true } };
        expect(kinds(planFor(e, door(e), true))).toEqual(['rules', 'picture:hard', 'review']);
    });
    it('finishing the easy picture does not finish the hard one', () => {
        expect(checkFingerprint({ id: 'p', kind: 'picture', level: 'easy' })).not.toBe(checkFingerprint({ id: 'p', kind: 'picture', level: 'hard' }));
        expect(checkFingerprint({ kind: 'rules', id: 'r' } as never)).toBe(checkFingerprint({ id: 'r', kind: 'rules' }));
    });
    it('raid means heavy work and half the tries, never fewer than two; waits double up to a day', () => {
        const c = verifyPreset('strict');
        expect(workBitsFor(verifyPreset('easy'), true)).toBe(workBitsFor(c, false));
        expect(triesFor(c, true)).toBe(2);
        expect([1, 2, 3, 4, 5, 6, 50].map((n) => waitAfter(c, n))).toEqual([60, 120, 240, 480, 960, 1440, 1440]);
    });
});

describe('texts and words', () => {
    it('the member language falls back part by part', () => {
        const c = verifyPreset('easy');
        c.look.texts = { default: { title: 'Welcome', intro: 'One step.', done: 'In!' }, de: { title: 'Willkommen', intro: '', done: '' } };
        expect(textsFor(c.look.texts, 'de-AT')).toEqual({ title: 'Willkommen', intro: 'One step.', done: 'In!' });
        expect(textsFor(c.look.texts, 'ja')).toEqual(c.look.texts.default);
    });
    it('capitals, accents, spaces and punctuation do not matter', () => {
        expect(normalizeWord(' Blåbær-Pie! ')).toBe(normalizeWord('blabær pie'));
        expect(normalizeWord('ＫＥＹ')).toBe('key');
    });
});

describe('bridge', () => {
    it('no field of any answer or event looks like key material', () => expect(forbiddenFieldsInBridge()).toEqual([]));
    it('every verify method needs the capability, and so does its event', () => {
        const ms = Object.keys(BRIDGE_METHODS).filter((m) => m.startsWith('verify.'));
        expect(ms).toHaveLength(16);
        for (const m of ms) expect(BRIDGE_METHODS[m].needs).toBe('verify');
        expect(eventAllowed('verify.changed', [])).toBe(false);
        expect(eventAllowed('verify.changed', ['verify'])).toBe(true);
    });
    it('an answer can not carry a verdict', () => {
        expect(validateParams('verify.submit', { check: 'picture', answer: { kind: 'picture', ref: '0a1b2c3d', cells: [1, 2] } })).toEqual([]);
        expect(validateParams('verify.submit', { check: 'picture', answer: { kind: 'picture', ref: '0a1b2c3d', cells: [1], right: true } })).not.toEqual([]);
        expect(validateParams('verify.submit', { check: 'picture', answer: { kind: 'picture', ref: '0a1b2c3d', cells: [1] }, passed: true })).not.toEqual([]);
        expect(validateParams('verify.start', { door: 'member', member: 'a'.repeat(26) })).not.toEqual([]);
    });
    it('only the Verification app may declare the capability', () => {
        const m = {
            manifest_version: 1, id: 'cl.other', name: 'Other', version: '1.0.0', description: 'x', icon: 'icon.png', age_rating: '0+', kind: 'on_device', bridge: 1, entry: 'index.html',
            platforms: ['desktop'], sessions: { shared: true }, layouts: ['center'], capabilities: ['verify'], actions: [],
        };
        const errs = (x: unknown) => { const r = validateManifest(x) as unknown as { ok: boolean; errors?: string[] }; return JSON.stringify(r); };
        expect(errs(m)).toMatch(/belongs to the Cipherline Verification app/);
        expect(errs({ ...m, id: 'cl.verification' })).not.toMatch(/belongs to/);
    });
});
