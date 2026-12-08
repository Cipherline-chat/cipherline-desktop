/**
 * Onboarding questions (docs/plans/mod-automations-api.md section 6, SPEC 5.13): the editor a manager uses and the flow a new member answers.
 * A question has answers; each answer can hand out roles (never a powerful one). The server stores the questions, maps answers to roles and keeps only
 * the version a member answered. Pure (no React, no I/O): unit-tested in onboardingModel.test.ts.
 */
import { AUTOMATION_LIMITS, validateOnboarding, type OnboardingConfig, type OnboardingQuestion } from '@cipherline/shared';
import { mapSettingsError } from './welcomeModel';
import type { RoleLite } from './automationsModel';
import { t } from '../../../i18n';

export const MAX_QUESTIONS = AUTOMATION_LIMITS.onboardingQuestions;
export const MAX_OPTIONS_PER_QUESTION = AUTOMATION_LIMITS.onboardingOptionsPerQuestion;
export const MAX_ROLES_PER_OPTION = 5;
export const TITLE_MAX = 120;
export const LABEL_MAX = 80;

// ── The editor ─────────────────────────────────────────────────────────────────────────────

export interface DraftOption { id: string; label: string; role_ids: string[] }
export interface DraftQuestion { id: string; title: string; multiple: boolean; required: boolean; options: DraftOption[] }

const nextId = (prefix: string, used: readonly string[]): string => {
    let n = 1;
    while (used.includes(`${prefix}${n}`)) n += 1;
    return `${prefix}${n}`;
};

/** Every answer id in the whole set: the server needs answer ids unique across ALL questions, not just within one. */
const allOptionIds = (qs: readonly DraftQuestion[]): string[] => qs.flatMap(q => q.options.map(o => o.id));
export const blankOption = (usedIds: readonly string[]): DraftOption => ({ id: nextId('o', usedIds), label: '', role_ids: [] });
export function blankQuestion(used: readonly DraftQuestion[]): DraftQuestion {
    const first = blankOption(allOptionIds(used));
    const second = blankOption([...allOptionIds(used), first.id]);
    return { id: nextId('q', used.map(q => q.id)), title: '', multiple: false, required: false, options: [first, second] };
}

export const draftFrom = (cfg: Pick<OnboardingConfig, 'questions'>): DraftQuestion[] =>
    cfg.questions.map(q => ({ id: q.id, title: q.title, multiple: q.multiple, required: q.required, options: q.options.map(o => ({ id: o.id, label: o.label, role_ids: [...o.role_ids] })) }));

export const addQuestion = (qs: readonly DraftQuestion[]): DraftQuestion[] => (qs.length >= MAX_QUESTIONS ? [...qs] : [...qs, blankQuestion(qs)]);
export const removeQuestion = (qs: readonly DraftQuestion[], id: string): DraftQuestion[] => qs.filter(q => q.id !== id);
export const patchQuestion = (qs: readonly DraftQuestion[], id: string, patch: Partial<Omit<DraftQuestion, 'id' | 'options'>>): DraftQuestion[] =>
    qs.map(q => (q.id === id ? { ...q, ...patch } : q));
export function moveQuestion(qs: readonly DraftQuestion[], id: string, by: -1 | 1): DraftQuestion[] {
    const i = qs.findIndex(q => q.id === id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= qs.length) return [...qs];
    const next = [...qs];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
}
export const addAnswer = (qs: readonly DraftQuestion[], qid: string): DraftQuestion[] =>
    qs.map(q => (q.id === qid && q.options.length < MAX_OPTIONS_PER_QUESTION ? { ...q, options: [...q.options, blankOption(allOptionIds(qs))] } : q));
export const removeAnswer = (qs: readonly DraftQuestion[], qid: string, oid: string): DraftQuestion[] =>
    qs.map(q => (q.id === qid && q.options.length > 1 ? { ...q, options: q.options.filter(o => o.id !== oid) } : q));
export const patchAnswer = (qs: readonly DraftQuestion[], qid: string, oid: string, patch: Partial<Omit<DraftOption, 'id'>>): DraftQuestion[] =>
    qs.map(q => (q.id === qid ? { ...q, options: q.options.map(o => (o.id === oid ? { ...o, ...patch, ...(patch.role_ids ? { role_ids: patch.role_ids.slice(0, MAX_ROLES_PER_OPTION) } : {}) } : o)) } : q));

/** The body for `PUT automation-settings/onboarding` (trimmed; blank answers are dropped so a half-typed row never blocks a save). */
export function onboardingSaveBody(enabled: boolean, qs: readonly DraftQuestion[]): { value: { enabled: boolean; questions: OnboardingQuestion[] } } {
    // Backstop: an answer id already used by an earlier question gets a fresh one, so the server's "unique across all questions" check always passes.
    const seen = new Set<string>();
    const all = allOptionIds(qs);
    const questions = qs.map(q => ({
        id: q.id, title: q.title.trim(), multiple: q.multiple, required: q.required,
        options: q.options.filter(o => o.label.trim()).map(o => {
            const id = seen.has(o.id) ? nextId('o', [...all, ...seen]) : o.id;
            seen.add(id);
            return { id, label: o.label.trim(), role_ids: [...new Set(o.role_ids)] };
        }),
    }));
    return { value: { enabled, questions } };
}

