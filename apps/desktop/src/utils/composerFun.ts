/**
 * composerFun — the pure half of the composer's small interactions
 * (docs/personality.md → "Composer touches (2026-10-20)").
 *
 * Everything here is DOM-free and clock-injected so it is testable in vitest's
 * node environment. ChatPane owns the wiring; the components in
 * components/composer/ own the visuals.
 *
 * Privacy (doctrine rule 8): every trigger is STRUCTURAL — the mention TYPES
 * the send path already parses, a member COUNT, a length, emptiness, the clock,
 * a click cadence. Nothing in this module ever receives message text.
 */

// ── @everyone / @here confirmation ──────────────────────────────────────────

/** A server must have MORE than this many members before @everyone / @here
 *  asks first, and before the send lands with an impact. */
import * as i18n from '../i18n';
export const EVERYONE_CONFIRM_THRESHOLD = 100;

export type MentionKind = 'everyone' | 'here' | 'user' | 'role';

/** Which mass mention a message carries (everyone beats here), or null. */
export function massMentionOf(mentions: ReadonlyArray<{ type: MentionKind | string }>): 'everyone' | 'here' | null {
    if (mentions.some(m => m.type === 'everyone')) return 'everyone';
    if (mentions.some(m => m.type === 'here')) return 'here';
    return null;
}

/** Is this a "big room" — strictly more than EVERYONE_CONFIRM_THRESHOLD members? */
export function isBigRoom(memberCount: number | null | undefined): boolean {
    return typeof memberCount === 'number' && Number.isFinite(memberCount) && memberCount > EVERYONE_CONFIRM_THRESHOLD;
}

export interface EveryoneConfirmInput {
    /** Mention entries parsed from the wire text (the same parse the send uses). */
    mentions: ReadonlyArray<{ type: MentionKind | string }>;
    /** Members who can see the channel, minus the sender (mentionAudienceCount), or null when unknown. */
    memberCount: number | null | undefined;
    /** Only server channels have @everyone semantics. */
    isServerChannel: boolean;
    /** MENTION_EVERYONE. When false the send path refuses on its own — the
     *  dialog must never stand in front of that refusal. */
    canMention: boolean;
    /** An edit never re-notifies anyone. */
    isEdit: boolean;
    /** The user already said yes for this exact send. */
    alreadyConfirmed: boolean;
}

/** Should this send stop and ask "Mention everyone?" first. */
/**
 * How many OTHER people an @everyone / @here in this channel can reach: the
 * members who can SEE the channel, minus the sender. A server's full roster
 * is the wrong number for a restricted channel (owner, 2026-11-17: a channel
 * with a handful of people warned about pinging all 1,000 members).
 *
 * `filter` is the same per-channel viewer filter the member sidebar uses
 * (utils/channelViewerCache `memberFilterFor`): 'all' for a public channel,
 * 'subset' with the server's answer for a restricted one, and 'loading'
 * before a never-seen restricted channel has an answer, where the full roster
 * is the only safe upper bound (the dialog must not vanish while loading).
 * Returns null when the roster itself isn't loaded.
 */
export function mentionAudienceCount(
    members: ReadonlyArray<{ user_id: string }> | null | undefined,
    filter: { readonly kind: 'all' } | { readonly kind: 'loading' } | { readonly kind: 'subset'; readonly ids: ReadonlySet<string> },
    selfUserId: string | null | undefined,
): number | null {
    if (!members || members.length === 0) return null;
    let n = 0;
    for (const m of members) {
        if (m.user_id === selfUserId) continue;
        if (filter.kind === 'subset' && !filter.ids.has(m.user_id)) continue;
        n++;
    }
    return n;
}

export function needsEveryoneConfirm(i: EveryoneConfirmInput): boolean {
    if (i.alreadyConfirmed || i.isEdit || !i.isServerChannel || !i.canMention) return false;
    if (!massMentionOf(i.mentions)) return false;
    return isBigRoom(i.memberCount);
}

/** en-US grouping ("1,284") regardless of the OS locale, so the copy is stable. */
export function formatCount(n: number): string {
    return Math.max(0, Math.round(n)).toLocaleString('en-US');
}

export function everyoneConfirmCopy(kind: 'everyone' | 'here', memberCount: number): { title: string; message: string; confirmLabel: string } {
    const n = formatCount(memberCount);
    return {
        title: i18n.t('Mention everyone?'),
        message: kind === 'everyone'
            ? i18n.t('This will notify {n} members.', { n })
            : i18n.t('@here notifies every member who is online right now — up to {n} people.', { n }),
        confirmLabel: i18n.t('Send to everyone'),
    };
}

// ── Impact landing ──────────────────────────────────────────────────────────

