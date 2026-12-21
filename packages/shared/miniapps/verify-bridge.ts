/**
 * Verification on the bridge (contract §18.2): what `verify.*` takes and answers. The same schemas check the API's answers in
 * the host and the app's requests in the API, so the three can not drift apart.
 */
import { APP_USER_ID_RE } from './ids';
import { s, type Schema } from './schema';
import { VERIFY_GROUPS, VERIFY_LANGS, VERIFY_LIMITS, VERIFY_SCENES, VERIFY_SHAPES, VerifyAnswersSchema, VerifyConfigSchema } from './verify';
import type { VerifyAnswers, VerifyConfig, VerifyGroup, VerifyKind, VerifyScene, VerifyShape, VerifyTexts } from './verify';

const id = s.str({ re: /^[a-z0-9]{2,16}$/ });
const when = s.str({ max: 40 });
const member = s.str({ re: APP_USER_ID_RE });
const empty = s.empty;
const KINDS: readonly VerifyKind[] = ['rules', 'picture', 'code', 'quiz', 'word', 'questions', 'review', 'vouch', 'declare', 'age', 'member', 'two_step', 'linked'];
const kind = s.str({ oneOf: KINDS });
/** Names one challenge. Not a secret. */
const ref = s.str({ re: /^[0-9a-f]{8}$/ });
/** A solution of background work. */
const proof = s.str({ re: /^[0-9a-z]{1,16}$/ });

// ---------------------------------------------------------------- what a member sees

/** `later` = only time or another person can finish it; `no` = cannot be finished with this account; `staff` = waits for a person. */
export type VerifyCheckState = 'todo' | 'done' | 'later' | 'no' | 'staff';
export interface VerifyCheckView {
    id: string; kind: VerifyKind; state: VerifyCheckState;
    /** `age`, `member`: when it will be fine by itself. */
    at?: string;
    /** `rules` */
    rules?: { version: number; list: Array<{ title: string; text: string }> };
    /** `word`: the question. `declare`: the sentence. */
    text?: string;
    /** `questions` */
    items?: Array<{ id: string; q: string; long?: boolean }>;
    /** `vouch` */
    have?: number; count?: number;
    which?: Array<'steam' | 'discord'>;
    level?: 'easy' | 'hard';
    /** `quiz`: how many, and how many must be right. */
    total?: number; pass?: number;
    days?: number; minutes?: number;
}
export interface VerifyAttemptView {
    door: string;
    state: 'open' | 'waiting';
    ends_at: string;
    steps: Array<{ need: 'all' | 'any'; done: boolean; checks: VerifyCheckView[] }>;
    /** Background work still to do, or null when it is done. */
    work: { challenge: string; bits: number } | null;
    tries_left: number;
}
export interface VerifyDoorView { id: string; name: string; about: string; kinds: VerifyKind[]; state: 'open' | 'passed' | 'waiting'; until?: string }
export interface VerifyView {
    /** False = no manager has switched it on (or the tables are missing). */
    on: boolean;
    me: 'needed' | 'waiting' | 'passed' | 'exempt' | 'blocked';
    can: { review: boolean; vouch: boolean; manage: boolean };
    /** `texts.default` and the admin's own translations; the app picks with `textsFor` rules. */
    look: { accent: string; scene: VerifyScene; texts: Record<string, VerifyTexts> };
    doors: VerifyDoorView[];
    attempt: VerifyAttemptView | null;
    /** The member may not start before this. */
    next_at: string | null;
    /** A short line staff left with their decision. */
    note: string | null;
    raid: boolean;
    help: boolean;
    /** How long a finished attempt and a pass of somebody who left are kept. */
    keep_days: number;
    server_name: string;
}

