/**
 * Welcome & roles page logic (docs/plans/mod-automations-api.md sections 5 and 6, SPEC 5.13): the four settings sections the
 * page reads and saves (`GET automation-settings`, `PUT automation-settings/:section`), role menu list words, the
 * summaries each card shows, request builders and one error map. Pure (no React, no I/O): unit-tested in welcomeModel.test.ts.
 * Every builder sends the WHOLE section (the API validates it key by key and rejects unknown keys), carrying over the fields this
 * page does not edit (template ids, excluded channels, blocked roles, time zone) so a toggle never wipes them.
 */
import { validateActivitySettings, validateStickySettings, validateWelcomeSettings, type ActivitySettings, type OnboardingConfig, type StickyRoleSettings, type WelcomeSettings, type RoleMenu } from '@cipherline/shared';
import { mapAutomationError, type AutoError, type ChannelLite, type Names } from './automationsModel';

export type { ActivitySettings, OnboardingConfig, StickyRoleSettings, WelcomeSettings };

export interface SettingsView {
    pending_migration: boolean; activity: ActivitySettings; welcome: WelcomeSettings; sticky_roles: StickyRoleSettings; onboarding: OnboardingConfig;
}

export const DEFAULT_VIEW: SettingsView = {
    pending_migration: false,
    activity: { enabled: false, leaderboard: false, excluded_channel_ids: [], tz: 'UTC' },
    welcome: { enabled: false, on: 'join', channel_id: null, template_id: null, notice: true, variant_template_ids: [], role_ids: [] },
    sticky_roles: { enabled: false, window_days: 30, blocked_role_ids: [], restore_after_kick: false },
    onboarding: { enabled: false, questions: [] },
};

/** Fill anything the server left out so the page never reads `undefined.enabled`. */
export function normaliseView(raw: Partial<SettingsView> | null | undefined): SettingsView {
    return {
        pending_migration: !!raw?.pending_migration,
        activity: { ...DEFAULT_VIEW.activity, ...(raw?.activity ?? {}) },
        welcome: { ...DEFAULT_VIEW.welcome, ...(raw?.welcome ?? {}) },
        sticky_roles: { ...DEFAULT_VIEW.sticky_roles, ...(raw?.sticky_roles ?? {}) },
        onboarding: { ...DEFAULT_VIEW.onboarding, ...(raw?.onboarding ?? {}), questions: Array.isArray(raw?.onboarding?.questions) ? raw!.onboarding!.questions : [] },
    };
}

export type Section = 'welcome' | 'sticky_roles' | 'activity' | 'onboarding';

// ── Welcome ─────────────────────────────────────────────────────────────────────────────────────────

export const MOMENT_OPTIONS = [
    { value: 'join', label: 'Joins' }, { value: 'verified', label: 'Passes checks' }, { value: 'rules_accepted', label: 'Accepts rules' },
] as const;
export const MOMENT_WORD: Record<WelcomeSettings['on'], string> = { join: 'as soon as they join', verified: 'once they pass the join checks', rules_accepted: 'once they accept the rules' };

