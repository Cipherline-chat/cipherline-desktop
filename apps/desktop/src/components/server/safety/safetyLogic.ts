/**
 * Pure logic behind the Safety screens (docs/design/moderation-ux/SPEC.md 5.1 to 5.3, 5.11): the Finish-setting-up
 * checklist, the Needs attention rows, the protection-level cards, the four module summaries, the join-check sentences,
 * the `mod` PUT body builders and the wizard's role / mod-log requests. No React, no network: every rule that can be a
 * function is one, so it is tested in node.
 *
 * UX only. The API validates every value again; these builders just refuse to send what it would refuse.
 */
import { SLUR_PROMPT } from '../../../utils/rules/slurRecommendation';
import { Permissions } from '@cipherline/shared';
import { formatDateTime } from '../../../utils/a11y/timeFormat';
import {
    LEVEL_COPY, PROTECTION_LEVELS, changedFromPreset, joinSummary,
    type GeneratedNameCheck, type HoneypotAction, type JoinCheckHit, type ModConfigLite, type ModHoneypot, type ModJoinChecks, type ModLogs, type ModSpam,
    type ProtectionLevel, type SafetySettings, type SafetyView,
} from '../../../utils/safety';
import type { ModuleTone } from '../kit/ModKit';
import * as i18n from '../../../i18n';

// ── Defaults for the `mod` document (an API that predates it sends none) ────────────────────────

export const DEFAULT_JOIN_CHECKS: ModJoinChecks = {
    created_within_hours: 0, created_between: null, name_patterns: [], generated_name: { enabled: false, checks: [] }, on_hit: 'refuse',
};
export const DEFAULT_HONEYPOT: ModHoneypot = { channel_id: null, action: 'quarantine', duration_s: 86400, cleanup_window_s: 3600 };
export const DEFAULT_LOGS: ModLogs = { mod_log_channel_id: null, categories: { moderation: true, invites: false, safety: true, settings: false }, include_automated: true, edits_deletes: false };
/** Spam rules start OFF and, when switched on, in Test only mode: nobody is punished until the owner says so. */
export const DEFAULT_SPAM: ModSpam = {
    flood: { enabled: false, messages: 5, window_s: 10, action: 'alert', timeout_s: 60, test_only: true },
    reaction_spam: { enabled: false, reactions: 10, window_s: 10, action: 'alert', timeout_s: 60, test_only: true },
};

/** The moderation document with every missing piece defaulted, so screens never branch on `undefined`. */
export function modConfigOf(view: Pick<SafetyView, 'mod'> | null | undefined): ModConfigLite {
    const c = view?.mod?.config ?? {};
    return {
        join_checks: { ...DEFAULT_JOIN_CHECKS, ...(c.join_checks ?? {}), generated_name: { ...DEFAULT_JOIN_CHECKS.generated_name, ...(c.join_checks?.generated_name ?? {}) } },
        honeypot: { ...DEFAULT_HONEYPOT, ...(c.honeypot ?? {}) },
        logs: { ...DEFAULT_LOGS, ...(c.logs ?? {}), categories: { ...DEFAULT_LOGS.categories, ...(c.logs?.categories ?? {}) } },
        spam: { flood: { ...DEFAULT_SPAM.flood, ...(c.spam?.flood ?? {}) }, reaction_spam: { ...DEFAULT_SPAM.reaction_spam, ...(c.spam?.reaction_spam ?? {}) } },
        ai_changes: c.ai_changes === 'blocked' ? 'blocked' : 'allowed',
    };
}

const NOTE_ACTION: Record<string, string> = { timeout: 'times them out', kick: 'removes them', ban: 'bans them' };

/** "At 3 warnings the automation “Kick at 3 warnings” removes them, so the built-in step there does not run." One line per taken-over step. */
export function ladderNoteLines(view: Pick<SafetyView, 'mod'> | null | undefined): string[] {
    const notes = view?.mod?.ladder_notes;
    if (!Array.isArray(notes)) return [];
    return notes.flatMap((n) => (n && typeof n.automation === 'string' && Number.isInteger(n.count)
        ? [`At ${n.count} warning${n.count === 1 ? '' : 's'} the automation “${n.automation.slice(0, 80)}” ${NOTE_ACTION[n.action] ?? 'acts'}, so the built-in step there does not run.`]
        : []));
}

export const modWarnings = (view: Pick<SafetyView, 'mod'> | null | undefined): string[] => (Array.isArray(view?.mod?.warnings) ? view!.mod!.warnings.filter(w => typeof w === 'string') : []);

// ── Pages ───────────────────────────────────────────────────────────────────────────────────────

