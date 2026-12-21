/**
 * Verification (contract §18, docs/plans/apps/verification.md): the settings, the limits, the three presets and the one
 * place that turns settings into the list of steps a member has to do. Used by the API (which decides), by the app (which
 * draws) and by the tests, so a rule exists once. Pure TypeScript.
 *
 * Nothing here holds a right answer: quiz answers and secret words travel beside the settings, never inside them, so the
 * settings object can be shown to a member after `publicDoor()` without thinking about it twice.
 */
import { s, validate, type Schema } from './schema';

export const VERIFY_APP_ID = 'cl.verification';

export const VERIFY_LIMITS = {
    doors: 8,
    steps: 6,
    checksPerStep: 5,
    quizQuestions: 10,
    quizOptions: 8,
    questions: 10,
    words: 20,
    languages: 8,
    exemptRoles: 10,
    configBytes: 48 * 1024,
    /** A challenge (picture, code, quiz, word) is for one answer and this long. A quiz is reading work, so it gets longer. */
    challengeSeconds: 180,
    quizSeconds: 600,
    /** New pictures per attempt that cost nothing. After that each one counts as a try. */
    freshChallenges: 10,
    /** An attempt that waits for a person or a date. */
    parkedDays: 14,
    maxWaitMinutes: 24 * 60,
    noteChars: 200,
    wordMin: 4,
    wordMax: 64,
} as const;

export const VERIFY_WORK_BITS = { light: 13, normal: 15, heavy: 17 } as const;
/** The version without pictures asks for four times the background work. */
export const VERIFY_PLAIN_EXTRA_BITS = 2;
export const VERIFY_WORD_BITS = 15;
export const VERIFY_WORD_BITS_BUSY = 17;

export type VerifyWork = keyof typeof VERIFY_WORK_BITS;
export type VerifyPreset = 'easy' | 'balanced' | 'strict' | 'custom';

/** The pictures a question can ask for. Drawn by our own server (apps/api/scripts/gen-verify-masks.mjs, verify/picture.ts). */
export const VERIFY_SHAPES = ['fish', 'key', 'cup', 'boat', 'leaf', 'house', 'umbrella', 'mushroom', 'bell', 'kite', 'snail', 'lamp'] as const;
export type VerifyShape = (typeof VERIFY_SHAPES)[number];

/** Word groups of the version without pictures. */
export const VERIFY_GROUPS = ['animal', 'food', 'colour', 'clothing', 'body', 'vehicle'] as const;
export type VerifyGroup = (typeof VERIFY_GROUPS)[number];

/** Backdrops an admin can choose. Own art, inside the app bundle. */
export const VERIFY_SCENES = ['plain', 'gate', 'harbour', 'garden', 'night', 'desk'] as const;
export type VerifyScene = (typeof VERIFY_SCENES)[number];

/** Languages the member side of the app speaks. Others fall back to English (or to the admin's own text). */
export const VERIFY_LANGS = ['en', 'de', 'es', 'fr', 'it', 'nl', 'pl', 'pt'] as const;
export type VerifyLang = (typeof VERIFY_LANGS)[number];
export const verifyLang = (locale: string): VerifyLang => {
    const two = locale.slice(0, 2).toLowerCase();
    return (VERIFY_LANGS as readonly string[]).includes(two) ? (two as VerifyLang) : 'en';
};

export interface VerifyQuizQuestion { id: string; q: string; options: Array<{ id: string; t: string }> }
export interface VerifyTextQuestion { id: string; q: string; long?: boolean }

export type VerifyCheck =
    | { id: string; kind: 'rules' }
    | { id: string; kind: 'picture'; level: 'easy' | 'hard' }
    | { id: string; kind: 'code' }
    | { id: string; kind: 'quiz'; questions: VerifyQuizQuestion[]; pass: number }
    | { id: string; kind: 'word'; prompt: string }
    | { id: string; kind: 'questions'; items: VerifyTextQuestion[] }
    | { id: string; kind: 'review' }
    | { id: string; kind: 'vouch'; count: number }
    | { id: string; kind: 'declare'; statement: string; adult?: boolean }
    | { id: string; kind: 'age'; days: number; else: 'wait' | 'staff' }
    | { id: string; kind: 'member'; minutes: number }
    | { id: string; kind: 'two_step' }
    | { id: string; kind: 'linked'; which: Array<'steam' | 'discord'> };
export type VerifyKind = VerifyCheck['kind'];

