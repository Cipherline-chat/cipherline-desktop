/**
 * Lockdown upgrade + ban sync: the client-side half (contract: apps/api/src/servers/safety/safety.service.ts previewLockdown /
 * beginLockdown / finishLockdown, and ban-sync.service.ts). Types, the request body, and the plain-language "What will change" and
 * warning lines the dialog shows. PURE, so lockdownPlan.test.ts pins every sentence and rule.
 *
 * UX ONLY. The server decides every part, every channel and every permission; this only says what the server answered.
 */

import { t } from '../i18n';
export type LockdownScope = 'both' | 'chat' | 'joins';

export interface LockdownPreset {
    scope?: LockdownScope;
    exempt_role_ids?: string[] | null;
    duration_minutes?: number | null;
    auto_on_raid?: boolean;
    join_mode?: 'queue' | 'pause';
    quarantine_recent?: boolean;
    slowmode_seconds?: number;
}

export interface PreviewRole { role_id: string; name: string; position: number; moderation: boolean; administrator: boolean }
export interface PreviewChannel { channel_id: string; name: string }
export type ChatSkipReason = 'no_permission' | 'channel_locked' | 'already_locked' | 'already_closed';

/** POST servers/:sid/lockdown/preview. */
export interface LockdownPreview {
    preset: LockdownPreset;
    can: { joins: boolean; chat: boolean; remember: boolean; auto: boolean };
    parts: { joins: { requested: boolean; allowed: boolean }; chat: { requested: boolean; allowed: boolean; available: boolean } };
    exempt: { role_ids: string[]; default_role_ids: string[]; roles: PreviewRole[] };
    admins: Array<{ role_id: string; name: string }>;
    chat: null | {
        channels_total: number;
        locked: PreviewChannel[];
        skipped: Array<PreviewChannel & { reason: ChatSkipReason | string }>;
        locked_out: Array<{ channel_id: string; channel_name: string; role_id: string; role_name: string; what: string[] }>;
        member_allows: PreviewChannel[];
        exempt_allows: number;
        stripped_role_allows: number;
        /** Channels you cannot change AND cannot see: the server counts them, never names them. */
        hidden_skipped?: number;
    };
    lockdown_active: boolean;
}

export const SCOPE_LABEL: Record<LockdownScope, string> = { get both() { return t('Chat and joins'); }, get chat() { return t('Chat only'); }, get joins() { return t('Joins only'); } };

/** Only the options the actor may run (the server skips a part they cannot do, so offering it would only disappoint). */
export function scopeOptions(can: { joins: boolean; chat: boolean }): Array<{ value: LockdownScope; label: string }> {
    const out: Array<{ value: LockdownScope; label: string }> = [];
    if (can.joins && can.chat) out.push({ value: 'both', label: SCOPE_LABEL.both });
    if (can.chat) out.push({ value: 'chat', label: SCOPE_LABEL.chat });
    if (can.joins) out.push({ value: 'joins', label: SCOPE_LABEL.joins });
    return out;
}

/** The preset's scope if the actor may run it, else the widest one they may. */
export function initialScope(preset: LockdownScope | undefined, can: { joins: boolean; chat: boolean }): LockdownScope {
    const opts = scopeOptions(can).map((o) => o.value);
    if (preset && opts.includes(preset)) return preset;
    return opts[0] ?? 'joins';
}

export const DURATION_CHOICES = [
    { id: 'none', get label() { return t('No timer'); }, minutes: null },
    { id: '30', get label() { return t('30 min'); }, minutes: 30 },
    { id: '60', get label() { return t('1 hour'); }, minutes: 60 },
    { id: '360', get label() { return t('6 hours'); }, minutes: 360 },
] as const;
export type DurationId = (typeof DURATION_CHOICES)[number]['id'];
export function durationIdFor(minutes: number | null | undefined): DurationId {
    return DURATION_CHOICES.find((d) => d.minutes === (minutes ?? null))?.id ?? 'none';
}