export type SafetyPage = 'home' | 'join' | 'spam' | 'rogue' | 'dm' | 'recovery' | 'bansync';
/** Where a settings-search result lands on the Safety page: one of its sub-pages, or a section of the home page scrolled into view. */
export type SafetyTarget = Exclude<SafetyPage, 'home'> | 'level' | 'mods' | 'logs';
/** The home-page heading each section target scrolls to. */
export const SAFETY_SECTION_HEADING: Record<'level' | 'mods' | 'logs', string> = { level: 'ms-level-h', mods: 'ms-sec-mods', logs: 'ms-sec-logs' };
export type SafetyTabId = 'rules' | 'moderation' | 'members' | 'audit' | 'roles' | 'welcome' | 'automations';
export type WizardStepId = 'kind' | 'join' | 'rules' | 'mods' | 'modlog' | 'done';

/** Where a click goes. The root decides how (page state, wizard, the lead's `onGoToTab`, the inbox). */
export type GoTo =
    | { kind: 'page'; page: SafetyPage }
    | { kind: 'tab'; tab: SafetyTabId }
    | { kind: 'wizard'; step?: WizardStepId }
    | { kind: 'inbox' }
    | { kind: 'endLockdown' }
    /** Open Rules & filters with "Block slurs" already selected in the draft (nothing is saved until the person presses Save). */
    | { kind: 'slurFilter' };

export const PAGE_TITLE: Record<SafetyPage, string> = {
    get home() { return i18n.t('Safety'); }, get join() { return i18n.t('Join checks'); }, get spam() { return i18n.t('Spam and raids'); }, get rogue() { return i18n.t('Rogue-moderator protection'); }, get dm() { return i18n.t('DM and friend-request safety'); }, get recovery() { return i18n.t('Undo and recovery'); },
    get bansync() { return i18n.t('Ban sync'); },
};

// ── Finish setting up ───────────────────────────────────────────────────────────────────────────

export interface ChecklistItem { id: 'setup' | 'rules' | 'level' | 'join' | 'trap' | 'modlog'; label: string; done: boolean; go: GoTo }

export const joinChecksActive = (jc: ModJoinChecks): boolean =>
    jc.created_within_hours > 0 || jc.created_between !== null || jc.name_patterns.length > 0 || (jc.generated_name.enabled && jc.generated_name.checks.length > 0);

/** Standard gates (age, email, puzzle, approval) OR the extra checks: is anything checked at the door? */
export const joinGateOn = (s: SafetySettings, jc: ModJoinChecks): boolean =>
    s.join.min_account_age_hours > 0 || s.join.pow_difficulty > 0 || s.join.approval !== 'off' || joinChecksActive(jc);

/** The six items, each "done" from REAL data (never a local flag), with the place that finishes it. */
export function checklistItems(view: SafetyView): ChecklistItem[] {
    const mod = modConfigOf(view);
    return [
        { id: 'setup', label: i18n.t('Run safety setup'), done: view.wizard_completed, go: { kind: 'wizard' } },
        { id: 'rules', label: i18n.t('Write server rules'), done: view.rules.length > 0, go: { kind: 'tab', tab: 'rules' } },
        { id: 'level', label: i18n.t('Choose a protection level'), done: view.configured, go: { kind: 'page', page: 'home' } },
        { id: 'join', label: i18n.t('Turn on join checks'), done: joinGateOn(view.settings, mod.join_checks), go: { kind: 'page', page: 'join' } },
        { id: 'trap', label: i18n.t('Set a trap channel'), done: !!mod.honeypot.channel_id, go: { kind: 'page', page: 'spam' } },
        { id: 'modlog', label: i18n.t('Make a private #mod-log'), done: !!mod.logs.mod_log_channel_id, go: { kind: 'wizard', step: 'modlog' } },
    ];
}

export function checklistProgress(items: ChecklistItem[]): { done: number; total: number; pct: number } {
    const done = items.filter(i => i.done).length;
    return { done, total: items.length, pct: items.length ? Math.round((done / items.length) * 100) : 100 };
}

/** The card shows until everything is done or the owner hides it (per device, per server). */
export const checklistVisible = (items: ChecklistItem[], hidden: boolean): boolean => !hidden && items.some(i => !i.done);

/** Key under which "hide this card" is remembered. Classified in services/backupRegistry.ts. */
export const checklistHiddenKey = (userId: string, serverId: string): string => `cipherline_safety_checklist_hidden_${userId}_${serverId}`;

// ── Needs attention ─────────────────────────────────────────────────────────────────────────────

export interface AttentionBody {
    total?: number; pending_join_requests?: number; open_reports?: number; lockdown_active?: boolean; lockdown_until?: string | null;
    paused_automations?: Array<{ id?: string; name?: string; paused_reason?: string }>;
    runner_error_streaks?: Array<{ id?: string; name?: string; failures?: number }>;
    schedules_running_low?: unknown[];
}

export interface AttentionRow { id: string; title: string; cause: string; fix: string | null; go: GoTo | null; /** The row can be dismissed ("Not now"); the host decides what that remembers. */ dismissible?: boolean }

const plural = (n: number, one: string, many: string = one + 's'): string => `${n} ${n === 1 ? one : many}`;
const int = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);