const checkView = s.obj({
    id, kind, state: s.str({ oneOf: ['todo', 'done', 'later', 'no', 'staff'] }), at: when,
    rules: s.obj({ version: s.int(0), list: s.arr(s.obj({ title: s.str({ max: 400 }), text: s.str({ max: 4000 }) }), { max: 64 }) }),
    text: s.str({ max: 300 }), items: s.arr(s.obj({ id, q: s.str({ max: 300 }), long: s.bool }, ['long']), { max: VERIFY_LIMITS.questions }),
    have: s.int(0, 9), count: s.int(1, 3), which: s.arr(s.str({ oneOf: ['steam', 'discord'] }), { max: 2 }), level: s.str({ oneOf: ['easy', 'hard'] }),
    total: s.int(1), pass: s.int(1), days: s.int(1), minutes: s.int(1),
}, ['at', 'rules', 'text', 'items', 'have', 'count', 'which', 'level', 'total', 'pass', 'days', 'minutes']);
const work = s.obj({ challenge: s.str({ re: /^[0-9a-f]{32}$/ }), bits: s.int(1, 22) });
const view: Schema = s.obj({
    on: s.bool,
    me: s.str({ oneOf: ['needed', 'waiting', 'passed', 'exempt', 'blocked'] }),
    can: s.obj({ review: s.bool, vouch: s.bool, manage: s.bool }),
    look: s.obj({ accent: s.str({ re: /^(#[0-9a-f]{6})?$/ }), scene: s.str({ oneOf: VERIFY_SCENES }), texts: s.rec(s.obj({ title: s.str({ max: 60 }), intro: s.str({ max: 600 }), done: s.str({ max: 300 }) }), { max: VERIFY_LIMITS.languages + 1 }) }),
    doors: s.arr(s.obj({ id, name: s.str({ max: 40 }), about: s.str({ max: 160 }), kinds: s.arr(kind, { max: 40 }), state: s.str({ oneOf: ['open', 'passed', 'waiting'] }), until: when }, ['until']), { max: VERIFY_LIMITS.doors }),
    attempt: s.any(s.nul, s.obj({
        door: id, state: s.str({ oneOf: ['open', 'waiting'] }), ends_at: when,
        steps: s.arr(s.obj({ need: s.str({ oneOf: ['all', 'any'] }), done: s.bool, checks: s.arr(checkView, { max: 8 }) }), { max: 10 }),
        work: s.any(s.nul, work), tries_left: s.int(0, 20),
    })),
    next_at: s.any(s.nul, when), note: s.any(s.nul, s.str({ max: VERIFY_LIMITS.noteChars })), raid: s.bool, help: s.bool, keep_days: s.int(1, 366), server_name: s.str({ max: 120 }),
});

// ---------------------------------------------------------------- challenges and answers

export type VerifyChallenge =
    | { kind: 'picture'; ref: string; image: string; ask: { shape: VerifyShape; exactly?: number }; cells: number; columns: number; ends_at: string }
    | { kind: 'code'; ref: string; image: string; length: number; ends_at: string }
    | { kind: 'plain'; ref: string; lists: Array<{ group: VerifyGroup; words: string[] }>; work: { challenge: string; bits: number }; ends_at: string }
    | { kind: 'quiz'; ref: string; questions: Array<{ q: string; pick: number; options: Array<{ id: string; t: string }> }>; ends_at: string }
    | { kind: 'word'; ref: string; work: { challenge: string; bits: number }; ends_at: string };
/** `ref` names the challenge that was on the screen, so an answer to an older picture is told apart from a wrong one. */
export type VerifyAnswer =
    | { kind: 'work'; proof: string }
    | { kind: 'rules'; version: number }
    | { kind: 'picture'; ref: string; cells: number[] }
    | { kind: 'code'; ref: string; text: string }
    | { kind: 'plain'; ref: string; picks: number[]; proof: string }
    | { kind: 'quiz'; ref: string; picks: string[][] }
    | { kind: 'word'; ref: string; text: string; proof: string }
    | { kind: 'declare' }
    | { kind: 'questions'; submission: string }
    | { kind: 'review' }
    | { kind: 'vouch' };

const image = s.str({ max: 240_000, re: /^data:image\/png;base64,[A-Za-z0-9+/=]+$/ });
const challenge: Schema = s.any(
    s.obj({ kind: s.lit('picture'), ref, image, ask: s.obj({ shape: s.str({ oneOf: VERIFY_SHAPES }), exactly: s.int(1, 9) }, ['exactly']), cells: s.int(4, 16), columns: s.int(2, 4), ends_at: when }),
    s.obj({ kind: s.lit('code'), ref, image, length: s.int(4, 8), ends_at: when }),
    s.obj({ kind: s.lit('plain'), ref, lists: s.arr(s.obj({ group: s.str({ oneOf: VERIFY_GROUPS }), words: s.arr(s.str({ min: 1, max: 40 }), { min: 2, max: 9 }) }), { min: 1, max: 5 }), work, ends_at: when }),
    s.obj({ kind: s.lit('quiz'), ref, questions: s.arr(s.obj({ q: s.str({ max: 300 }), pick: s.int(1, 8), options: s.arr(s.obj({ id, t: s.str({ max: 120 }) }), { max: 8 }) }), { max: 10 }), ends_at: when }),
    s.obj({ kind: s.lit('word'), ref, work, ends_at: when }),
);
export const VerifyAnswerSchema: Schema = s.any(
    s.obj({ kind: s.lit('work'), proof }),
    s.obj({ kind: s.lit('rules'), version: s.int(0) }),
    s.obj({ kind: s.lit('picture'), ref, cells: s.arr(s.int(0, 15), { max: 16 }) }),
    s.obj({ kind: s.lit('code'), ref, text: s.str({ min: 1, max: 16 }) }),
    s.obj({ kind: s.lit('plain'), ref, picks: s.arr(s.int(0, 8), { min: 1, max: 5 }), proof }),
    s.obj({ kind: s.lit('quiz'), ref, picks: s.arr(s.arr(id, { max: 8 }), { min: 1, max: 10 }) }),
    s.obj({ kind: s.lit('word'), ref, text: s.str({ min: 1, max: 200 }), proof }),
    s.obj({ kind: s.lit('declare') }),
    s.obj({ kind: s.lit('questions'), submission: s.str({ re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i }) }),
    s.obj({ kind: s.lit('review') }),
    s.obj({ kind: s.lit('vouch') }),
);

// ---------------------------------------------------------------- staff and managers

export type VerifyTab = 'waiting' | 'missing' | 'passed' | 'failed';
/** `role` = the pass is fine but its automation did not run: start it again. */
export type VerifyDecision = 'pass' | 'refuse' | 'again' | 'end' | 'rerun' | 'role';
export interface VerifyQueueItem {
    member: string; door: string; at: string;
    state: 'waiting' | 'missing' | 'passed' | 'failed' | 'expired' | 'refused' | 'ended';
    /** Which checks are met. Never a value (no age, no answer). */
    checks: Array<{ kind: VerifyKind; state: 'done' | 'todo' | 'staff' | 'no' }>;
    tries: number;
    /** How the pass came about: 'steps', 'staff', 'before' (was here already). Or why it failed. */
    how?: string;
    /** Staff member who decided, or the people who vouched. */
    by?: string[];
    until?: string;
    /** They passed, but do not hold a role the automation for that pass gives. */
    role_missing?: boolean;
    /** Inbox submission with the written answers. */
    submission?: string;
}
export interface VerifyStats { days: Array<{ day: string; started: number; passed: number; failed: number }>; ways: Array<{ what: string; n: number }>; waiting: number; typical_seconds: number | null }
export type VerifyHealthCode =
    | 'no_role' | 'role_too_high' | 'role_free' | 'everyone_sees' | 'channel_open' | 'app_hidden' | 'no_rules' | 'automation_missing' | 'automation_paused' | 'automation_off'
    | 'inbox_missing' | 'old_apps' | 'off';
export interface VerifyHealth { code: VerifyHealthCode; level: 'stop' | 'warn' | 'info'; text: string }
export interface VerifySetupState {
    /** Set up by the helper, and what it did, in plain lines. */
    done: boolean; lines: string[];
    /** What `apply` would do now. Empty = it cannot run; `blocked` says why. */
    plan: string[]; blocked: string | null;
    role: { id: string; name: string } | null;
    roles: Array<{ id: string; name: string }>;
    can_undo: boolean;
    health: VerifyHealth[];
}
export interface VerifyConfigView { version: number; config: VerifyConfig; answers: VerifyAnswers; stored_words: Record<string, number>; raid_until: string | null; raid_by: 'staff' | 'auto' | 'lockdown' | null; inbox: boolean;
    /** The server's roles, for "these people need no check". `staff` = can moderate. */
    roles: Array<{ id: string; name: string; staff: boolean }> }

const queueItem = s.obj({
    member, door: s.str({ max: 16 }), at: when, state: s.str({ oneOf: ['waiting', 'missing', 'passed', 'failed', 'expired', 'refused', 'ended'] }),
    checks: s.arr(s.obj({ kind, state: s.str({ oneOf: ['done', 'todo', 'staff', 'no'] }) }), { max: 50 }), tries: s.int(0),
    how: s.str({ max: 24 }), by: s.arr(member, { max: 4 }), until: when, submission: s.str({ max: 64 }), role_missing: s.bool,
}, ['how', 'by', 'until', 'submission', 'role_missing']);
const setup = s.obj({
    done: s.bool, lines: s.arr(s.str({ max: 300 }), { max: 40 }), plan: s.arr(s.str({ max: 300 }), { max: 40 }), blocked: s.any(s.nul, s.str({ max: 300 })),
    role: s.any(s.nul, s.obj({ id: s.str({ max: 64 }), name: s.str({ max: 120 }) })), roles: s.arr(s.obj({ id: s.str({ max: 64 }), name: s.str({ max: 120 }) }), { max: 250 }),
    can_undo: s.bool, health: s.arr(s.obj({ code: s.str({ max: 32 }), level: s.str({ oneOf: ['stop', 'warn', 'info'] }), text: s.str({ max: 400 }) }), { max: 40 }),
});

/**
 * None of these needs a click (contract §9.4): hosts only see mouse and touch, so a moderator who works with the keyboard could not
 * let anybody in. The server checks every right, and the host asks in its own window before `verify.setup` changes anything.
 */
export const VERIFY_METHODS: Record<string, { needs: 'verify'; params: Schema; result: Schema }> = Object.fromEntries(([
    ['verify.get', empty, view],
    ['verify.start', s.obj({ door: id }), view],
    ['verify.challenge', s.obj({ check: id, plain: s.bool, lang: s.str({ oneOf: VERIFY_LANGS }) }, ['plain', 'lang']), challenge],
    ['verify.submit', s.obj({ check: s.str({ re: /^([a-z0-9]{2,16})?$/ }), answer: VerifyAnswerSchema }), s.obj({ right: s.bool, view })],
    ['verify.cancel', empty, view],
    ['verify.help', empty, view],
    ['verify.waiting', empty, s.obj({ items: s.arr(s.obj({ member, door: s.str({ max: 40 }), since: when }), { max: 100 }), left: s.int(0) })],
    ['verify.vouch', s.obj({ member, yes: s.bool }), empty],
    ['verify.queue', s.obj({ tab: s.str({ oneOf: ['waiting', 'missing', 'passed', 'failed'] }), before: when }, ['before']), s.obj({ items: s.arr(queueItem, { max: 50 }), next: s.any(s.nul, when) })],
    // `tab` = the list the moderator was looking at. Somebody who is not waiting any more is not decided a second time.
    ['verify.decide', s.obj({ member, door: id, decision: s.str({ oneOf: ['pass', 'refuse', 'again', 'end', 'rerun', 'role'] }), tab: s.str({ oneOf: ['waiting', 'missing', 'passed', 'failed'] }), note: s.str({ max: VERIFY_LIMITS.noteChars }) }, ['note']), empty],
    ['verify.stats', s.obj({ days: s.int(1, 90) }), s.obj({
        days: s.arr(s.obj({ day: s.str({ max: 10 }), started: s.int(0), passed: s.int(0), failed: s.int(0) }), { max: 91 }),
        ways: s.arr(s.obj({ what: s.str({ max: 40 }), n: s.int(0) }), { max: 60 }), waiting: s.int(0), typical_seconds: s.any(s.nul, s.int(0)),
    })],
    ['verify.config', empty, s.obj({
        version: s.int(0), config: VerifyConfigSchema, answers: VerifyAnswersSchema, stored_words: s.rec(s.int(0), { max: 64 }),
        raid_until: s.any(s.nul, when), raid_by: s.any(s.nul, s.str({ oneOf: ['staff', 'auto', 'lockdown'] })), inbox: s.bool,
        roles: s.arr(s.obj({ id: s.str({ max: 64 }), name: s.str({ max: 120 }), staff: s.bool }), { max: 250 }),
    })],
    ['verify.save', s.obj({ version: s.int(0), config: VerifyConfigSchema, answers: VerifyAnswersSchema }), s.obj({ version: s.int(0) })],
    ['verify.raid', s.obj({ minutes: s.int(0, 1440) }), s.obj({ until: s.any(s.nul, when) })],
    ['verify.askAgain', empty, s.obj({ count: s.int(0) })],
    ['verify.setup', s.obj({ do: s.str({ oneOf: ['plan', 'apply', 'undo'] }), role: s.str({ max: 64 }) }, ['role']), setup],
] as Array<[string, Schema, Schema]>).map(([m, params, result]) => [m, { needs: 'verify' as const, params, result }]));