export interface LockdownChoices {
    scope: LockdownScope;
    /** null = the server's default (moderation roles). */
    exemptRoleIds: string[] | null;
    durationId: DurationId;
    joinMode: 'queue' | 'pause';
    quarantine: boolean;
    slowmodeSeconds: number;
    remember: boolean;
}

/** POST servers/:sid/lockdown body. */
export function buildScopedLockdownBody(c: LockdownChoices): Record<string, unknown> {
    const d = DURATION_CHOICES.find((x) => x.id === c.durationId) ?? DURATION_CHOICES[0];
    const body: Record<string, unknown> = { scope: c.scope, duration_minutes: d.minutes };
    if (c.scope !== 'joins' && c.exemptRoleIds !== null) body.exempt_role_ids = c.exemptRoleIds;
    if (c.scope !== 'chat') {
        body.join_mode = c.joinMode;
        body.quarantine_recent = c.quarantine;
        body.slowmode_seconds = c.slowmodeSeconds;
    }
    if (c.remember) body.remember = true;
    return body;
}

export type LineTone = 'info' | 'warn' | 'danger';
export interface PlanLine { id: string; tone: LineTone; text: string }

const list = (names: string[], max = 3): string => {
    const shown = names.slice(0, max).map((n) => `#${n}`);
    const more = names.length - shown.length;
    return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
};
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "What will change", top to bottom, in the words a moderator reads in a raid. */
export function changeLines(p: LockdownPreview, scope: LockdownScope): PlanLine[] {
    const out: PlanLine[] = [];
    const wantChat = scope !== 'joins', wantJoins = scope !== 'chat';
    if (wantChat && p.can.chat && p.chat) {
        const n = p.chat.locked.length;
        out.push(n
            ? { id: 'chat', tone: 'info', text: t('{n} lock: members can read but can’t send, react, attach files or mention everyone.', { n: plural(n, 'text channel') }) }
            : { id: 'chat-none', tone: 'warn', text: t('No text channel would change: they are all closed already or out of your reach.') });
        const exempt = p.exempt.roles.filter((r) => p.exempt.role_ids.includes(r.role_id)).map((r) => r.name);
        out.push({ id: 'exempt', tone: 'info', text: exempt.length ? t('{exempt} can still talk.', { exempt: exempt.join(', ') }) : t('No role is exempt: only administrators and the owner can still talk.') });
    }
    if (wantJoins && p.can.joins) out.push({ id: 'joins', tone: 'info', text: t('Invites pause, and new joins wait for a moderator (or are paused).') });
    return out;
}

/** The warnings, each one a fact the server reported. Empty = nothing to worry about. */
export function warningLines(p: LockdownPreview, scope: LockdownScope): PlanLine[] {
    const out: PlanLine[] = [];
    const wantChat = scope !== 'joins', wantJoins = scope !== 'chat';
    if (wantJoins && !p.can.joins) out.push({ id: 'no-joins', tone: 'warn', text: t('You can’t lock joins here (it needs Kick, Ban or Manage Server), so that part will be skipped.') });
    if (wantChat && !p.can.chat) out.push({ id: 'no-chat', tone: 'warn', text: t('You can’t lock chat here (it needs Manage Messages), so that part will be skipped.') });
    if (wantChat && p.can.chat && !p.parts.chat.available) out.push({ id: 'chat-unavailable', tone: 'warn', text: t('Chat lock isn’t switched on for this server yet. Only joins can be locked.') });
    if (wantChat && p.can.chat && p.chat) {
        const admins = p.admins.map((a) => a.name);
        out.push({ id: 'admins', tone: 'info', text: admins.length ? t('The owner and {admins} (administrators) can still post anywhere.', { admins: admins.join(', ') }) : t('The owner can still post anywhere.') });
        if (p.chat.locked_out.length) {
            const byRole = new Map<string, string[]>();
            for (const x of p.chat.locked_out) byRole.set(x.role_name, [...(byRole.get(x.role_name) ?? []), x.channel_name]);
            for (const [role, chans] of byRole) {
                out.push({ id: `lockedout-${role}`, tone: 'warn', text: t('{role} has no allow of its own in {list} and would be locked out there too (another role is denied there, so it can’t be carried through safely).', { role, list: list([...new Set(chans)]) }) });
            }
        }
        const noPerm = p.chat.skipped.filter((s) => s.reason === 'no_permission').map((s) => s.name);
        if (noPerm.length) out.push({ id: 'no-perm-channels', tone: 'warn', text: t('{count, plural, one {You can’t change {noPerm}, so it stays open.} other {You can’t change {noPerm}, so they stay open.}}', { noPerm: list(noPerm), count: noPerm.length }) });
        const hidden = p.chat.hidden_skipped ?? 0;
        if (hidden) out.push({ id: 'hidden-channels', tone: 'info', text: t('{hidden2, plural, one {{hidden} you can’t see stays as it is.} other {{hidden} you can’t see stay as they are.}}', { hidden: plural(hidden, 'channel'), hidden2: hidden }) });
        const paused = p.chat.skipped.filter((s) => s.reason === 'channel_locked').map((s) => s.name);
        if (paused.length) out.push({ id: 'paused-channels', tone: 'info', text: t('{count, plural, one {{paused} is already paused by a moderator and is left as it is.} other {{paused} are already paused by a moderator and are left as they are.}}', { paused: list(paused), count: paused.length }) });
        if (p.chat.member_allows.length) out.push({ id: 'member-allows', tone: 'info', text: t('A few people have their own permission to post in {list} and still can.', { list: list(p.chat.member_allows.map((c) => c.name)) }) });
    }
    return out;
}

