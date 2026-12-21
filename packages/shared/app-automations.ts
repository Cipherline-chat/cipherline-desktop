// Apps doing things in a server (contract `docs/plans/apps/contract.md` §17): the triggers an app's inbox or a verification
// check can set off, and the rules for the one email an automation may send. Pure TypeScript, no dependencies.
//
// An app NEVER fires a trigger: only the API's inbox and verification services do, after something the server saw itself.

/** Server triggers that come from an app. Each names the install it watches. */
export const APP_TRIGGER_KINDS = [
    'app_submission', 'app_submission_approved', 'app_submission_rejected', 'app_verification_passed', 'app_verification_failed',
] as const;
export type AppTriggerKind = (typeof APP_TRIGGER_KINDS)[number];

export const isAppTriggerKind = (k: unknown): k is AppTriggerKind => (APP_TRIGGER_KINDS as readonly unknown[]).includes(k);

/** Triggers about a submission (they also name the box it went into). */
export const isBoxTriggerKind = (k: unknown): boolean => k === 'app_submission' || k === 'app_submission_approved' || k === 'app_submission_rejected';

/** The name of an inbox box, chosen by the app. */
export const APP_BOX_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

/** What an app says to name one of its triggers (`automations.summary` / `automations.edit`). The install is the app's own. */
export type AppTriggerOn = 'submission' | 'approved' | 'rejected' | 'passed' | 'failed';
export const APP_TRIGGER_ONS: readonly AppTriggerOn[] = ['submission', 'approved', 'rejected', 'passed', 'failed'];
/** Why somebody does not pass a check, when it is not simply "did not pass". */
export const APP_CHECK_WHYS = ['timeout', 'lost'] as const;
export type AppCheckWhy = (typeof APP_CHECK_WHYS)[number];
/** The id of one check ("door") inside an app. */
export const APP_DOOR_RE = /^[a-z0-9]{2,16}$/;
/** `door` and `why` only go with a check: `door` with passed and failed, `why` with failed. */
export interface AppTriggerRef { on: AppTriggerOn; box?: string; door?: string; why?: AppCheckWhy }

const KIND_OF_ON: Record<AppTriggerOn, AppTriggerKind> = {
    submission: 'app_submission', approved: 'app_submission_approved', rejected: 'app_submission_rejected',
    passed: 'app_verification_passed', failed: 'app_verification_failed',
};

export const appTriggerKindOf = (on: AppTriggerOn): AppTriggerKind => KIND_OF_ON[on];

export const refNeedsBox = (on: AppTriggerOn): boolean => on === 'submission' || on === 'approved' || on === 'rejected';

/** A ref is well formed: a known `on`, a box exactly when it is about a submission. */
export function isAppTriggerRef(v: unknown): v is AppTriggerRef {
    if (!v || typeof v !== 'object') return false;
    const { on, box, door, why } = v as Record<string, unknown>;
    if (typeof on !== 'string' || !(APP_TRIGGER_ONS as readonly string[]).includes(on)) return false;
    if (refNeedsBox(on as AppTriggerOn)) return typeof box === 'string' && APP_BOX_RE.test(box) && door === undefined && why === undefined;
    return box === undefined && (door === undefined || (typeof door === 'string' && APP_DOOR_RE.test(door)))
        && (why === undefined || (on === 'failed' && (APP_CHECK_WHYS as readonly unknown[]).includes(why)));
}

/** The trigger an automation stores for one of an app's refs. */
export function appTriggerFor(installId: string, ref: AppTriggerRef):
    | { kind: 'app_submission' | 'app_submission_approved' | 'app_submission_rejected'; install_id: string; box: string }
    | { kind: 'app_verification_passed'; install_id: string; door?: string }
    | { kind: 'app_verification_failed'; install_id: string; door?: string; why?: AppCheckWhy } {
    const kind = appTriggerKindOf(ref.on);
    const door = ref.door ? { door: ref.door } : {};
    if (kind === 'app_verification_passed') return { kind, install_id: installId, ...door };
    if (kind === 'app_verification_failed') return { kind, install_id: installId, ...door, ...(ref.why ? { why: ref.why } : {}) };
    return { kind, install_id: installId, box: ref.box ?? '' };
}

/** Does this stored trigger belong to this app's ref? */
export function appTriggerIs(t: { kind: string; install_id?: unknown; box?: unknown; door?: unknown; why?: unknown }, installId: string, ref: AppTriggerRef): boolean {
    return t.kind === appTriggerKindOf(ref.on) && typeof t.install_id === 'string' && t.install_id.toLowerCase() === installId.toLowerCase()
        && (refNeedsBox(ref.on) ? t.box === ref.box : t.door === ref.door && t.why === ref.why);
}