/**
 * Which ONE row lands with an impact. Armed by the send with the row key of
 * the own message it just appended (utils/messageEntrance.ts messageRowKey —
 * `c:<client_msg_id>`, which only this device's own rows carry), shown only
 * while that row is ENTERING (so never on a re-render after the entrance,
 * never on a history load), and spent when the entrance ends.
 */
export interface ImpactSlot {
    arm(rowKey: string): void;
    isImpacting(rowKey: string, entering: boolean): boolean;
    spend(rowKey: string): void;
    armed(): string | null;
}

export function createImpactSlot(): ImpactSlot {
    let key: string | null = null;
    return {
        arm(k) { key = k; },
        isImpacting(k, entering) { return entering && key !== null && k === key; },
        spend(k) { if (key === k) key = null; },
        armed: () => key,
    };
}

/** The row key an own send carries (mirror of messageEntrance.messageRowKey). */
export const ownRowKey = (clientMsgId: string): string => `c:${clientMsgId}`;

// ── Disabled-send spam ──────────────────────────────────────────────────────

/** Clicks on the greyed-out send button that must land inside WINDOW_MS. */
export const SPAM_FIRST_AT = 5;
export const SPAM_WINDOW_MS = 2000;
/** Further clicks (each within STREAK_GAP_MS of the last) per escalation step. */
export const SPAM_STEP = 4;
/** A pause longer than this ends the streak. */
export const SPAM_STREAK_GAP_MS = 1500;
/** After the last stage, the button ignores the joke for this long. */
export const SPAM_COOLDOWN_MS = 10_000;

export type SpamStage = 'wobble' | 'sulk' | 'keys';
const STAGES: readonly SpamStage[] = ['wobble', 'sulk', 'keys'];

export interface SendSpamTracker {
    /** Record one click at `now`; returns the stage that STARTS on this click, or null. */
    click(now: number): SpamStage | null;
    /** Forget everything (conversation switch, a real send). */
    reset(): void;
}

export function createSendSpamTracker(): SendSpamTracker {
    let times: number[] = [];
    let streak = 0;          // clicks in the current streak
    let stage = -1;          // index into STAGES reached in this streak
    let stageAt = 0;         // streak count when `stage` was reached
    let coolUntil = 0;
    const reset = () => { times = []; streak = 0; stage = -1; stageAt = 0; };
    return {
        click(now) {
            if (now < coolUntil) return null;
            const last = times[times.length - 1];
            if (last !== undefined && now - last > SPAM_STREAK_GAP_MS) reset();
            times.push(now);
            times = times.filter(t => now - t <= SPAM_WINDOW_MS);
            streak += 1;
            let next: number | null = null;
            if (stage < 0) {
                if (times.length >= SPAM_FIRST_AT) next = 0;
            } else if (stage < STAGES.length - 1 && streak - stageAt >= SPAM_STEP) {
                next = stage + 1;
            }
            if (next === null) return null;
            stage = next;
            stageAt = streak;
            if (stage === STAGES.length - 1) {
                coolUntil = now + SPAM_COOLDOWN_MS;
                const s = STAGES[stage];
                reset();
                return s;
            }
            return STAGES[stage];
        },
        reset,
    };
}

/** What the little bubble over the send button says, per stage (3 lines each, rotating). */
export const SEND_SPAM_LINES: Record<SpamStage, readonly string[]> = {
    wobble: ['Nothing to send.', 'Still empty.', 'Type first.'],
    sulk: ['Clicking harder won’t help.', 'It’s still empty.', 'The button is not the problem.'],
    keys: ['You have to write something first.', 'Empty envelope. Try words.', 'I’ll carry it once there’s something in it.'],
};

// ── ↑ with nothing to edit ──────────────────────────────────────────────────

export const ARROW_UP_NOTHING_LINES: readonly string[] = [
    i18n.msg('nothing of yours to edit yet'),
    i18n.msg('↑ edits your last message, once there is one'),
    i18n.msg('no recent message of yours here'),
];

// ── Big paste ───────────────────────────────────────────────────────────────

/** A single text paste at least this long gets the chip (once per session). */
export const BIG_PASTE_CHARS = 2000;

export const BIG_PASTE_LINES: readonly string[] = [
    i18n.msg('That’s a lot of text.'),
    i18n.msg('Big paste. Still encrypted, all of it.'),
    i18n.msg('Hope they like reading.'),
];

export function isBigPaste(pastedLength: number): boolean {
    return pastedLength >= BIG_PASTE_CHARS;
}

let bigPasteShown = false;
/** Once per app session (module lifetime — ChatPane remounts per conversation). */
export function claimBigPasteChip(pastedLength: number): boolean {
    if (bigPasteShown || !isBigPaste(pastedLength)) return false;
    bigPasteShown = true;
    return true;
}
/** Test hook. */
export function __resetBigPasteChip(): void { bigPasteShown = false; }