/** A paused automation's reason code in plain words. Unknown codes never leak through as raw text. */
export function pausedCause(reason: string | undefined): string {
    const r = (reason ?? '').toUpperCase();
    if (r.includes('ROLE_ABOVE')) return 'A role it hands out now ranks above the person who set it up.';
    if (r.includes('RATE')) return 'It ran too often and paused itself to protect the server.';
    if (r.includes('DANGEROUS')) return 'It tried to hand out a powerful role, which automations never may.';
    if (r.includes('AUTHORITY') || r.includes('EDITOR')) return 'The person who set it up no longer has the power it needs.';
    return 'It paused itself. Open it to see why.';
}

const WARNING_ROWS: Record<string, { title: string; cause: string }> = {
    MOD_LOG_CHANNEL_VISIBLE_TO_ALL: { get title() { return i18n.t('Your mod-log channel is visible to everyone'); }, cause: 'It is only private if the channel is. Make it visible to moderators only.' },
    MOD_LOG_CHANNEL_MISSING: { get title() { return i18n.t('Your mod-log channel is gone'); }, cause: 'The channel was deleted, so moderation lines have nowhere to go.' },
};

/**
 * The Needs attention card's rows from `GET needs-attention` plus the `mod.warnings`. Each row: the problem in bold, a plain
 * cause, ONE fix. `canOpenInbox` is whether the host passed an inbox opener; `fullAccess` is a manager (a limited moderator
 * only sees rows they can act on from here: the inbox and the lockdown).
 */
export function attentionRows(body: AttentionBody | null, warnings: string[], opts: { canOpenInbox: boolean; fullAccess: boolean; slurPrompt?: boolean }): AttentionRow[] {
    const rows: AttentionRow[] = [];
    const b = body ?? {};
    const inbox: GoTo | null = opts.canOpenInbox ? { kind: 'inbox' } : null;
    const joins = int(b.pending_join_requests);
    if (joins > 0) rows.push({ id: 'joins', title: i18n.t('{joins} waiting to join', { joins: plural(joins, 'person is', 'people are') }), cause: 'They are in the Moderation inbox. Let them in or turn them away.', fix: inbox ? 'Review' : null, go: inbox });
    const reports = int(b.open_reports);
    if (reports > 0) rows.push({ id: 'reports', title: i18n.t('{reports} to look at', { reports: plural(reports, 'report') }), cause: 'Members flagged messages. They are in the Moderation inbox.', fix: inbox ? 'Review' : null, go: inbox });
    if (b.lockdown_active) rows.push({ id: 'lockdown', title: i18n.t('The server is in lockdown'), cause: 'Joins are held and new members are read-only until it ends.', fix: 'End lockdown', go: { kind: 'endLockdown' } });
    if (opts.fullAccess) {
        for (const p of Array.isArray(b.paused_automations) ? b.paused_automations : []) {
            rows.push({ id: `paused:${p.id ?? p.name ?? rows.length}`, title: i18n.t('“{count}” is paused', { count: p.name ?? 'An automation' }), cause: pausedCause(p.paused_reason), fix: 'Fix in Automations', go: { kind: 'tab', tab: 'automations' } });
        }
        for (const s of Array.isArray(b.runner_error_streaks) ? b.runner_error_streaks : []) {
            rows.push({ id: `fail:${s.id ?? s.name ?? rows.length}`, title: i18n.t('“{count}” keeps failing', { count: s.name ?? 'An automation' }), cause: `It failed ${plural(int(s.failures) || 3, 'time')} in the last hour.`, fix: 'Open Automations', go: { kind: 'tab', tab: 'automations' } });
        }
        const low = Array.isArray(b.schedules_running_low) ? b.schedules_running_low.length : 0;
        if (low > 0) rows.push({ id: 'low', title: i18n.t('{low, plural, one {A repeating message is running low} other {# repeating messages are running low}}', { low }), cause: 'Open the schedule on any manager device to top it up.', fix: 'Open Automations', go: { kind: 'tab', tab: 'automations' } });
        for (const w of warnings) {
            const t = WARNING_ROWS[w];
            if (t) rows.push({ id: `warn:${w}`, title: t.title, cause: t.cause, fix: 'Fix', go: { kind: 'wizard', step: 'modlog' } });
        }
        if (opts.slurPrompt) rows.push({ id: SLUR_PROMPT.id, title: SLUR_PROMPT.title, cause: SLUR_PROMPT.cause, fix: SLUR_PROMPT.fix, go: { kind: 'slurFilter' }, dismissible: true });
    }
    return rows;
}

// ── Protection level cards ──────────────────────────────────────────────────────────────────────

export interface LevelCard { level: ProtectionLevel; label: string; blurb: string; recommended: boolean }

const LEVEL_BLURB: Record<ProtectionLevel, string> = {
    get off() { return i18n.t('No checks. Anyone with an invite joins.'); },
    get relaxed() { return i18n.t('You get a heads-up about raids. No join checks.'); },
    get balanced() { return i18n.t('Stops throwaway accounts and raids.'); },
    get strict() { return i18n.t('For big public servers. Newcomers face tougher checks.'); },
};