// ------------------------------------------------------------------ the email an automation may send

export const APP_EMAIL_LIMITS = {
    /** The admins' note. */
    noteChars: 600,
    noteLines: 10,
    /** Team recipients of one action. */
    teamMembers: 10,
    teamAddresses: 5,
} as const;

/** Letters from other scripts that read like Latin ones, so "Сipherline" (Cyrillic С) is seen for what it is. */
const LOOKALIKE: Record<string, string> = {
    'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'i', 'ӏ': 'l', 'һ': 'h', 'ո': 'n', 'ѕ': 's', 'ԁ': 'd', 'ɡ': 'g',
    'ι': 'i', 'ρ': 'p', 'ο': 'o', 'α': 'a', 'ε': 'e', 'ν': 'n', 'ⅼ': 'l', 'ɪ': 'i', 'ʀ': 'r',
};

const foldLookalikes = (s: string): string => Array.from(s.normalize('NFKD').toLowerCase())
    .filter((c) => !/\p{M}/u.test(c)).map((c) => LOOKALIKE[c] ?? c).join('');

/** Line breaks are fine; every other control, formatting (zero-width, direction) or unassigned character is not. */
const HIDDEN = /[­͏ᅟᅠ឴឵⠀ㅤﾠ]|[^\n\P{C}]/u;

/** Why this text may not go into a mail: it could be read as a link, an address or a phone number. Null = fine. */
function linkLikeProblem(text: string): string | null {
    const t = text.normalize('NFKC').toLowerCase()
        .replace(/[。｡]/g, '.')
        .replace(/\s*[[({]\s*(\.|dot)\s*[\])}]\s*/g, '.');
    if (t.includes('://') || /(^|[^\p{L}\p{N}])www\./u.test(t)) return 'Links are not allowed in these emails.';
    if (t.includes('@')) return 'Email addresses and @names are not allowed in these emails.';
    if (/(^|[^\p{L}\p{N}_-])([\p{L}\p{N}]([\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,24}(?![\p{L}\p{N}])/u.test(t)) {
        return 'Web addresses are not allowed in these emails. If this is just a sentence, put a space after the full stop.';
    }
    // Dates are fine; long runs of digits (phone numbers, IP addresses, account numbers) are not.
    const noDates = t.replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ').replace(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g, ' ');
    if (/(\d[\s().+\-_]{0,3}){7,}/.test(noDates) || /\b\d{1,3}(\.\d{1,3}){3}\b/.test(noDates)) return 'Phone and account numbers are not allowed in these emails.';
    if (/[a-z0-9]{26,}/.test(t)) return 'Long codes are not allowed in these emails.';
    return null;
}

/** A readable problem with the admins' note, or null. Checked when the automation is saved and again before every send. */
export function appEmailNoteProblem(note: unknown): string | null {
    if (typeof note !== 'string' || !note.trim()) return 'Write a short note for the email.';
    const text = note.replace(/\r\n?/g, '\n');
    if (Array.from(text).length > APP_EMAIL_LIMITS.noteChars) return `The note is at most ${APP_EMAIL_LIMITS.noteChars} characters.`;
    if (text.split('\n').length > APP_EMAIL_LIMITS.noteLines) return `The note is at most ${APP_EMAIL_LIMITS.noteLines} lines.`;
    if (HIDDEN.test(text)) return 'Remove the invisible characters from the note.';
    return linkLikeProblem(text);
}

/**
 * Why a server may not send app email under this name: the name is the one thing in the subject a server owner chooses, so it
 * may not pass as Cipherline, as account support, or carry a link. Null = fine.
 */
export function appEmailServerNameProblem(name: unknown): string | null {
    if (typeof name !== 'string' || !name.trim()) return 'This server has no name.';
    if (HIDDEN.test(name) || name.includes('\n')) return 'The server name has invisible characters in it.';
    const folded = foldLookalikes(name);
    const squeezed = folded.replace(/[^a-z0-9]/g, '');
    if (/c[i1l]ph[e3]r[l1i][i1l]n[e3]/.test(squeezed)) return 'A server with "Cipherline" in its name cannot send email.';
    if (/\b(official|staff|password|billing|payments?|verification code|security team|account (security|support|team)|support team)\b/.test(folded)) {
        return 'This server name reads like an official account, so it cannot send email.';
    }
    return linkLikeProblem(folded) ? 'A server name with a link or a number in it cannot send email.' : null;
}