export interface VerifyStep { need: 'all' | 'any'; checks: VerifyCheck[] }
export interface VerifyDoor { id: string; name: string; about: string; steps: VerifyStep[] }
export interface VerifyTexts { title: string; intro: string; done: string }

export interface VerifyConfig {
    v: 1;
    preset: VerifyPreset;
    on: boolean;
    doors: VerifyDoor[];
    work: VerifyWork;
    tries: number;
    wait_minutes: number;
    /** 0 = never: after this many failed attempts in a row only staff can let the person try again. */
    after_fails: number;
    time_limit_minutes: number;
    /** 0 = off. */
    deadline_hours: number;
    /** 0 = a pass does not run out. */
    again_days: number;
    exempt_role_ids: string[];
    /** "Ask a person": the member can always go to the staff queue instead. */
    help: boolean;
    raid: { with_lockdown: boolean; auto: boolean; minutes: number; staff: boolean };
    vouch: { min_days: number; per_week: number };
    look: { accent: string; scene: VerifyScene; texts: Record<string, VerifyTexts> };
    keep_days: number;
}

/** What a manager sends beside the settings. `words[id] = null` keeps the words that are stored. */
export interface VerifyAnswers {
    /** check id -> question id -> right option ids */
    quiz: Record<string, Record<string, string[]>>;
    /** check id -> accepted words */
    words: Record<string, string[] | null>;
}

/** Checks a person has to decide. */
export const VERIFY_STAFF_KINDS: ReadonlySet<VerifyKind> = new Set(['questions', 'review']);
/** Checks the server answers by itself, without the member doing anything. */
export const VERIFY_AUTO_KINDS: ReadonlySet<VerifyKind> = new Set(['age', 'member', 'two_step', 'linked']);
/** Puzzles: what a wrong answer costs a try for. */
export const VERIFY_PUZZLE_KINDS: ReadonlySet<VerifyKind> = new Set(['picture', 'code', 'quiz', 'word']);

// ---------------------------------------------------------------- shape

const id = s.str({ re: /^[a-z0-9]{2,16}$/ });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const line = (max: number, min = 1) => s.str({ min, max });
const checkSchema: Schema = s.any(
    s.obj({ id, kind: s.lit('rules') }),
    s.obj({ id, kind: s.lit('picture'), level: s.str({ oneOf: ['easy', 'hard'] }) }),
    s.obj({ id, kind: s.lit('code') }),
    s.obj({
        id, kind: s.lit('quiz'), pass: s.int(1, VERIFY_LIMITS.quizQuestions),
        questions: s.arr(s.obj({ id, q: line(300), options: s.arr(s.obj({ id, t: line(120) }), { min: 2, max: VERIFY_LIMITS.quizOptions }) }), { min: 1, max: VERIFY_LIMITS.quizQuestions }),
    }),
    s.obj({ id, kind: s.lit('word'), prompt: line(200) }),
    s.obj({ id, kind: s.lit('questions'), items: s.arr(s.obj({ id, q: line(300), long: s.bool }, ['long']), { min: 1, max: VERIFY_LIMITS.questions }) }),
    s.obj({ id, kind: s.lit('review') }),
    s.obj({ id, kind: s.lit('vouch'), count: s.int(1, 3) }),
    s.obj({ id, kind: s.lit('declare'), statement: line(300), adult: s.bool }, ['adult']),
    s.obj({ id, kind: s.lit('age'), days: s.int(1, 365), else: s.str({ oneOf: ['wait', 'staff'] }) }),
    s.obj({ id, kind: s.lit('member'), minutes: s.int(1, 10_080) }),
    s.obj({ id, kind: s.lit('two_step') }),
    s.obj({ id, kind: s.lit('linked'), which: s.arr(s.str({ oneOf: ['steam', 'discord'] }), { min: 1, max: 2 }) }),
);