export const levelCards = (): LevelCard[] => PROTECTION_LEVELS.map(level => ({ level, label: LEVEL_COPY[level].label, blurb: LEVEL_BLURB[level], recommended: level === 'balanced' }));

/** "Balanced", or "Custom (based on Balanced)" once any knob differs. */
export const levelHeading = (level: ProtectionLevel, custom: boolean): string => (custom ? i18n.t('Custom (based on {label})', { label: LEVEL_COPY[level].label }) : LEVEL_COPY[level].label);

/** Which level change needs a confirm: Off always, and anything that would replace the owner's own numbers. */
export const levelChangeNeedsConfirm = (to: ProtectionLevel, custom: boolean): boolean => to === 'off' || custom;

// ── Changed-from-level count ────────────────────────────────────────────────────────────────────

/** Every knob path a level sets (the "Custom (based on …)" heading counts these). */
export const ADVANCED_PATHS = [
    'join.min_account_age_hours', 'join.pow_difficulty', 'join.approval', 'invites',
    'raid.mode', 'raid.joins_per_minute', 'raid.lockdown_minutes', 'lockdown.join_mode', 'lockdown.quarantine_recent', 'lockdown.slowmode_seconds',
    'antinuke.mode', 'antinuke.budgets.channel_delete', 'antinuke.budgets.role_delete', 'antinuke.budgets.kick', 'antinuke.budgets.ban', 'antinuke.budgets.purge', 'antinuke.budgets.permission_grant',
    'dm.friend_request_min_days', 'dm.pause_in_lockdown',
] as const;

/** How many knobs differ from the chosen level's preset: the fold's "N changed". */
export function changedCount(settings: SafetySettings, preset: SafetySettings | undefined): number {
    if (!preset) return 0;
    return ADVANCED_PATHS.filter(p => changedFromPreset(settings, preset, p)).length;
}

// ── The four protection modules (home) ──────────────────────────────────────────────────────────

export interface ModuleStatus { id: 'join' | 'spam' | 'rogue' | 'dm'; title: string; tone: ModuleTone; statusLabel: string; summary: string; page: SafetyPage }

const HIT_SENTENCE: Record<JoinCheckHit, string> = { refuse: 'turned away', queue: 'held for a moderator', alert: 'let in and the mods are told' };
export const HIT_LABEL: Record<JoinCheckHit, string> = { get refuse() { return i18n.t('Turn them away'); }, get queue() { return i18n.t('Wait in the Moderation inbox'); }, get alert() { return i18n.t('Let in and tell mods'); } };

export function moduleStatuses(view: SafetyView): ModuleStatus[] {
    const s = view.settings;
    const mod = modConfigOf(view);
    const jc = mod.join_checks;
    const extra = joinCheckSentences(jc).length;
    const joinOn = joinGateOn(s, jc);
    const raid = s.raid;
    const raidSentence = raid.mode === 'off' ? 'Nothing happens when lots of people join at once.'
        : raid.mode === 'alert' ? `Moderators are told when ${raid.joins_per_minute} or more join in a minute.`
            : `${raid.joins_per_minute} or more joins in a minute lock the server down for ${raid.lockdown_minutes} minutes.`;
    const trap = mod.honeypot.channel_id ? ' A trap channel is set.' : '';
    const dm = s.dm;
    return [
        {
            id: 'join', title: i18n.t('Join checks'), page: 'join', tone: joinOn ? 'on' : 'off', statusLabel: joinOn ? 'On' : 'Off',
            summary: (extra ? i18n.t('{capital}. Plus {extra}: those people are {HIT_SENTENCE}.', { capital: capital(joinSummary(s)), extra: plural(extra, 'extra check'), HIT_SENTENCE: HIT_SENTENCE[jc.on_hit] }) : i18n.t('{capital}.', { capital: capital(joinSummary(s)) })),
        },
        { id: 'spam', title: i18n.t('Spam and raids'), page: 'spam', tone: raid.mode === 'off' && !mod.honeypot.channel_id ? 'off' : 'on', statusLabel: raid.mode === 'off' && !mod.honeypot.channel_id ? 'Off' : 'On', summary: raidSentence + trap },
        {
            id: 'rogue', title: i18n.t('Rogue-moderator protection'), page: 'rogue',
            tone: s.antinuke.mode === 'alert' ? 'test' : 'on', statusLabel: s.antinuke.mode === 'alert' ? 'Alert only' : s.antinuke.mode === 'freeze' ? 'Stops them' : 'Strips roles',
            summary: s.antinuke.mode === 'alert' ? i18n.t('A moderator who deletes or bans too much is only reported to you.')
                : s.antinuke.mode === 'freeze' ? i18n.t('A moderator who goes over a limit is stopped for an hour and you are told.')
                    : i18n.t('A moderator who goes over a limit is stopped, loses powerful roles, and you are told.'),
        },
        {
            id: 'dm', title: i18n.t('DM and friend-request safety'), page: 'dm', tone: dm.friend_request_min_days > 0 || dm.pause_in_lockdown ? 'on' : 'off', statusLabel: dm.friend_request_min_days > 0 ? 'On' : dm.pause_in_lockdown ? 'Lockdown only' : 'Off',
            summary: dm.friend_request_min_days > 0 ? i18n.t('Newcomers wait {friend_request_min_days} before they can send a friend request to members.', { friend_request_min_days: plural(dm.friend_request_min_days, 'day') })
                : dm.pause_in_lockdown ? i18n.t('Friend requests between members pause during a lockdown.') : i18n.t('Anyone in the server can send a friend request.'),
        },
    ];
}