const list = (names: string[]): string => (names.length <= 1 ? names[0] ?? '' : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

export function welcomeSummary(w: WelcomeSettings, n: Names): string {
    if (!w.enabled) return 'Off. New members just arrive.';
    const bits: string[] = [];
    if (w.role_ids.length) bits.push(`Everyone gets ${list(w.role_ids.map(n.role))} ${MOMENT_WORD[w.on]}.`);
    else bits.push(`Runs ${MOMENT_WORD[w.on]}.`);
    if (w.channel_id) bits.push(`A card appears in ${n.channel(w.channel_id)}, drawn by each member's own app.`);
    return bits.join(' ');
}
export const welcomeBody = (cur: WelcomeSettings, patch: Partial<WelcomeSettings>): { value: WelcomeSettings } => ({ value: { ...cur, ...patch } });

// ── Onboarding (read only; the editor is a later step) ──────────────────────────────────────────────

export function onboardingSummary(o: OnboardingConfig): string {
    const q = o.questions.length;
    if (!q) return 'No questions yet.';
    const opts = o.questions.reduce((s, x) => s + x.options.length, 0);
    return `${q} question${q === 1 ? '' : 's'}, ${opts} answer${opts === 1 ? '' : 's'}. ${o.enabled ? 'New members are asked when they join.' : 'Off for now.'}`;
}
/** The toggle only makes sense when there is something to ask. */
export const onboardingToggleable = (o: OnboardingConfig): boolean => o.questions.length > 0;
export const onboardingBody = (cur: OnboardingConfig, enabled: boolean): { value: { enabled: boolean; questions: OnboardingConfig['questions'] } } => ({ value: { enabled, questions: cur.questions } });

// ── Keeping roles (sticky) ──────────────────────────────────────────────────────────────────────────

export const STICKY_MIN_DAYS = 7;
export const STICKY_MAX_DAYS = 30;
export function stickySummary(s: StickyRoleSettings): string {
    if (!s.enabled) return 'Off. A member who leaves and comes back starts with no roles.';
    return `A member who leaves and comes back within ${s.window_days} days gets their roles back${s.restore_after_kick ? ', even after a kick' : ''}. Never after a ban.`;
}
export const stickyBody = (cur: StickyRoleSettings, patch: Partial<StickyRoleSettings>): { value: StickyRoleSettings } => ({ value: { ...cur, ...patch } });

// ── Activity counters ───────────────────────────────────────────────────────────────────────────────

/** The plain privacy sentence (contract section 5): the exact promise the toggle makes. */
export const ACTIVITY_PRIVACY =
    "Counters keep only totals per member: how many messages, how many hours in voice and how many days active. No message text, no times and no channels are stored. Members can opt out, and a member's counts are deleted when they leave, opt out or you turn counting off.";
export function activitySummary(a: ActivitySettings): string {
    if (!a.enabled) return 'Off. Nothing is counted.';
    return a.leaderboard ? 'Counting on, with a leaderboard members can open.' : 'Counting on. Only you can use the totals (for example to give a role).';
}
export const activityBody = (cur: ActivitySettings, patch: Partial<ActivitySettings>): { value: ActivitySettings } => {
    const next = { ...cur, ...patch };
    // A leaderboard needs counting; turning counting off turns it off too.
    if (!next.enabled) next.leaderboard = false;
    return { value: next };
};

/** Run the shared section validators before sending: the first plain sentence that stops the save, or null. */
export function sectionProblem(section: Section, value: unknown): string | null {
    const v = section === 'welcome' ? validateWelcomeSettings(value) : section === 'sticky_roles' ? validateStickySettings(value) : section === 'activity' ? validateActivitySettings(value) : null;
    return v && !v.ok ? v.errors[0]?.message ?? 'That is not a valid setting.' : null;
}

/** What the server answered, in words, for the toast ("Welcome is on. Everyone gets Member ..."). */
export function savedWords(section: Section, answer: Partial<Record<Section, unknown>> | null | undefined, n: Names): string {
    const a = answer ?? {};
    switch (section) {
        case 'welcome': { const w = a.welcome as WelcomeSettings | undefined; return w ? `Welcome saved. ${welcomeSummary({ ...DEFAULT_VIEW.welcome, ...w }, n)}` : 'Welcome saved.'; }
        case 'sticky_roles': { const s = a.sticky_roles as StickyRoleSettings | undefined; return s ? `Keeping roles saved. ${stickySummary({ ...DEFAULT_VIEW.sticky_roles, ...s })}` : 'Keeping roles saved.'; }
        case 'activity': { const s = a.activity as ActivitySettings | undefined; return s ? `Activity counters saved. ${activitySummary({ ...DEFAULT_VIEW.activity, ...s })}` : 'Activity counters saved.'; }
        case 'onboarding': { const o = a.onboarding as OnboardingConfig | undefined; return o ? `Onboarding saved. ${onboardingSummary({ ...DEFAULT_VIEW.onboarding, ...o, questions: o.questions ?? [] })}` : 'Onboarding saved.'; }
    }
}

// ── Role menus (list and delete only here) ──────────────────────────────────────────────────────────

export interface RoleMenuRow {
    id: string; menu: RoleMenu; position?: number; updated_at?: string; my_claim_role_id?: string | null;
}
export interface RoleMenusView { pending_migration: boolean; menus: RoleMenuRow[] }

export const MODE_WORD: Record<string, string> = {
    multi: 'Pick any', unique: 'Pick one', add_only: 'Add only', remove_only: 'Remove only', permanent: 'Pick one, forever', timed: 'For a while',
};
export const modeWord = (m: string): string => MODE_WORD[m] ?? m;

export function menuLine(m: RoleMenuRow, channels: readonly ChannelLite[]): string {
    const n = m.menu.options.length;
    const ch = m.menu.channel_id ? channels.find(c => c.channel_id.toLowerCase() === m.menu.channel_id!.toLowerCase()) : null;
    return `${n} role${n === 1 ? '' : 's'}${ch ? ` · in #${ch.name}` : ''}${m.menu.paused ? ' · paused' : ''}`;
}

// ── One error map (shares the automation words) ─────────────────────────────────────────────────────

const SETTINGS_WORD: Record<string, string> = {
    NO_MOD_LOG_CHANNEL: 'Create or choose a mod-log channel first.',
    LEADERBOARD_NEEDS_COUNTING: 'A leaderboard needs activity counting to be on.',
};
export function mapSettingsError(e: unknown, fallback = 'That did not save. Check your connection and try again.'): AutoError {
    const base = mapAutomationError(e, fallback);
    const errors = (e as { response?: { data?: { code?: string; errors?: Array<{ code?: string; message?: string }> } } })?.response?.data;
    if (errors?.code === 'INVALID_SETTINGS' && Array.isArray(errors.errors) && errors.errors[0]) {
        const f = errors.errors[0];
        return { kind: 'invalid', code: f.code ?? 'INVALID_SETTINGS', message: (f.code && SETTINGS_WORD[f.code]) || f.message || 'The server did not accept that setting.' };
    }
    return base;
}