/** After DELETE servers/:sid/lockdown: one sentence for the toast / dialog. */
export interface LiftResult { active: boolean; partial?: boolean; restored_channels?: number; remaining?: { joins: boolean; chat_channels: Array<{ channel_id: string; name: string | null }> } }
export function liftSummary(r: LiftResult): { done: boolean; text: string } {
    if (!r.partial || !r.active) return { done: true, text: t('Lockdown lifted. Everything is back the way it was.') };
    const parts: string[] = [];
    const chans = r.remaining?.chat_channels ?? [];
    const named = chans.filter((c) => c.name).map((c) => c.name as string);
    const unnamed = chans.length - named.length;
    if (named.length) parts.push(`chat stays locked in ${list(named)}${unnamed ? ` and ${plural(unnamed, 'channel')} you can’t see` : ''}`);
    else if (unnamed) parts.push(`chat stays locked in ${plural(unnamed, 'channel')} you can’t see`);
    if (r.remaining?.joins) parts.push('joins stay locked');
    const rest = parts.join(' and ');
    return { done: false, text: t('You lifted your part. {charAt}{rest} (you don’t have permission there); another moderator can lift the rest.', { charAt: rest.charAt(0).toUpperCase(), rest: rest.slice(1) }) };
}

/** The moderator banner: "Locked by Kay at 4:40 PM". */
export function lockedByText(by: string | null, at: string | null, auto: boolean, fmtTime: (iso: string) => string): string {
    const who = auto ? 'raid protection' : by ?? 'a moderator';
    return at ? t('Locked by {who} at {at}', { who, at: fmtTime(at) }) : t('Locked by {who}', { who });
}

export function scopeNoun(scope: { joins: boolean; chat: boolean } | null | undefined): string {
    if (!scope) return t('Lockdown');
    if (scope.chat && scope.joins) return t('Chat and joins locked');
    if (scope.chat) return t('Chat locked');
    return t('Joins locked');
}

// ── Ban sync ───────────────────────────────────────────────────────────────────────────────────

export type AgeBucket = 'under_1_day' | 'under_1_week' | 'under_1_month' | 'under_1_year' | 'over_1_year';
export const AGE_LABEL: Record<AgeBucket, string> = {
    get under_1_day() { return t('Account under a day old'); }, get under_1_week() { return t('Account under a week old'); }, get under_1_month() { return t('Account under a month old'); },
    get under_1_year() { return t('Account under a year old'); }, get over_1_year() { return t('Account over a year old'); },
};
export interface BanSyncSource { server_id: string; server_name: string; banned_at: string; banned_by: string | null; reason: string | null }
export interface BanSyncAccount {
    user_id: string; username: string | null; discriminator: string | null; account_age: AgeBucket;
    member_here: boolean; moderator_here: boolean; sources: BanSyncSource[]; latest_ban_at: string;
}
export interface BanSyncView {
    enabled: boolean; share_reasons: boolean; can_toggle: boolean; window: '24h' | '7d'; sources_checked: number;
    already_banned_here: number; accounts: BanSyncAccount[]; suggest: null | { server_id: string; server_name: string; count: number };
}
export interface PreBanResult { user_id: string; status: 'banned' | 'already_banned' | 'moderator' | 'not_listed' | 'forbidden' | 'error' }