/** Plain sentences for everything that stops a save: empty titles, a question with fewer than two answers, a powerful or missing role. */
export function onboardingProblems(qs: readonly DraftQuestion[], roles: readonly RoleLite[] = [], enabled = true): string[] {
    const out: string[] = [];
    if (qs.length > MAX_QUESTIONS) out.push(t('Ask at most {MAX_QUESTIONS} questions.', { MAX_QUESTIONS }));
    qs.forEach((q, i) => {
        const at = `Question ${i + 1}`;
        if (!q.title.trim()) out.push(`${at} needs the question written.`);
        const filled = q.options.filter(o => o.label.trim());
        if (filled.length < 2) out.push(`${at} needs at least two answers.`);
        q.options.forEach(o => {
            if (!o.label.trim()) return;
            for (const rid of o.role_ids) {
                const r = roles.find(x => x.role_id.toLowerCase() === rid.toLowerCase());
                if (!r) out.push(`"${o.label.trim()}" gives a role that no longer exists.`);
            }
        });
    });
    if (enabled && qs.length === 0) out.push(t('Add a question first, or leave onboarding off.'));
    if (!out.length) {
        const v = validateOnboarding(onboardingSaveBody(enabled, qs).value);
        if (!v.ok) out.push(v.errors[0]?.message ?? 'That is not a valid set of questions.');
    }
    return out;
}

export function describeAnswerRoles(o: Pick<DraftOption, 'role_ids'>, nameOf: (id: string) => string): string {
    if (!o.role_ids.length) return 'No role';
    return o.role_ids.map(nameOf).join(', ');
}

// ── The member flow ───────────────────────────────────────────────────────────────────────────

export interface MemberQuestion { id: string; title: string; multiple: boolean; required: boolean; options: Array<{ id: string; label: string }> }
export interface MemberOnboarding { enabled: boolean; version: number; answered: boolean; questions: MemberQuestion[] }

export function normaliseMemberOnboarding(raw: unknown): MemberOnboarding {
    const r = (raw ?? {}) as Partial<MemberOnboarding>;
    return {
        enabled: r.enabled === true, version: typeof r.version === 'number' ? r.version : 0, answered: r.answered !== false,
        questions: Array.isArray(r.questions) ? r.questions.filter(q => q && typeof q.id === 'string' && Array.isArray(q.options)) : [],
    };
}
/** Show the flow only when the server asks, there is something to ask and this member has not answered this version. */
export const shouldAsk = (o: MemberOnboarding): boolean => o.enabled && !o.answered && o.questions.length > 0;

export type Answers = Readonly<Record<string, readonly string[]>>;
/** Toggle one answer: single-answer questions replace, multi-answer questions add or remove. Picking the chosen one on a single question clears it. */
export function toggleAnswer(a: Answers, q: Pick<MemberQuestion, 'id' | 'multiple'>, optionId: string): Answers {
    const cur = a[q.id] ?? [];
    const has = cur.includes(optionId);
    const next = q.multiple ? (has ? cur.filter(x => x !== optionId) : [...cur, optionId]) : (has ? [] : [optionId]);
    return { ...a, [q.id]: next };
}
export const missingRequired = (qs: readonly MemberQuestion[], a: Answers): MemberQuestion[] => qs.filter(q => q.required && !(a[q.id]?.length));
export const answerBody = (qs: readonly MemberQuestion[], a: Answers): { option_ids: string[] } => ({
    option_ids: qs.flatMap(q => (a[q.id] ?? []).filter(id => q.options.some(o => o.id === id))),
});

export interface SubmitAnswer { ok?: boolean; added?: string[]; skipped?: Array<{ role_id: string; code: string }> }
export function submitWords(a: SubmitAnswer | null | undefined, nameOf: (roleId: string) => string): string {
    const added = a?.added ?? [];
    if (added.length) return t('Thanks. You now have {nameOf}.', { nameOf: added.map(nameOf).join(', ') });
    return t('Thanks. Your answers are saved.');
}

const WORDS: Record<string, string> = {
    get ONBOARDING_OFF() { return t('This server turned its questions off. Nothing to answer now.'); },
    get ANSWER_REQUIRED() { return t('Please answer every question marked required.'); },
    get ONE_ANSWER() { return t('One of the questions takes a single answer.'); },
    get UNKNOWN_OPTION() { return t('The questions changed while you were answering. Close this and open it again.'); },
};
export function mapOnboardingError(e: unknown): { message: string; stale: boolean } {
    const code = (e as { response?: { data?: { code?: string } } })?.response?.data?.code;
    if (code && WORDS[code]) return { message: WORDS[code], stale: code === 'UNKNOWN_OPTION' || code === 'ONBOARDING_OFF' };
    return { message: mapSettingsError(e, t('Your answers did not save. Check your connection and try again.')).message, stale: false };
}

/** One flow per (server, version) per session: a member who chose "Later" is not asked again until the questions change or the app restarts. */
const skipped = new Set<string>();
export const skipKey = (serverId: string, version: number): string => `${serverId}:${version}`;
export const wasSkipped = (serverId: string, version: number): boolean => skipped.has(skipKey(serverId, version));
export const markSkipped = (serverId: string, version: number): void => { skipped.add(skipKey(serverId, version)); };
export const resetSkipped = (): void => skipped.clear();
