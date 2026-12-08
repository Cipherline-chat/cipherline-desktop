import { describe, expect, it } from 'vitest';
import {
    MAX_OPTIONS_PER_QUESTION, MAX_QUESTIONS, addAnswer, addQuestion, answerBody, blankQuestion, draftFrom, mapOnboardingError, markSkipped, missingRequired, moveQuestion, normaliseMemberOnboarding,
    onboardingProblems, onboardingSaveBody, patchAnswer, patchQuestion, removeAnswer, removeQuestion, resetSkipped, shouldAsk, submitWords, toggleAnswer, wasSkipped, type DraftQuestion,
} from './onboardingModel';

const ROLE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const roles = [{ role_id: ROLE, name: 'Gamer', position: 1, permissions: '0', is_everyone: false }];
const q = (over: Partial<DraftQuestion> = {}): DraftQuestion => ({
    id: 'q1', title: 'What do you play?', multiple: false, required: false,
    options: [{ id: 'o1', label: 'Chess', role_ids: [ROLE] }, { id: 'o2', label: 'Go', role_ids: [] }], ...over,
});

describe('editor operations', () => {
    it('a new question starts with two empty answers and a unique id', () => {
        const a = addQuestion([]);
        expect(a).toHaveLength(1);
        expect(a[0].options.map(o => o.id)).toEqual(['o1', 'o2']);
        const b = addQuestion(a);
        expect(b.map(x => x.id)).toEqual(['q1', 'q2']);
        expect(blankQuestion([{ ...q(), id: 'q2' }]).id).toBe('q1');
    });
    it('answer ids stay unique across ALL questions (the server rejects a repeat anywhere)', () => {
        const allIds = (qs: DraftQuestion[]) => qs.flatMap(x => x.options.map(o => o.id));
        let qs = addQuestion(addQuestion([]));
        expect(new Set(allIds(qs)).size).toBe(4);
        qs = addAnswer(qs, 'q1');
        qs = addAnswer(qs, 'q2');
        qs = addQuestion(qs);
        expect(new Set(allIds(qs)).size).toBe(allIds(qs).length);
        // An existing saved set (o1, o2 on q1) plus a new question must not reuse o1/o2.
        const grown = addQuestion([q()]);
        expect(grown[1].options.map(o => o.id)).toEqual(['o3', 'o4']);
    });
    it('the save body never repeats an answer id, even for a draft that already does', () => {
        const dup = [q(), q({ id: 'q2', options: [{ id: 'o1', label: 'A', role_ids: [] }, { id: 'o2', label: 'B', role_ids: [] }] })];
        const ids = onboardingSaveBody(true, dup).value.questions.flatMap(x => x.options.map(o => o.id));
        expect(new Set(ids).size).toBe(4);
        expect(ids.slice(0, 2)).toEqual(['o1', 'o2']); // the first question keeps its saved ids (members' answers still map)
    });
    it('stops at the question cap and the answer cap', () => {
        let qs: DraftQuestion[] = [];
        for (let i = 0; i < MAX_QUESTIONS + 3; i++) qs = addQuestion(qs);
        expect(qs).toHaveLength(MAX_QUESTIONS);
        let one = [q()];
        for (let i = 0; i < MAX_OPTIONS_PER_QUESTION + 3; i++) one = addAnswer(one, 'q1');
        expect(one[0].options).toHaveLength(MAX_OPTIONS_PER_QUESTION);
    });
    it('keeps ids unique after deleting from the middle', () => {
        let one = addAnswer([q()], 'q1');
        one = removeAnswer(one, 'q1', 'o1');
        one = addAnswer(one, 'q1');
        expect(new Set(one[0].options.map(o => o.id)).size).toBe(one[0].options.length);
    });
    it('never removes the last answer, moves within bounds, patches only its target', () => {
        expect(removeAnswer([q({ options: [{ id: 'o1', label: 'x', role_ids: [] }] })], 'q1', 'o1')[0].options).toHaveLength(1);
        const two = [q(), q({ id: 'q2' })];
        expect(moveQuestion(two, 'q1', -1).map(x => x.id)).toEqual(['q1', 'q2']);
        expect(moveQuestion(two, 'q1', 1).map(x => x.id)).toEqual(['q2', 'q1']);
        expect(patchQuestion(two, 'q2', { title: 'Z' }).map(x => x.title)).toEqual(['What do you play?', 'Z']);
        expect(removeQuestion(two, 'q1').map(x => x.id)).toEqual(['q2']);
    });
    it('caps roles per answer at five', () => {
        const ids = Array.from({ length: 8 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`);
        expect(patchAnswer([q()], 'q1', 'o1', { role_ids: ids })[0].options[0].role_ids).toHaveLength(5);
    });
    it('round-trips a stored config and drops blank answers on save', () => {
        const stored = { questions: [{ id: 'q1', title: 'T', multiple: true, required: true, options: [{ id: 'o1', label: 'A', role_ids: [ROLE] }, { id: 'o2', label: 'B', role_ids: [] }] }] };
        expect(onboardingSaveBody(true, draftFrom(stored)).value.questions).toEqual(stored.questions);
        const withBlank = [q({ options: [...q().options, { id: 'o3', label: '   ', role_ids: [] }] })];
        expect(onboardingSaveBody(false, withBlank).value.questions[0].options.map(o => o.id)).toEqual(['o1', 'o2']);
    });
});

describe('onboardingProblems', () => {
    it('is empty for a good set', () => expect(onboardingProblems([q()], roles)).toEqual([]));
    it('asks for the question text, two answers, and a question when on', () => {
        expect(onboardingProblems([q({ title: ' ' })], roles)).toContain('Question 1 needs the question written.');
        expect(onboardingProblems([q({ options: [{ id: 'o1', label: 'Only', role_ids: [] }] })], roles)).toContain('Question 1 needs at least two answers.');
        expect(onboardingProblems([], roles, true)).toContain('Add a question first, or leave onboarding off.');
        expect(onboardingProblems([], roles, false)).toEqual([]);
    });
    it('names an answer whose role was deleted', () => {
        const gone = q({ options: [{ id: 'o1', label: 'Chess', role_ids: ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'] }, { id: 'o2', label: 'Go', role_ids: [] }] });
        expect(onboardingProblems([gone], roles)[0]).toMatch(/Chess.*no longer exists/);
    });
});

describe('member flow', () => {
    const member = normaliseMemberOnboarding({
        enabled: true, version: 3, answered: false,
        questions: [{ id: 'q1', title: 'A', multiple: false, required: true, options: [{ id: 'o1', label: 'x' }, { id: 'o2', label: 'y' }] },
            { id: 'q2', title: 'B', multiple: true, required: false, options: [{ id: 'p1', label: 'x' }, { id: 'p2', label: 'y' }] }],
    });
    it('asks only while there is an unanswered version with questions', () => {
        expect(shouldAsk(member)).toBe(true);
        expect(shouldAsk({ ...member, answered: true })).toBe(false);
        expect(shouldAsk({ ...member, enabled: false })).toBe(false);
        expect(shouldAsk(normaliseMemberOnboarding(null))).toBe(false);
        expect(shouldAsk(normaliseMemberOnboarding({ enabled: true, answered: false, questions: [] }))).toBe(false);
    });
    it('single answers replace, multiple add and remove, picking the same single clears', () => {
        let a = toggleAnswer({}, member.questions[0], 'o1');
        a = toggleAnswer(a, member.questions[0], 'o2');
        expect(a.q1).toEqual(['o2']);
        a = toggleAnswer(a, member.questions[0], 'o2');
        expect(a.q1).toEqual([]);
        a = toggleAnswer(a, member.questions[1], 'p1');
        a = toggleAnswer(a, member.questions[1], 'p2');
        a = toggleAnswer(a, member.questions[1], 'p1');
        expect(a.q2).toEqual(['p2']);
    });
    it('knows what is still required and builds the request from option ids only', () => {
        expect(missingRequired(member.questions, {}).map(x => x.id)).toEqual(['q1']);
        expect(missingRequired(member.questions, { q1: ['o1'] })).toEqual([]);
        expect(answerBody(member.questions, { q1: ['o1'], q2: ['p2', 'zzz'] })).toEqual({ option_ids: ['o1', 'p2'] });
    });
    it('says what was granted, in words', () => {
        const nameOf = (id: string) => (id === ROLE ? 'Gamer' : 'a role');
        expect(submitWords({ added: [ROLE] }, nameOf)).toBe('Thanks. You now have Gamer.');
        expect(submitWords({ added: [] }, nameOf)).toBe('Thanks. Your answers are saved.');
        expect(submitWords(null, nameOf)).toBe('Thanks. Your answers are saved.');
    });
    it('maps API codes to words and marks stale flows', () => {
        const err = (code: string) => ({ response: { data: { code } } });
        expect(mapOnboardingError(err('ANSWER_REQUIRED')).message).toMatch(/required/);
        expect(mapOnboardingError(err('UNKNOWN_OPTION')).stale).toBe(true);
        expect(mapOnboardingError(err('ONBOARDING_OFF')).stale).toBe(true);
        expect(mapOnboardingError(new Error('net')).stale).toBe(false);
    });
    it('remembers a skip per server and version for the session', () => {
        resetSkipped();
        markSkipped('s1', 2);
        expect(wasSkipped('s1', 2)).toBe(true);
        expect(wasSkipped('s1', 3)).toBe(false);
        expect(wasSkipped('s2', 2)).toBe(false);
    });
});