export const accountName = (a: { username: string | null; discriminator: string | null; user_id: string }): string =>
    a.username ? (a.discriminator ? `${a.username}#${a.discriminator}` : a.username) : t('Account {user_id}', { user_id: a.user_id.slice(0, 8) });

/** Rows that can be pre-banned (a moderator here is skipped by the server; never offer it). */
export const selectable = (a: BanSyncAccount): boolean => !a.moderator_here;

export function sourceLine(s: BanSyncSource, fmtWhen: (iso: string) => string): string {
    const who = s.banned_by === 'Automatic' ? ' automatically' : s.banned_by ? ` by ${s.banned_by}` : '';
    return t('Banned in {server_name}{who} {banned_at}', { server_name: s.server_name, who, banned_at: fmtWhen(s.banned_at) });
}

export function preBanSummary(results: PreBanResult[]): string {
    const n = (k: PreBanResult['status']) => results.filter((r) => r.status === k).length;
    const parts = [`${plural(n('banned'), 'account')} pre-banned`];
    if (n('already_banned')) parts.push(`${n('already_banned')} already banned`);
    if (n('moderator')) parts.push(`${n('moderator')} skipped (moderator here)`);
    if (n('forbidden')) parts.push(`${n('forbidden')} skipped (higher role or protected)`);
    if (n('not_listed') + n('error')) parts.push(`${n('not_listed') + n('error')} not done`);
    return t('{parts}. Undo any of them from the mod log or the ban list.', { parts: parts.join(', ') });
}

export function suggestText(s: NonNullable<BanSyncView['suggest']>): string {
    return t('{count2, plural, one {{server_name} banned {count} today that isn’t banned here.} other {{server_name} banned {count} today that aren’t banned here.}}', { server_name: s.server_name, count: plural(s.count, 'account'), count2: s.count });
}

/** The parts of a lockdown the bar describes (components/server/lockdown/lockdownModStore.ts LockdownDetail has these and more). */
export interface LockdownExtrasView {
    scope: { joins: boolean; chat: boolean } | null;
    staff_only?: boolean;
    slowmode_seconds?: number;
    chat_channels?: number;
}

/** What the lockdown means for a member, in one sentence (no who / how: members get only the effect). */
export function memberLockdownSentence(detail: LockdownExtrasView | null): string {
    const parts: string[] = [];
    if (detail?.staff_only) parts.push(t('Only staff can chat right now.'));
    else if (detail?.scope?.chat) parts.push(t('Chat is paused until the moderators lift it.'));
    else if (detail?.slowmode_seconds) parts.push(t('Chat is slower: one message every {slowmode_seconds} seconds.', { slowmode_seconds: detail.slowmode_seconds }));
    if (detail?.scope?.joins !== false) parts.push(t('New members can’t join for now.'));
    parts.push(t('You can still read everything.'));
    return parts.join(' ');
}

/** What is locked, for moderators: "Chat and joins locked · Only staff can chat · 30 s slow mode · 12 channels". */
export function modLockdownSummary(detail: LockdownExtrasView): string {
    const bits = [scopeNoun(detail.scope)];
    if (detail.staff_only) bits.push(t('Only staff can chat'));
    if (detail.slowmode_seconds) bits.push(`${detail.slowmode_seconds} s slow mode`);
    if (detail.scope?.chat && detail.chat_channels) bits.push(`${detail.chat_channels} channel${detail.chat_channels === 1 ? '' : 's'}`);
    return bits.join(' · ');
}