export const VerifyConfigSchema: Schema = s.obj({
    v: s.lit(1),
    preset: s.str({ oneOf: ['easy', 'balanced', 'strict', 'custom'] }),
    on: s.bool,
    doors: s.arr(s.obj({
        id: s.str({ re: /^[a-z0-9]{2,16}$/ }),
        name: line(40),
        about: line(160, 0),
        steps: s.arr(s.obj({ need: s.str({ oneOf: ['all', 'any'] }), checks: s.arr(checkSchema, { min: 1, max: VERIFY_LIMITS.checksPerStep }) }), { min: 1, max: VERIFY_LIMITS.steps }),
    }), { min: 1, max: VERIFY_LIMITS.doors }),
    work: s.str({ oneOf: ['light', 'normal', 'heavy'] }),
    tries: s.int(2, 10),
    wait_minutes: s.int(1, 1440),
    after_fails: s.int(0, 20),
    time_limit_minutes: s.int(5, 60),
    deadline_hours: s.int(0, 720),
    again_days: s.int(0, 730),
    exempt_role_ids: s.arr(s.str({ re: UUID_RE }), { max: VERIFY_LIMITS.exemptRoles }),
    help: s.bool,
    raid: s.obj({ with_lockdown: s.bool, auto: s.bool, minutes: s.int(15, 1440), staff: s.bool }),
    vouch: s.obj({ min_days: s.int(0, 365), per_week: s.int(1, 50) }),
    look: s.obj({
        accent: s.str({ re: /^(#[0-9a-f]{6})?$/ }),
        scene: s.str({ oneOf: VERIFY_SCENES }),
        texts: s.rec(s.obj({ title: line(60, 0), intro: line(600, 0), done: line(300, 0) }), { max: VERIFY_LIMITS.languages + 1, keyRe: /^(default|[a-z]{2})$/ }),
    }),
    keep_days: s.int(7, 90),
});

export const VerifyAnswersSchema: Schema = s.obj({
    quiz: s.rec(s.rec(s.arr(id, { min: 1, max: VERIFY_LIMITS.quizOptions }), { max: VERIFY_LIMITS.quizQuestions, keyRe: /^[a-z0-9]{2,16}$/ }), { max: 64, keyRe: /^[a-z0-9]{2,16}$/ }),
    words: s.rec(s.any(s.nul, s.arr(s.str({ min: 1, max: VERIFY_LIMITS.wordMax }), { min: 1, max: VERIFY_LIMITS.words })), { max: 64, keyRe: /^[a-z0-9]{2,16}$/ }),
});

export interface VerifyProblem { at: string; text: string }

/**
 * How a secret word is compared: capitals, accents, spaces and punctuation do not matter. Both sides go through this before
 * the keyed hash, so the stored value and the typed value can only meet here.
 */
export const normalizeWord = (w: string): string => w.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, '');

const allChecks = (c: VerifyConfig): VerifyCheck[] => c.doors.flatMap((d) => d.steps.flatMap((st) => st.checks));
const hasText = (t: string) => /\S/.test(t);

/**
 * Every problem in plain words (empty = may be saved). `storedWords` = check ids that already have words on the server, so
 * `words[id] = null` is only accepted for those.
 */
export function verifyConfigProblems(config: unknown, answers: unknown, storedWords: ReadonlySet<string> = new Set()): VerifyProblem[] {
    const shape = [...validate(VerifyConfigSchema, config, 'settings'), ...validate(VerifyAnswersSchema, answers, 'answers')];
    if (shape.length) return shape.map((e) => { const i = e.indexOf(': '); return { at: i > 0 ? e.slice(0, i) : 'settings', text: i > 0 ? e.slice(i + 2) : e }; });
    const c = config as VerifyConfig;
    const a = answers as VerifyAnswers;
    const out: VerifyProblem[] = [];
    const bad = (at: string, text: string) => { out.push({ at, text }); };

    const doorIds = new Set<string>();
    const checkIds = new Set<string>();
    const quizIds = new Set<string>();
    const wordIds = new Set<string>();
    for (const d of c.doors) {
        if (doorIds.has(d.id)) bad(`door:${d.id}`, 'Two doors have the same id.');
        doorIds.add(d.id);
        if (!hasText(d.name)) bad(`door:${d.id}`, 'Give this door a name.');
        d.steps.forEach((st, i) => {
            const last = i === d.steps.length - 1;
            const kinds = new Set<string>();
            for (const ck of st.checks) {
                const at = `check:${ck.id}`;
                if (checkIds.has(ck.id)) bad(at, 'Two checks have the same id.');
                checkIds.add(ck.id);
                if (kinds.has(ck.kind) && ck.kind !== 'declare' && ck.kind !== 'quiz' && ck.kind !== 'word') bad(at, 'This check is in the same step twice.');
                kinds.add(ck.kind);
                if (VERIFY_STAFF_KINDS.has(ck.kind) && !last) bad(at, 'A check that staff decide has to be in the last step.');
                if (ck.kind === 'quiz') {
                    quizIds.add(ck.id);
                    if (ck.pass > ck.questions.length) bad(at, 'More right answers are needed than there are questions.');
                    const qids = new Set<string>();
                    for (const q of ck.questions) {
                        if (qids.has(q.id)) bad(at, 'Two questions have the same id.');
                        qids.add(q.id);
                        if (!hasText(q.q)) bad(at, 'A question has no text.');
                        const oids = new Set(q.options.map((o) => o.id));
                        if (oids.size !== q.options.length) bad(at, 'Two answers have the same id.');
                        if (q.options.some((o) => !hasText(o.t))) bad(at, 'An answer has no text.');
                        const right = a.quiz[ck.id]?.[q.id];
                        if (!right?.length) bad(at, `Mark the right answer for "${q.q.slice(0, 40)}".`);
                        else if (new Set(right).size !== right.length || right.some((r) => !oids.has(r))) bad(at, 'A right answer points to an answer that is not there.');
                        else if (right.length === q.options.length) bad(at, `Every answer is right for "${q.q.slice(0, 40)}". Then it does not check anything.`);
                    }
                }
                if (ck.kind === 'word') {
                    wordIds.add(ck.id);
                    const words = a.words[ck.id];
                    if (words === null || words === undefined) { if (!storedWords.has(ck.id)) bad(at, 'Write at least one accepted word.'); }
                    else if (words.some((w) => Array.from(normalizeWord(w)).length < VERIFY_LIMITS.wordMin)) bad(at, `A secret word needs at least ${VERIFY_LIMITS.wordMin} letters or digits.`);
                    if (!hasText(ck.prompt)) bad(at, 'Write what the person is asked.');
                }
                if (ck.kind === 'questions') {
                    if (new Set(ck.items.map((x) => x.id)).size !== ck.items.length) bad(at, 'Two questions have the same id.');
                    if (ck.items.some((x) => !hasText(x.q))) bad(at, 'A question has no text.');
                }
                if (ck.kind === 'declare' && !hasText(ck.statement)) bad(at, 'Write the sentence the person agrees to.');
                if (ck.kind === 'linked' && new Set(ck.which).size !== ck.which.length) bad(at, 'The same account type is listed twice.');
            }
            // "Any of" with a click-only check in it is the same as having no check: say so instead of letting it pass quietly.
            if (st.need === 'any' && st.checks.length > 1 && st.checks.some((x) => x.kind === 'rules' || (x.kind === 'declare' && !x.adult))) {
                bad(`door:${d.id}`, `Step ${i + 1} of "${d.name}" can be passed with one click. Move the rules or the statement to a step of its own.`);
            }
        });
    }
    for (const k of Object.keys(a.quiz)) if (!quizIds.has(k)) bad(`check:${k}`, 'There are answers for a quiz that is not there.');
    for (const k of Object.keys(a.words)) if (!wordIds.has(k)) bad(`check:${k}`, 'There are words for a check that is not there.');
    if (c.again_days > 0 && c.again_days < 7) bad('again_days', 'Asking again needs at least 7 days.');
    if (new Set(c.exempt_role_ids.map((r) => r.toLowerCase())).size !== c.exempt_role_ids.length) bad('exempt_role_ids', 'A role is listed twice.');
    if (!c.look.texts.default) bad('look', 'The main text is missing.');
    return out;
}

// ---------------------------------------------------------------- plan

/** A stable text for one check, so "finished" only counts while the check is still the same. */
export function checkFingerprint(ck: VerifyCheck): string {
    const sort = (v: unknown): unknown => (Array.isArray(v) ? v.map(sort)
        : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, sort(x)])) : v);
    return JSON.stringify(sort(ck));
}