const capital = (t: string): string => (t ? t[0].toUpperCase() + t.slice(1) : t);

// ── Join checks: sentences and builders ─────────────────────────────────────────────────────────

export const GENERATED_CHECK_LABEL: Record<GeneratedNameCheck, string> = {
    get trailing_digits() { return i18n.t('Digits at the end'); }, word_word_digits: 'word_word_123', get random_letters() { return i18n.t('Random letters'); }, get hex_run() { return i18n.t('Long hex run'); },
};
export const GENERATED_CHECKS = Object.keys(GENERATED_CHECK_LABEL) as GeneratedNameCheck[];

const shortDate = (iso: string | null): string => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isNaN(t) ? 'any date' : formatDateTime(t, 'en', { day: 'numeric', month: 'short' });
};

/** One plain sentence per active extra check, for the module card and the page header. */
export function joinCheckSentences(jc: ModJoinChecks): string[] {
    const out: string[] = [];
    if (jc.created_within_hours > 0) out.push(`account made in the last ${hoursPhrase(jc.created_within_hours)}`);
    if (jc.created_between) out.push(`account made between ${shortDate(jc.created_between.from)} and ${shortDate(jc.created_between.to)}`);
    if (jc.generated_name.enabled && jc.generated_name.checks.length) out.push(`name looks auto-generated (${jc.generated_name.checks.map(c => GENERATED_CHECK_LABEL[c]).join(', ')})`);
    if (jc.name_patterns.length) out.push(`name matches ${plural(jc.name_patterns.length, 'pattern')}`);
    return out;
}

export function hoursPhrase(h: number): string {
    return h % 24 === 0 ? plural(h / 24, 'day') : plural(h, 'hour');
}

export const JOIN_HOURS_MAX = 2160;
export const NAME_PATTERNS_MAX = 100;

/** Trim, drop blanks and duplicates, refuse a pattern with no real character (only * or ?) or over 64 chars. */
export function cleanNamePatterns(raw: string[]): { patterns: string[]; error: string | null } {
    const seen = new Set<string>();
    const patterns: string[] = [];
    let error: string | null = null;
    for (const r of raw) {
        const p = r.trim();
        if (!p) continue;
        if (p.length > 64) { error = 'Each pattern can be up to 64 characters.'; continue; }
        if (!/[^*?\s]/.test(p)) { error = 'A pattern needs at least one real character, not only * or ?.'; continue; }
        const k = p.normalize('NFKC').toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        patterns.push(p);
    }
    if (patterns.length > NAME_PATTERNS_MAX) { error = `At most ${NAME_PATTERNS_MAX} patterns.`; patterns.length = NAME_PATTERNS_MAX; }
    return { patterns, error };
}

/** `PUT safety` body for a change to the extra join checks. Sub-objects are sent WHOLE (the API replaces keys one level down). */
export function buildJoinChecksPut(current: ModJoinChecks, change: Partial<ModJoinChecks>): { mod: { join_checks: Partial<ModJoinChecks> } } {
    const next: Partial<ModJoinChecks> = { ...change };
    if (next.created_within_hours !== undefined) next.created_within_hours = Math.max(0, Math.min(JOIN_HOURS_MAX, Math.trunc(next.created_within_hours)));
    if (next.name_patterns) next.name_patterns = cleanNamePatterns(next.name_patterns).patterns;
    if (next.generated_name) next.generated_name = { enabled: next.generated_name.enabled, checks: [...new Set(next.generated_name.checks)] };
    void current;
    return { mod: { join_checks: next } };
}

export const HONEYPOT_ACTIONS: Array<{ id: HoneypotAction; label: string; hint: string }> = [
    { id: 'quarantine', get label() { return i18n.t('Quarantine'); }, get hint() { return i18n.t('Timed out for 28 days until a moderator looks. Survives leaving and rejoining.'); } },
    { id: 'timeout', get label() { return i18n.t('Time out'); }, get hint() { return i18n.t('Timed out for the length below.'); } },
    { id: 'kick', get label() { return i18n.t('Kick'); }, get hint() { return i18n.t('Removed. They can come back with a new invite.'); } },
    { id: 'ban', get label() { return i18n.t('Ban'); }, get hint() { return i18n.t('Banned from the server.'); } },
];
export const CLEANUP_WINDOWS: Array<{ value: string; label: string }> = [
    { value: '0', get label() { return i18n.t('Keep their messages'); } }, { value: '3600', get label() { return i18n.t('Delete the last hour'); } }, { value: '86400', get label() { return i18n.t('Delete the last day'); } }, { value: '604800', get label() { return i18n.t('Delete the last week'); } },
];
export const HONEYPOT_DURATION = { min: 60, max: 2_419_200 };