// ── Character limit ─────────────────────────────────────────────────────────

/** The remaining-characters counter shows from this fraction of the cap. */
export const COUNTER_FROM = 0.9;

export interface CounterState { remaining: number; full: boolean }

/** The near-limit counter, or null while the draft is comfortably short. */
export function charCounter(length: number, max: number): CounterState | null {
    if (max <= 0 || length < Math.floor(max * COUNTER_FROM)) return null;
    const remaining = Math.max(0, max - length);
    return { remaining, full: remaining === 0 };
}

// ── Clock-gated send touches ────────────────────────────────────────────────

/** A send in the first minute of an hour (hh:00:00 – hh:00:59, local). */
export function isOnTheHour(d: Date): boolean {
    return d.getMinutes() === 0;
}

export const ON_THE_HOUR_LINES: readonly string[] = [
    i18n.msg('Right on the hour.'),
    i18n.msg('Sent at exactly :00.'),
    i18n.msg('Top of the hour. Nice timing.'),
];

/** Local calendar day stamp (y*10000 + m*100 + d). */
export function localDayStamp(d: Date): number {
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

/** Is `now` on a later local day than the last first-send (or is there none)? */
export function isFirstSendOfDay(lastMs: number | null | undefined, now: Date): boolean {
    if (typeof lastMs !== 'number' || !Number.isFinite(lastMs) || lastMs <= 0) return true;
    const last = new Date(lastMs);
    // A clock that moved backwards counts as "same day" — fail quiet.
    if (last.getTime() > now.getTime()) return false;
    return localDayStamp(now) !== localDayStamp(last);
}

export const FIRST_TODAY_MORNING_LINES: readonly string[] = [
    i18n.msg('Good morning.'),
    i18n.msg('Morning. First one’s out.'),
    i18n.msg('And the day begins.'),
];

export const FIRST_TODAY_LINES: readonly string[] = [
    i18n.msg('First message today.'),
    i18n.msg('That’s today’s first.'),
    i18n.msg('Day’s first message, out.'),
];

/** The pool for a first send at `d`: "Good morning" only before noon. */
export function firstTodayPool(d: Date): readonly string[] {
    const h = d.getHours();
    return h >= 5 && h < 12 ? FIRST_TODAY_MORNING_LINES : FIRST_TODAY_LINES;
}

// ── Rare touches (owner 2026-10-31) ─────────────────────────────────────────
// A daily greeting stops being a touch and turns into a notification, so the
// first send of the day only gets one once in a while, and the rest are rarer.

/** The chance the day's first send gets its ripple and line: about one day in eight. */
export const FIRST_TODAY_CHANCE = 1 / 8;
/** The chance any one send gets a passing placeholder line. */
export const RARE_SEND_LINE_CHANCE = 1 / 400;
/** The chance any one send gets the amber rings, off the hour. */
export const RARE_SEND_CHIME_CHANCE = 1 / 900;

export const RARE_SEND_LINES: readonly string[] = [
    i18n.msg('Off it goes.'),
    i18n.msg('And just like that.'),
    i18n.msg('Another one.'),
    i18n.msg('Sent. Carry on.'),
    i18n.msg('One more for the pile.'),
    i18n.msg('Gone. Edit still works.'),
];

/**
 * A number in [0, 1) from the Web Crypto generator. Nothing here needs it to be unguessable (it picks a joke line), but
 * Math.random made CodeQL trace "insecure randomness" from these picks into every password/userId prop in the app
 * (32 false alerts on the public repo, 2026-12-11), so the app's cosmetic picks use this instead.
 */
export function uiRandom(): number {
    const a = new Uint32Array(1);
    globalThis.crypto.getRandomValues(a);
    return a[0] / 0x1_0000_0000;
}

/** A roll against `chance`. `rand` is injected so tests are not random. */
export function rollRare(chance: number, rand: () => number = uiRandom): boolean {
    return rand() < chance;
}

/** A line from `pool`, by `rand`. */
export function pickLine(pool: readonly string[], rand: () => number = uiRandom): string {
    // Pool lines are msg()-marked English: show the picked one in the app language.
    return i18n.tDynamic(pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))]);
}

/** Every line this module can show, for the doctrine checks in the test. */
export const COMPOSER_FUN_POOLS: Record<string, readonly string[]> = {
    SEND_SPAM_WOBBLE: SEND_SPAM_LINES.wobble,
    SEND_SPAM_SULK: SEND_SPAM_LINES.sulk,
    SEND_SPAM_KEYS: SEND_SPAM_LINES.keys,
    ARROW_UP_NOTHING_LINES,
    BIG_PASTE_LINES,
    ON_THE_HOUR_LINES,
    FIRST_TODAY_MORNING_LINES,
    FIRST_TODAY_LINES,
    RARE_SEND_LINES,
};