export const RAID_PICTURE_ID = 'raidpic';
export const RAID_STAFF_ID = 'raidstaff';

/**
 * The steps a member has to finish for a door right now. Raid mode makes puzzles hard, adds one when the door has none and
 * (when the admin chose that) a look by staff at the end. A finished `easy` picture does not count as a `hard` one, because
 * its fingerprint differs; everything else that is finished stays finished.
 */
export function planFor(c: VerifyConfig, door: VerifyDoor, raid: boolean): VerifyStep[] {
    if (!raid) return door.steps;
    let puzzle = false;
    const steps: VerifyStep[] = door.steps.map((st) => ({
        need: st.need,
        checks: st.checks.map((ck): VerifyCheck => {
            if (ck.kind !== 'picture' && ck.kind !== 'code') return ck;
            if (st.need === 'all' || st.checks.length === 1) puzzle = true;
            return { id: ck.id, kind: 'picture', level: 'hard' };
        }),
    }));
    const staffLast = () => steps.length > 0 && steps[steps.length - 1].checks.some((x) => VERIFY_STAFF_KINDS.has(x.kind));
    if (!puzzle) {
        const st: VerifyStep = { need: 'all', checks: [{ id: RAID_PICTURE_ID, kind: 'picture', level: 'hard' }] };
        if (staffLast()) steps.splice(steps.length - 1, 0, st); else steps.push(st);
    }
    const last = steps[steps.length - 1];
    if (c.raid.staff && !(last.need === 'all' && last.checks.some((x) => VERIFY_STAFF_KINDS.has(x.kind)))) {
        steps.push({ need: 'all', checks: [{ id: RAID_STAFF_ID, kind: 'review' }] });
    }
    return steps;
}