export function buildHoneypotPut(change: Partial<ModHoneypot>): { mod: { honeypot: Partial<ModHoneypot> } } {
    const next = { ...change };
    if (next.duration_s !== undefined) next.duration_s = Math.max(HONEYPOT_DURATION.min, Math.min(HONEYPOT_DURATION.max, Math.trunc(next.duration_s)));
    return { mod: { honeypot: next } };
}

/** Same ranges the API validates (MOD_LIMITS in the API's mod-config types). Used for the inline number fields. */
export const SPAM_LIMITS = { flood: { min: 2, max: 30 }, reactions: { min: 3, max: 50 }, window: { min: 3, max: 60 }, timeout: { min: 60, max: 86_400 } } as const;
export type SpamRuleId = 'flood' | 'reaction_spam';

const clampTo = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Math.trunc(v)));

/** A `mod.spam.<rule>` PUT body. Numbers are clamped into the API's ranges so the save never bounces on a typo. */
export function buildSpamPut(rule: SpamRuleId, change: Partial<ModSpam['flood'] & ModSpam['reaction_spam']>): { mod: { spam: Record<string, Record<string, unknown>> } } {
    const next: Record<string, unknown> = { ...change };
    const count = rule === 'flood' ? SPAM_LIMITS.flood : SPAM_LIMITS.reactions;
    const key = rule === 'flood' ? 'messages' : 'reactions';
    if (typeof next[key] === 'number') next[key] = clampTo(next[key] as number, count.min, count.max);
    if (typeof next.window_s === 'number') next.window_s = clampTo(next.window_s, SPAM_LIMITS.window.min, SPAM_LIMITS.window.max);
    if (typeof next.timeout_s === 'number') next.timeout_s = clampTo(next.timeout_s, SPAM_LIMITS.timeout.min, SPAM_LIMITS.timeout.max);
    return { mod: { spam: { [rule]: next } } };
}

const spanText = (secs: number): string => {
    if (secs >= 3600 && secs % 3600 === 0) return (secs === 3600 ? i18n.t('{count} hour', { count: secs / 3600 }) : i18n.t('{count} hours', { count: secs / 3600 }));
    if (secs >= 60 && secs % 60 === 0) return (secs === 60 ? i18n.t('{count} minute', { count: secs / 60 }) : i18n.t('{count} minutes', { count: secs / 60 }));
    return i18n.t('{secs} seconds', { secs });
};

/** What a spam rule does when it trips, as the "Then" half of its sentence. */
export function spamOutcomeText(r: ModSpam['flood'] | ModSpam['reaction_spam']): string {
    if (r.test_only) return i18n.t('Only tell the mods. Nobody is punished while Test only is on.');
    if (r.action === 'timeout') return i18n.t('Time them out for {spanText} and tell the mods.', { spanText: spanText(r.timeout_s) });
    return i18n.t('Only tell the mods.');
}

/** A `mod.logs` PUT body (channel, categories, automated rows, the Tier B preference). */
export function buildLogsPut(change: Partial<Omit<ModLogs, 'categories'>> & { categories?: Partial<ModLogs['categories']> }): { mod: { logs: Record<string, unknown> } } {
    return { mod: { logs: { ...change } } };
}

/** Log categories on the Log channels page, in the design's order. `settings` rows need the 20261203 SQL on the server. */
export const LOG_CATEGORIES: Array<{ id: 'moderation' | 'invites' | 'safety' | 'settings'; label: string; hint: string }> = [
    { id: 'moderation', get label() { return i18n.t('Moderation actions'); }, get hint() { return i18n.t('Warnings, time-outs, kicks, bans, purges and trap-channel catches.'); } },
    { id: 'safety', get label() { return i18n.t('Safety events'); }, get hint() { return i18n.t('Lockdowns, spam and flood catches.'); } },
    { id: 'invites', get label() { return i18n.t('Invites'); }, get hint() { return i18n.t('Invites made, used and revoked.'); } },
    { id: 'settings', get label() { return i18n.t('Server settings'); }, get hint() { return i18n.t('When safety or rule settings change. Who changed them, never the values.'); } },
];

export const buildAiChangesPut = (v: 'allowed' | 'blocked'): { mod: { ai_changes: 'allowed' | 'blocked' } } => ({ mod: { ai_changes: v } });

export const buildModLogPut = (channelId: string | null): { mod: { logs: { mod_log_channel_id: string | null } } } => ({ mod: { logs: { mod_log_channel_id: channelId } } });

/** "When anyone posts in #do-not-post -> Ban and delete their last hour." */
export function honeypotSentence(h: ModHoneypot, channelName: string | null): string {
    if (!h.channel_id) return 'No trap channel yet.';
    const act = h.action === 'quarantine' ? 'quarantine them' : h.action === 'timeout' ? 'time them out' : h.action === 'kick' ? 'kick them' : 'ban them';
    const clean = h.cleanup_window_s === 0 ? '' : ` and delete their messages from the last ${h.cleanup_window_s === 3600 ? 'hour' : h.cleanup_window_s === 86400 ? 'day' : 'week'}`;
    return `When anyone posts in ${channelName ? `#${channelName}` : 'the trap channel'}: ${act}${clean}.`;
}

// ── Wizard: steps, roles and the private mod-log ────────────────────────────────────────────────

export const WIZARD_STEPS: Array<{ id: WizardStepId; label: string }> = [
    { id: 'kind', get label() { return i18n.t('Kind of server'); } }, { id: 'join', get label() { return i18n.t('Who can join'); } }, { id: 'rules', get label() { return i18n.t('Rules'); } },
    { id: 'mods', get label() { return i18n.t('Your mods'); } }, { id: 'modlog', get label() { return i18n.t('Mod-log'); } }, { id: 'done', get label() { return i18n.t('Done'); } },
];

export type ModsChoice = 'create' | 'existing' | 'none';
export interface WizardExtras { mods: ModsChoice | null; existingRoleId: string | null; modlog: 'create' | 'skip' | null }

/** The step's own title and what it is for. */
export const STEP_COPY: Record<WizardStepId, { title: string; subtitle: string }> = {
    kind: { get title() { return i18n.t('What kind of server is this?'); }, get subtitle() { return i18n.t('We pick sensible protection for you. You can change all of this later in Safety.'); } },
    join: { get title() { return i18n.t('Who can join?'); }, get subtitle() { return i18n.t('Choose how people get in. These can be changed later.'); } },
    rules: { get title() { return i18n.t('Set some ground rules'); }, get subtitle() { return i18n.t('Optional. Pick a few starters or write your own. Members see these before they join.'); } },
    mods: { get title() { return i18n.t('Who are your mods?'); }, get subtitle() { return i18n.t('Moderators handle reports, warnings and people waiting to join.'); } },
    modlog: { get title() { return i18n.t('Make a private #mod-log?'); }, get subtitle() { return i18n.t('A channel only moderators can see, where the server writes who did what.'); } },
    done: { get title() { return i18n.t('You’re all set'); }, subtitle: '' },
};

/** `startAt` for a deep link (the checklist's mod-log item): earlier steps are simply behind you. */
export const stepIndex = (id: WizardStepId): number => Math.max(0, WIZARD_STEPS.findIndex(s => s.id === id));

/** Next is allowed unless the step is half answered (an "existing role" choice with no role picked). */
export function canAdvance(step: WizardStepId, x: WizardExtras): boolean {
    if (step === 'mods' && x.mods === 'existing' && !x.existingRoleId) return false;
    return true;
}

/**
 * The call permissions every moderator role we create carries: be in calls even where @everyone may not (CONNECT, START_CALLS, SPEAK, VIDEO,
 * SCREEN_SHARE, PRIORITY_SPEAKER), and moderate them (MODERATE_CALL_MEDIA = server mute / deafen / turn off someone's camera or share;
 * MANAGE_CALL_MEMBERS = move or disconnect someone). Without these a "Moderator" could not act on a call at all (owner, 2026-11-28).
 */
export const MODERATOR_CALL_BITS: bigint = Permissions.CONNECT | Permissions.START_CALLS | Permissions.SPEAK | Permissions.VIDEO | Permissions.SCREEN_SHARE
    | Permissions.PRIORITY_SPEAKER | Permissions.MODERATE_CALL_MEDIA | Permissions.MANAGE_CALL_MEMBERS;
/** The moderation permissions a Moderator role starts with. NEVER Administrator, Manage Server, Manage Roles or Manage Channels. */
export const MODERATOR_ROLE_BITS: bigint = Permissions.KICK_MEMBERS | Permissions.MUTE_MEMBERS | Permissions.MANAGE_MESSAGES | Permissions.VIEW_AUDIT_LOG | Permissions.MANAGE_NICKNAMES
    | MODERATOR_CALL_BITS;
export const FORBIDDEN_ROLE_BITS: bigint = Permissions.ADMINISTRATOR | Permissions.MANAGE_SERVER | Permissions.MANAGE_ROLES | Permissions.MANAGE_CHANNELS;

export const buildModeratorRoleBody = (): { name: string; permissions: string; mentionable: false } => {
    if ((MODERATOR_ROLE_BITS & FORBIDDEN_ROLE_BITS) !== 0n) throw new Error('Moderator role must not carry administrator-level permissions');
    return { name: i18n.t('Moderator'), permissions: MODERATOR_ROLE_BITS.toString(10), mentionable: false };
};

/**
 * Where a freshly made Moderator role should sit: above every other role (1000 over the highest), or null when it already is
 * the highest. Moderation refuses "an equal or higher role", and a new role lands at the bottom of the list, so without this a
 * server that already has "Regular" would get moderators who cannot warn or time out any Regular.
 */