export const workBitsFor = (c: VerifyConfig, raid: boolean): number => VERIFY_WORK_BITS[raid ? 'heavy' : c.work];
export const triesFor = (c: VerifyConfig, raid: boolean): number => (raid ? Math.max(2, Math.floor(c.tries / 2)) : c.tries);

/** Minutes to wait after the n-th failed attempt in a row (n from 1): doubled each time, at most a day. */
export const waitAfter = (c: VerifyConfig, fails: number): number =>
    Math.min(VERIFY_LIMITS.maxWaitMinutes, c.wait_minutes * 2 ** Math.min(12, Math.max(0, fails - 1)));

/** Text in the member's language: theirs, else the admin's main text. Empty parts fall through one by one. */
export function textsFor(texts: Record<string, VerifyTexts>, locale: string): VerifyTexts {
    const own = texts[locale.slice(0, 2).toLowerCase()];
    const def = texts.default ?? { title: '', intro: '', done: '' };
    return { title: own?.title || def.title, intro: own?.intro || def.intro, done: own?.done || def.done };
}

// ---------------------------------------------------------------- presets

const baseConfig = (): Omit<VerifyConfig, 'preset' | 'doors' | 'work' | 'tries' | 'wait_minutes' | 'after_fails'> => ({
    v: 1, on: false, time_limit_minutes: 20, deadline_hours: 0, again_days: 0, exempt_role_ids: [], help: true,
    raid: { with_lockdown: true, auto: true, minutes: 60, staff: false },
    vouch: { min_days: 7, per_week: 5 },
    look: { accent: '', scene: 'gate', texts: { default: { title: '', intro: '', done: '' } } },
    keep_days: 30,
});

export function verifyPreset(p: Exclude<VerifyPreset, 'custom'>): VerifyConfig {
    const door = (steps: VerifyStep[]): VerifyDoor[] => [{ id: 'member', name: 'Member', about: '', steps }];
    const rules: VerifyStep = { need: 'all', checks: [{ id: 'rules', kind: 'rules' }] };
    switch (p) {
        case 'easy':
            return { ...baseConfig(), preset: p, work: 'light', tries: 5, wait_minutes: 2, after_fails: 0, doors: door([rules]) };
        case 'balanced':
            return {
                ...baseConfig(), preset: p, work: 'normal', tries: 4, wait_minutes: 10, after_fails: 5,
                doors: door([rules, { need: 'all', checks: [{ id: 'picture', kind: 'picture', level: 'easy' }] }]),
            };
        case 'strict':
            return {
                ...baseConfig(), preset: p, work: 'heavy', tries: 3, wait_minutes: 60, after_fails: 3,
                doors: door([rules, { need: 'all', checks: [{ id: 'picture', kind: 'picture', level: 'hard' }, { id: 'age', kind: 'age', days: 7, else: 'staff' }] }]),
            };
    }
}

/** Lay a preset over settings the admin already has: steps, work and tries change; texts, look, extra doors and roles stay. */
export function applyPreset(c: VerifyConfig, p: Exclude<VerifyPreset, 'custom'>): VerifyConfig {
    const n = verifyPreset(p);
    const first = c.doors[0];
    return {
        ...c, preset: p, work: n.work, tries: n.tries, wait_minutes: n.wait_minutes, after_fails: n.after_fails,
        doors: [{ ...n.doors[0], id: first?.id ?? n.doors[0].id, name: first?.name || n.doors[0].name, about: first?.about ?? '' }, ...c.doors.slice(1)],
    };
}

export const configChecks = allChecks;