export function moderatorRolePosition(roles: ReadonlyArray<{ role_id: string; position?: number; is_everyone?: boolean }>, modRoleId: string): number | null {
    const mine = roles.find(r => r.role_id === modRoleId)?.position ?? 0;
    const others = roles.filter(r => !r.is_everyone && r.role_id !== modRoleId).map(r => r.position ?? 0);
    if (!others.length) return null;
    const top = Math.max(...others);
    return mine > top ? null : top + 1000;
}

/**
 * The private #mod-log create body: @everyone cannot see it; the Moderator role can see it and read its history. Overrides
 * ride WITH the create (one transaction), so the channel is never visible half-restricted.
 */
export function buildModLogChannelBody(everyoneRoleId: string | null, modRoleId: string | null): Record<string, unknown> {
    const overrides: Array<{ target_kind: 'role'; target_id: string; allow_bits: string; deny_bits: string }> = [];
    if (everyoneRoleId) overrides.push({ target_kind: 'role', target_id: everyoneRoleId, allow_bits: '0', deny_bits: Permissions.VIEW_CHANNEL.toString(10) });
    if (modRoleId) overrides.push({ target_kind: 'role', target_id: modRoleId, allow_bits: (Permissions.VIEW_CHANNEL | Permissions.READ_MESSAGE_HISTORY).toString(10), deny_bits: '0' });
    return { name: 'mod-log', kind: 'text', topic: 'Moderation log. Only moderators can see this channel.', ...(overrides.length ? { permission_overrides: overrides } : {}) };
}

export const buildTrapChannelBody = (): Record<string, unknown> => ({ name: 'do-not-post', kind: 'text', topic: 'Do not post here. This channel catches bots.' });

/** Who can see the mod-log, in words, for the step's hint. */
export function modLogAudience(x: WizardExtras, createdRoleName = 'Moderator'): string {
    if (x.mods === 'create') return `Only the ${createdRoleName} role, plus you and anyone with Administrator.`;
    if (x.mods === 'existing') return 'Only the role you picked, plus you and anyone with Administrator.';
    return 'Only you and anyone with Administrator. Give a role access later in the channel’s permissions.';
}

// ── Dotted paths into the settings tree ─────────────────────────────────────────────────────────

/** `nestPath('join.min_account_age_hours', 3)` -> `{ join: { min_account_age_hours: 3 } }` */
export function nestPath(path: string, value: unknown): Record<string, unknown> {
    const keys = path.split('.');
    return keys.reduceRight<unknown>((acc, k) => ({ [k]: acc }), value) as Record<string, unknown>;
}

export function getPath(o: unknown, path: string): unknown {
    return path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o);
}

// ── Who moderates (Safety home) ─────────────────────────────────────────────────────────────────

export interface ModRoleRow { role_id: string; name: string; permissions?: string; position?: number; is_everyone?: boolean }
export interface ModeratorRole { id: string; name: string; admin: boolean; abilities: string[]; calls: boolean; everyone: boolean }

const MOD_ABILITIES: Array<[bigint, string]> = [
    [Permissions.KICK_MEMBERS, 'Kick'], [Permissions.BAN_MEMBERS, 'Ban'], [Permissions.MUTE_MEMBERS, 'Time out'],
    [Permissions.MANAGE_MESSAGES, 'Delete messages'], [Permissions.VIEW_AUDIT_LOG, 'Audit log'],
];
const CALL_MOD = Permissions.MODERATE_CALL_MEDIA | Permissions.MANAGE_CALL_MEMBERS;
const ANY_MOD = Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS | Permissions.MUTE_MEMBERS | Permissions.MANAGE_MESSAGES | CALL_MOD;

/**
 * The roles that can moderate, highest first, with what each can do in words. Administrator counts as everything. @everyone holding a
 * moderation permission is listed too (flagged), because then EVERY member can moderate, which is almost always a mistake. `calls` is
 * true only when the role can both mute/deafen AND move/disconnect people in calls. Pure; the API is still the only judge of who may do what.
 */
export function moderatorRoles(roles: readonly ModRoleRow[]): ModeratorRole[] {
    const out: Array<ModeratorRole & { pos: number }> = [];
    for (const r of roles) {
        let bits: bigint;
        try { bits = BigInt(r.permissions ?? '0'); } catch { continue; }
        const admin = (bits & Permissions.ADMINISTRATOR) !== 0n;
        if (!admin && (bits & ANY_MOD) === 0n) continue;
        const calls = admin || (bits & CALL_MOD) === CALL_MOD;
        const abilities = admin ? ['Everything (Administrator)'] : MOD_ABILITIES.filter(([b]) => (bits & b) !== 0n).map(([, w]) => w);
        if (!admin && (bits & CALL_MOD) !== 0n) abilities.push(calls ? 'Calls' : 'Some call controls');
        out.push({ id: r.role_id, name: r.name, admin, abilities, calls, everyone: !!r.is_everyone, pos: r.position ?? 0 });
    }
    return out.sort((a, b) => b.pos - a.pos).map(({ pos: _pos, ...m }) => { void _pos; return m; });
}
