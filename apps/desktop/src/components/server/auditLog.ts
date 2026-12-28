/**
 * Server Settings → Audit Log: turns one `audit_log_entries` row into a human
 * sentence, an icon key, a tone and a few detail lines.
 *
 * Pure (no React, no I/O) so every action's wording is unit-tested
 * (auditLog.test.ts). The server is the source of truth for WHAT happened; this
 * file only words it. Two rules:
 *
 *  - It must NEVER throw. A row from a newer server (an action this client has
 *    never heard of), an older row with a thinner payload, or a payload of an
 *    unexpected shape all render as a sensible generic sentence.
 *  - It only ever shows server metadata the API stored (names, ids resolved to
 *    names, flags, permission names). Nothing here can reveal message content:
 *    the log never holds any.
 */
import { platformLabel } from '../../miniapps/platformWords';
import { PERMISSION_GROUPS } from './roles/permissions';
import { slowmodeLabel } from '@cipherline/shared';
import { formatDateTime } from '../../utils/a11y/timeFormat';
import { PRESET_COPY, type PresetId } from '../../utils/rules/rulePresets';
import * as i18n from '../../i18n';
/** A count with the locale's thousands separators (not a time, so not the clock formatter). */
const fmtCount = (n: number): string => new Intl.NumberFormat().format(n);

export type AuditIcon =
    | 'userPlus' | 'userMinus' | 'ban' | 'mute' | 'nickname' | 'shield' | 'role'
    | 'hash' | 'folder' | 'layout' | 'divider' | 'permissions' | 'server' | 'crown'
    | 'link' | 'smile' | 'pin' | 'save' | 'phone' | 'info';

export type AuditTone = 'ok' | 'danger' | 'accent' | 'neutral';

export interface AuditEntryLike {
    id: string;
    action: string;
    actor_user_id?: string | null;
    actor_username?: string | null;
    /** "Former moderator #2" (a deleted moderator's entries are pseudonymised, not deleted) or "System". */
    actor_label?: string | null;
    target_user_id?: string | null;
    target_username?: string | null;
    target_role_id?: string | null;
    target_channel_id?: string | null;
    target_role_name?: string | null;
    target_channel_name?: string | null;
    /** id -> current display name, for every id this entry mentions (API-resolved). */
    names?: Record<string, string> | null;
    data_jsonb?: unknown;
    created_at: string;
}

export interface AuditDescription {
    icon: AuditIcon;
    tone: AuditTone;
    /** "Alice gave Bob the Moderator role" */
    sentence: string;
    /** Extra lines under the sentence (diffs, reasons, moves). Capped. */
    details: string[];
}

const MAX_DETAILS = 8;

// ── Filter ────────────────────────────────────────────────────────────────

export interface AuditFilterOption { value: string; label: string }

/** Groups for the action filter. A value is an exact action; '' = everything. */
export const AUDIT_FILTER_OPTIONS: AuditFilterOption[] = [
    { value: '', get label() { return i18n.t('All actions'); } },
    { value: 'member.role_added', get label() { return i18n.t('Role given to a member'); } },
    { value: 'member.role_removed', get label() { return i18n.t('Role removed from a member'); } },
    { value: 'role.create', get label() { return i18n.t('Role created'); } },
    { value: 'role.update', get label() { return i18n.t('Role edited'); } },
    { value: 'role.delete', get label() { return i18n.t('Role deleted'); } },
    { value: 'channel.create', get label() { return i18n.t('Channel created'); } },
    { value: 'channel.update', get label() { return i18n.t('Channel edited'); } },
    { value: 'channel.delete', get label() { return i18n.t('Channel deleted'); } },
    { value: 'channel.reorder', get label() { return i18n.t('Channels reordered or moved'); } },
    { value: 'channel.override.update', get label() { return i18n.t('Channel permissions changed'); } },
    { value: 'channel.override.delete', get label() { return i18n.t('Channel permissions removed'); } },
    { value: 'category.create', get label() { return i18n.t('Category created'); } },
    { value: 'category.update', get label() { return i18n.t('Category edited'); } },
    { value: 'category.delete', get label() { return i18n.t('Category deleted'); } },
    { value: 'category.reorder', get label() { return i18n.t('Categories reordered'); } },
    { value: 'category.override.update', get label() { return i18n.t('Category permissions changed'); } },
    { value: 'category.override.delete', get label() { return i18n.t('Category permissions removed'); } },
    { value: 'subcategory.create', get label() { return i18n.t('Sub-category created'); } },
    { value: 'subcategory.update', get label() { return i18n.t('Sub-category edited'); } },
    { value: 'subcategory.move', get label() { return i18n.t('Sub-category moved'); } },
    { value: 'subcategory.delete', get label() { return i18n.t('Sub-category deleted'); } },
    { value: 'divider.create', get label() { return i18n.t('Divider created'); } },
    { value: 'divider.update', get label() { return i18n.t('Divider edited'); } },
    { value: 'divider.delete', get label() { return i18n.t('Divider deleted'); } },
    { value: 'layout.update', get label() { return i18n.t('Channel list rearranged'); } },
    { value: 'app.auto_update', get label() { return i18n.t('App updated automatically'); } },
    { value: 'app.auto_update_setting', get label() { return i18n.t('Automatic app updates changed'); } },
    { value: 'server.update', get label() { return i18n.t('Server settings changed'); } },
    { value: 'server.transfer_ownership', get label() { return i18n.t('Ownership transferred'); } },
    { value: 'member.kick', get label() { return i18n.t('Member kicked'); } },
    { value: 'member.ban', get label() { return i18n.t('Member banned'); } },
    { value: 'member.temp_ban', get label() { return i18n.t('Member temporarily banned'); } },
    { value: 'member.bulk_ban', get label() { return i18n.t('Bulk ban'); } },
    { value: 'member.unban', get label() { return i18n.t('Member unbanned'); } },
    { value: 'message.delete', get label() { return i18n.t('Message deleted by a moderator'); } },
    { value: 'message.purge', get label() { return i18n.t('Messages purged'); } },
    { value: 'automod.verify', get label() { return i18n.t('Automod acted on a flagged message'); } },
    { value: 'automod.verifier', get label() { return i18n.t('Automod switched on or off on a device'); } },
    { value: 'report.resolve', get label() { return i18n.t('Member report handled'); } },
    { value: 'invite.revoke', get label() { return i18n.t('Invites revoked (member removed)'); } },
    { value: 'safety.update', get label() { return i18n.t('Safety settings changed'); } },
    { value: 'lockdown.start', get label() { return i18n.t('Lockdown started'); } },
    { value: 'lockdown.end', get label() { return i18n.t('Lockdown ended'); } },
    { value: 'app.verify_decision', get label() { return i18n.t('Verification: decided about a member'); } },
    { value: 'app.verify_settings', get label() { return i18n.t('Verification settings changed'); } },
    { value: 'app.verify_raid', get label() { return i18n.t('Verification raid mode'); } },
    { value: 'app.verify_setup', get label() { return i18n.t('Verification set-up helper'); } },
    { value: 'raid.detected', get label() { return i18n.t('Raid detected'); } },
    { value: 'antinuke.trip', get label() { return i18n.t('Moderator stopped by anti-nuke'); } },
    { value: 'antinuke.restore', get label() { return i18n.t('Moderator unfrozen'); } },
    { value: 'snapshot.create', get label() { return i18n.t('Server snapshot saved'); } },
    { value: 'snapshot.restore', get label() { return i18n.t('Server snapshot restored'); } },
    { value: 'blueprint.apply', get label() { return i18n.t('Template applied'); } },
    { value: 'blueprint.undo', get label() { return i18n.t('Template undone'); } },
    { value: 'channel.restore', get label() { return i18n.t('Deleted channel restored'); } },
    { value: 'join.approve', get label() { return i18n.t('Join request approved'); } },
    { value: 'join.deny', get label() { return i18n.t('Join request declined'); } },
    { value: 'member.release', get label() { return i18n.t('Member released from lockdown'); } },
    { value: 'member.mute', get label() { return i18n.t('Member timed out'); } },
    { value: 'member.unmute', get label() { return i18n.t('Timeout ended'); } },
    { value: 'member.nickname_set', get label() { return i18n.t('Nickname changed'); } },
    { value: 'app.call_disconnect', get label() { return i18n.t('App disconnected from a call'); } },
    { value: 'app.call_mute', get label() { return i18n.t('App server mute'); } },
    { value: 'member.call_mute', get label() { return i18n.t('Call mute / deafen'); } },
    { value: 'member.join', get label() { return i18n.t('Member joined'); } },
    { value: 'member.leave', get label() { return i18n.t('Member left'); } },
    { value: 'invite.create', get label() { return i18n.t('Invite created'); } },
    { value: 'invite.delete', get label() { return i18n.t('Invite deleted'); } },
    { value: 'emoji.create', get label() { return i18n.t('Emoji added'); } },
    { value: 'emoji.update', get label() { return i18n.t('Emoji renamed'); } },
    { value: 'emoji.delete', get label() { return i18n.t('Emoji deleted'); } },
    { value: 'channel.pin.create', get label() { return i18n.t('Message pinned'); } },
    { value: 'channel.pin.delete', get label() { return i18n.t('Message unpinned'); } },
    { value: 'channel.save.create', get label() { return i18n.t('Message saved to server'); } },
    { value: 'channel.save.delete', get label() { return i18n.t('Message un-saved'); } },
    { value: 'import.start', get label() { return i18n.t('Message import started'); } },
    { value: 'import.complete', get label() { return i18n.t('Message import finished'); } },
    { value: 'import.cancel', get label() { return i18n.t('Message import stopped'); } },
    { value: 'import.save', get label() { return i18n.t('Imported messages saved'); } },
    { value: 'huddle.call.spawn', get label() { return i18n.t('Call started'); } },
    { value: 'huddle.call.rename', get label() { return i18n.t('Call renamed'); } },
    { value: 'huddle.call.destroy', get label() { return i18n.t('Call ended'); } },
    { value: 'huddle.member.move', get label() { return i18n.t('Member moved between calls'); } },
    { value: 'huddle.member.disconnect', get label() { return i18n.t('Member disconnected from a call'); } },
];

// ── Small, throw-proof readers ────────────────────────────────────────────

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/** Server setting "Message styles" (card styles in channels), as the settings UI names it. */
function messageStylesLabel(v: unknown): string {
    return v === 'off' ? i18n.t('Off') : v === 'no_animation' ? i18n.t('No animation') : i18n.t('On');
}
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

let LABELS: Map<string, string> | null = null;
/** "MANAGE_ROLES" -> "Manage Roles"; an unknown key is humanised, never dropped. */
/** role.update `icon` before/after: an emoji, `image:<attachment id>`, or null. */
function roleIconChange(before: unknown, after: unknown): string {
    const isImage = (v: unknown) => typeof v === 'string' && v.startsWith('image:');
    if (after === null || after === undefined) return 'Icon removed';
    if (isImage(after)) return before === null || before === undefined ? 'Icon image added' : 'Icon image changed';
    return `Icon set to ${String(after)}`;
}

export function permissionLabel(key: string): string {
    if (!LABELS) {
        LABELS = new Map();
        for (const g of PERMISSION_GROUPS) for (const p of g.permissions) LABELS.set(p.key, p.label);
    }
    return LABELS.get(key) ?? humanize(key);
}

function humanize(s: string): string {
    const t = s.replace(/[._]+/g, ' ').trim().toLowerCase();
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Unknown action';
}

/** "future.thing_happened" -> "Future thing happened". Used for unknown actions. */
export function humanizeAction(action: string): string {
    return humanize(typeof action === 'string' ? action : '');
}

const list = (xs: string[]): string => xs.map(permissionLabel).join(', ');

/** The safety settings an owner can change, in the words the Safety tab uses (never the raw "join.min_account_age_hours"). */
const SAFETY_KNOB_LABELS: Record<string, string> = {
    get 'join.min_account_age_hours'() { return i18n.t('Minimum account age'); },
    get 'join.require_verified_email'() { return i18n.t('Verified email required'); },
    get 'join.pow_difficulty'() { return i18n.t('Join puzzle'); },
    get 'join.approval'() { return i18n.t('Who needs approval'); },
    get 'raid.mode'() { return i18n.t('Raid response'); },
    get 'raid.joins_per_minute'() { return i18n.t('Joins per minute that count as a raid'); },
    get 'raid.lockdown_minutes'() { return i18n.t('Automatic lockdown length'); },
    get 'lockdown.join_mode'() { return i18n.t('Joins during a lockdown'); },
    get 'lockdown.quarantine_recent'() { return i18n.t('Recent joiners read-only in a lockdown'); },
    get 'lockdown.slowmode_seconds'() { return i18n.t('Lockdown slowmode'); },
    get 'antinuke.mode'() { return i18n.t('Rogue-moderator response'); },
    get 'dm.friend_request_min_days'() { return i18n.t('Days before friend requests'); },
    get 'dm.pause_in_lockdown'() { return i18n.t('Pause friend requests in a lockdown'); },
    get invites() { return i18n.t('Who can create invites'); },
    get rules() { return i18n.t('Server rules'); },
};
const BUDGET_WORDS: Record<string, string> = {
    get channel_delete() { return i18n.t('deleting channels'); }, get role_delete() { return i18n.t('deleting roles'); }, get kick() { return i18n.t('kicking members'); }, get ban() { return i18n.t('banning members'); },
    get purge() { return i18n.t('deleting messages in bulk'); }, get permission_grant() { return i18n.t('handing out powerful permissions'); },
};
export function safetyKnobLabel(path: string): string {
    if (SAFETY_KNOB_LABELS[path]) return SAFETY_KNOB_LABELS[path];
    const m = /^antinuke\.budgets\.(\w+)$/.exec(path);
    if (m) return i18n.t('Limit for {count}', { count: BUDGET_WORDS[m[1]] ?? humanize(m[1]).toLowerCase() });
    return humanize(path.split('.').pop() ?? path);
}

const LADDER_ACTION_WORDS: Record<string, string> = {
    get timeout() { return i18n.t('a timeout'); }, get kick() { return i18n.t('removal'); }, get ban() { return i18n.t('a ban'); },
};
const SETTINGS_SECTION_WORDS: Record<string, string> = {
    get welcome() { return i18n.t('the welcome settings'); }, get onboarding() { return i18n.t('the join questions'); },
    get sticky_roles() { return i18n.t('which roles come back when someone rejoins'); }, get activity() { return i18n.t('the activity and leaderboard settings'); },
    get mod_log_copy() { return i18n.t('where the moderation log is copied'); }, get app_email() { return i18n.t('the app email addresses'); },
};

function fmtDuration(seconds: number): string {
    if (seconds % 86400 === 0) { const d = seconds / 86400; return i18n.t('{d, plural, one {# day} other {# days}}', { d }); }
    if (seconds % 3600 === 0) { const h = seconds / 3600; return i18n.t('{h, plural, one {# hour} other {# hours}}', { h }); }
    if (seconds % 60 === 0) { const m = seconds / 60; return i18n.t('{m, plural, one {# minute} other {# minutes}}', { m }); }
    return i18n.t('{seconds} seconds', { seconds });
}

// ── The describer ─────────────────────────────────────────────────────────

export function describeAuditEntry(e: AuditEntryLike): AuditDescription {
    let out: AuditDescription;
    try {
        out = describe(e);
    } catch {
        out = fallback(e);
    }
    if (viaAutomod(e) && e?.action !== 'automod.verify') {
        // The verify row already says whose device checked it; every other row written by automod gets it as a suffix.
        const who = (e && typeof e.actor_username === 'string' && e.actor_username) || (e && typeof e.actor_label === 'string' && e.actor_label) || 'a moderator';
        out = { ...out, sentence: `${out.sentence} (automod, checked on ${who}'s device)` };
    }
    return viaAiAssistant(e) ? { ...out, sentence: `${out.sentence} (via AI assistant)` } : out;
}

/**
 * True for a row written while a moderator's opted-in device carried out what automod found (moderation 5.3: the API stamps `via: 'automod'`
 * from the X-Cipherline-Via header). A label for the trail, like `mcp`: the moderator named in the row holds the permission that was used.
 */
export function viaAutomod(e: Pick<AuditEntryLike, 'data_jsonb'>): boolean {
    const d = e?.data_jsonb;
    return !!d && typeof d === 'object' && !Array.isArray(d) && (d as Record<string, unknown>).via === 'automod';
}

/** A rule's name for the audit log: built-in filters by name; a custom rule's name lives only in the encrypted rule set. */
function automodRuleLabel(ruleId: string): string {
    const m = /^preset\.(\w+)$/.exec(ruleId);
    const preset = m ? (PRESET_COPY as Record<string, { label: string } | undefined>)[m[1] as PresetId] : undefined;
    return preset ? preset.label : i18n.t('one of your custom rules');
}
const AUTOMOD_ACT_WORDS: Record<string, string> = { get timeout() { return i18n.t('Timed out'); }, get warn() { return i18n.t('Warned'); }, get kick() { return i18n.t('Kicked'); }, get ban() { return i18n.t('Banned'); } };

/**
 * True for a row written while the app applied a change an AI assistant proposed and the user approved (the API stamps `via: 'mcp'` from
 * the X-Cipherline-Via header, apps/api/src/common/request-via.ts). A label for the trail: the person named in the row still made the change.
 */
export function viaAiAssistant(e: Pick<AuditEntryLike, 'data_jsonb'>): boolean {
    const d = e.data_jsonb;
    return !!d && typeof d === 'object' && !Array.isArray(d) && (d as Record<string, unknown>).via === 'mcp';
}

function fallback(e: AuditEntryLike): AuditDescription {
    const who = (e && typeof e.actor_username === 'string' && e.actor_username) || (e && typeof e.actor_label === 'string' && e.actor_label) || 'Someone';
    return { icon: 'info', tone: 'neutral', sentence: `${who}: ${humanizeAction(e?.action)}`, details: [] };
}

function describe(e: AuditEntryLike): AuditDescription {
    const d = obj(e.data_jsonb);
    const names = obj(e.names) as Record<string, string>;
    const nameOf = (id: unknown, alt: string): string => {
        const k = str(id);
        return (k && names[k]) || alt;
    };
    const actor = e.actor_username || e.actor_label || 'Someone';
    const target = e.target_username || 'a member';
    const details: string[] = [];
    const out = (icon: AuditIcon, tone: AuditTone, sentence: string): AuditDescription =>
        ({ icon, tone, sentence, details: details.slice(0, MAX_DETAILS) });
    const reason = str(d.reason);
    if (reason) details.push(`Reason: ${reason}`);

    const roleName = e.target_role_name || nameOf(e.target_role_id, str(d.role_name) ?? str(d.name) ?? 'a role');
    const chanName = e.target_channel_name || nameOf(e.target_channel_id, str(d.name) ?? 'a channel');
    const channelLabel = (n: string) => `#${n}`;
    const catName = (id: unknown, alt = 'a category') => nameOf(id, alt);
    const containerName = (id: unknown) => (id === null || id === undefined || id === '' ? i18n.t('the top level') : `"${catName(id)}"`);

    switch (e.action) {
        // ── Members ──
        case 'member.join': return out('userPlus', 'ok', `${actor} joined the server`);
        case 'member.leave': return out('userMinus', 'neutral', `${actor} left the server`);
        case 'member.kick': {
            if (!reason) details.push('No reason given');
            return out('userMinus', 'danger', `${actor} kicked ${target}`);
        }
        case 'member.ban': {
            if (!reason) details.push('No reason given');
            const clean = num(d.delete_message_seconds);
            if (clean) details.push(`Deleted their messages from the last ${fmtDuration(clean)}`);
            return out('ban', 'danger', `${actor} banned ${target}${d.bulk === true ? ' (bulk ban)' : ''}`);
        }
        case 'member.temp_ban': {
            const secs = num(d.duration_seconds);
            if (!reason) details.push('No reason given');
            if (secs) details.unshift(`For ${fmtDuration(secs)}`);
            const clean = num(d.delete_message_seconds);
            if (clean) details.push(`Deleted their messages from the last ${fmtDuration(clean)}`);
            return out('ban', 'danger', `${actor} banned ${target} for a limited time${d.bulk === true ? ' (bulk ban)' : ''}`);
        }
        case 'member.bulk_ban': {
            const n = num(d.banned) ?? 0;
            const asked = num(d.requested);
            details.unshift(asked !== null && asked !== n ? `${n} of ${asked} banned` : `${n} banned`);
            const secs = num(d.duration_seconds);
            if (secs) details.push(`For ${fmtDuration(secs)}`);
            const clean = num(d.delete_message_seconds);
            if (clean) details.push(`Deleted their messages from the last ${fmtDuration(clean)}`);
            return out('ban', 'danger', `${actor} banned ${n} member${n === 1 ? '' : 's'} at once`);
        }
        case 'member.unban': {
            if (d.automatic === true) return out('ban', 'ok', `${target} was unbanned automatically (their ban ended)`);
            return out('ban', 'ok', `${actor} unbanned ${target}`);
        }
        case 'message.delete': {
            return out('hash', 'danger', `${actor} deleted ${e.target_username ? `${target}'s` : 'a'} message in ${channelLabel(chanName)}`);
        }
        case 'automod.verify': {
            const ruleId = str(d.rule_id);
            if (ruleId) details.push(`Rule: ${automodRuleLabel(ruleId)}`);
            const deleted = num(d.deleted) ?? 0;
            if (deleted > 0) details.push(deleted > 1 ? 'Message and the message it edited deleted' : 'Message deleted');
            const acts = Array.isArray(d.actions) ? d.actions.filter((a): a is string => typeof a === 'string' && a in AUTOMOD_ACT_WORDS) : [];
            for (const a of acts) details.push(AUTOMOD_ACT_WORDS[a]);
            const version = num(d.version);
            if (version) details.push(`Rules version ${version}`);
            const head = `Automod, checked by ${actor}'s device:`;
            if (d.verdict === 'bypass') return out('shield', 'danger', `${head} ${target} sent a message from a modified app in ${channelLabel(chanName)}`);
            return out('shield', deleted > 0 || acts.length > 0 ? 'danger' : 'accent', `${head} confirmed a rule hit on ${target}'s message in ${channelLabel(chanName)}`);
        }
        case 'automod.verifier':
            return out('shield', 'neutral', `${actor} turned ${d.enabled === true ? 'on' : 'off'} automod on one of their devices`);
        case 'message.purge': {
            const n = num(d.deleted) ?? 0;
            const asked = num(d.requested);
            if (asked !== null && asked !== n) details.push(`Asked for ${asked}`);
            if (d.scope === 'server') {
                // A member's (or several members') recent messages across every channel the moderator manages (raid view "Delete messages").
                const secs = num(d.window_seconds);
                if (secs) details.push(`From the last ${secs >= 86400 ? `${Math.round(secs / 86400)} day${secs >= 2 * 86400 ? 's' : ''}` : `${Math.round(secs / 3600)} hour${secs >= 7200 ? 's' : ''}`}`);
                const members = num(d.user_count) ?? 1;
                const from = e.target_username ? ` from ${target}` : members > 1 ? ` from ${members} members` : '';
                return out('hash', 'danger', `${actor} deleted ${n} message${n === 1 ? '' : 's'}${from} across the server`);
            }
            return out('hash', 'danger', `${actor} purged ${n} message${n === 1 ? '' : 's'} in ${channelLabel(chanName)}${e.target_username ? ` from ${target}` : ''}`);
        }
        case 'report.resolve': {
            const cat = str(d.category);
            if (cat) details.push(`Category: ${humanizeAction(cat)}`);
            return out('shield', 'ok', `${actor} ${d.status === 'dismissed' ? 'dismissed' : 'resolved'} a report${e.target_username ? ` about ${target}` : ''}`);
        }
        case 'invite.revoke': {
            const codes = strs(d.codes);
            if (codes.length) details.push(`${codes.length} invite link${codes.length === 1 ? '' : 's'} revoked`);
            return out('link', 'danger', `${target}'s invite links were revoked after they were ${d.cause === 'ban' ? 'banned' : 'kicked'}`);
        }
        // ── Protection (moderation Phase 2) ──
        case 'safety.update': {
            const from = str(d.level_from), to = str(d.level_to);
            const changed = strs(d.changed);
            if (changed.length) details.push(`Changed: ${changed.slice(0, 6).map(safetyKnobLabel).join(', ')}${changed.length > 6 ? ` and ${changed.length - 6} more` : ''}`);
            if (d.rules_changed === true) details.push('Server rules edited');
            if (typeof d.trusted_admins === 'number') return out('shield', 'accent', `${actor} set ${d.trusted_admins} trusted admin${d.trusted_admins === 1 ? '' : 's'}`);
            if (from && to && from !== to) return out('shield', 'accent', `${actor} changed the protection level from ${humanizeAction(from)} to ${humanizeAction(to)}`);
            if (d.via === 'setup_wizard') return out('shield', 'accent', `${actor} ran the safety setup`);
            return out('shield', 'accent', `${actor} changed the safety settings`);
        }
        case 'lockdown.start': {
            const until = str(d.until);
            if (until && !Number.isNaN(Date.parse(until))) details.push(`Until ${formatDateTime(new Date(until), undefined, { dateStyle: 'medium', timeStyle: 'short' })}`);
            const q = num(d.quarantined);
            if (q) details.push(`${q} new member${q === 1 ? '' : 's'} made read-only`);
            return out('shield', 'danger', d.automatic === true ? `Raid protection started a lockdown` : `${actor} started a lockdown`);
        }
        case 'lockdown.end': {
            return out('shield', 'ok', d.automatic === true ? 'The lockdown ended on its own' : `${actor} ended the lockdown`);
        }
        case 'raid.detected': {
            const n = num(d.joins_last_minute);
            if (n !== null) details.push(`${n} joins in a minute`);
            return out('shield', 'danger', `Raid protection noticed a flood of joins${d.action === 'lockdown' ? ' and locked the server down' : ''}`);
        }
        case 'antinuke.trip': {
            const stripped = num(d.stripped_roles);
            const what = str(d.action);
            if (what) details.push(`Went over the limit for ${BUDGET_WORDS[what] ?? humanizeAction(what).toLowerCase()} (${num(d.observed) ?? '?'} in ten minutes, limit ${num(d.budget) ?? '?'})`);
            if (stripped) details.push(`${stripped} powerful role${stripped === 1 ? '' : 's'} removed`);
            return out('shield', 'danger', `Rogue-moderator protection ${d.blocked === false ? 'reported' : 'stopped'} ${target}`);
        }
        case 'antinuke.restore': {
            const n = num(d.roles_returned);
            if (n) details.push(`${n} role${n === 1 ? '' : 's'} given back`);
            return out('shield', 'ok', `${actor} unfroze ${target}`);
        }
        case 'snapshot.create': return out('server', 'neutral', `${actor} saved a server snapshot`);
        case 'snapshot.restore': {
            for (const [k, label] of [['channels_restored', 'channels brought back'], ['roles_restored', 'roles brought back'], ['values_reset', 'things reset']] as const) {
                const n = num(d[k]); if (n) details.push(`${n} ${label}`);
            }
            return out('server', 'accent', `${actor} restored a server snapshot`);
        }
        case 'blueprint.apply': case 'blueprint.undo': {
            // Server metadata only: the title, what was added, the template id and version. "Template applied: Gaming community".
            const title = typeof d.title === 'string' && d.title ? d.title : 'a setup';
            const c = (d.op_counts && typeof d.op_counts === 'object' ? d.op_counts : {}) as Record<string, unknown>;
            for (const [k, label] of [['new_channels', 'channels added'], ['new_roles', 'roles added'], ['new_automations', 'automations added'], ['new_role_menus', 'role pickers added']] as const) {
                const n = num(c[k]); if (n) details.push(`${n} ${label}`);
            }
            if (typeof d.source === 'string' && d.source && d.source !== 'file') details.push(`Template ${d.source}`);
            if (e.action === 'blueprint.undo') details.push('What it added was removed and what it changed was put back');
            return out('server', e.action === 'blueprint.undo' ? 'neutral' : 'accent', `${actor} ${e.action === 'blueprint.undo' ? 'undid the template' : 'applied the template'} ${title}`);
        }
        case 'channel.restore': return out('hash', 'ok', `${actor} restored the deleted channel ${channelLabel(chanName)}`);
        case 'join.approve': return out('userPlus', 'ok', `${actor} let ${target} in${d.bulk === true ? ' (approve all)' : ''}`);
        case 'join.deny': return out('userMinus', 'neutral', `${actor} declined ${target}'s request to join${d.bulk === true ? ' (decline all)' : ''}`);
        case 'member.release': return out('userPlus', 'ok', `${actor} released ${target} from the lockdown`);
        case 'member.mute': {
            const secs = num(d.duration_seconds);
            return out('mute', 'danger', `${actor} timed out ${target}${secs ? ` for ${fmtDuration(secs)}` : ''}`);
        }
        case 'member.unmute': return out('mute', 'ok', `${actor} ended ${target}'s timeout`);
        case 'member.nickname_set': {
            const before = str(d.before);
            const after = str(d.after);
            if (!after) return out('nickname', 'neutral', `${actor} cleared ${target}'s nickname`);
            if (before) details.unshift(`"${before}" to "${after}"`);
            return out('nickname', 'neutral', `${actor} changed ${target}'s nickname to "${after}"`);
        }
        case 'app.call_disconnect': return out('mute', 'danger', `${actor} disconnected ${str(d.app_id) ?? 'an app'} from a call`);
        case 'app.call_mute': {
            const app = str(d.app_id) ?? 'an app';
            return d.muted === true
                ? out('mute', 'danger', `${actor} server muted ${app} in a call`)
                : out('mute', 'ok', `${actor} removed the server mute from ${app}`);
        }
        case 'member.call_mute': {
            const track = str(d.track_type);
            const on = d.muted === true;
            const what = track === 'deafen' ? 'deafened' : track === 'video' ? 'turned off the camera of' : track === 'screenshare' ? 'stopped the screen share of' : 'muted';
            if (!on) {
                const un = track === 'deafen' ? 'undeafened' : track === 'video' ? 'allowed the camera of' : track === 'screenshare' ? 'allowed the screen share of' : 'unmuted';
                return out('mute', 'ok', `${actor} ${un} ${target} in calls`);
            }
            return out('mute', 'danger', `${actor} ${what} ${target} in calls`);
        }
        case 'member.role_added':
            return out('role', 'ok', `${actor} gave ${target} the ${roleName} role`);
        case 'member.role_removed':
            return out('role', 'danger', `${actor} removed the ${roleName} role from ${target}`);

        // ── Roles ──
        case 'role.create': {
            const n = str(d.name) ?? roleName;
            const p = strs(d.permissions);
            if (p.length) details.push(`Permissions: ${list(p)}`);
            if (d.hoisted === true) details.push('Shown separately in the member list');
            if (d.mentionable === true) details.push('Anyone can mention it');
            return out('role', 'ok', `${actor} created the role "${n}"`);
        }
        case 'role.update': {
            const n = str(d.name) ?? roleName;
            const before = obj(d.before);
            const after = obj(d.after);
            for (const k of Object.keys(after)) {
                if (JSON.stringify(before[k]) === JSON.stringify(after[k])) continue;
                if (k === 'name') details.push(`Name: "${String(before[k])}" to "${String(after[k])}"`);
                else if (k === 'color') details.push('Color changed');
                else if (k === 'secondary_color') details.push(after[k] === -1 ? 'Gradient removed' : before[k] === -1 || before[k] === undefined ? 'Gradient added' : 'Gradient color changed');
                else if (k === 'icon') details.push(roleIconChange(before[k], after[k]));
                else if (k === 'hoisted') details.push(after[k] ? 'Now shown separately in the member list' : 'No longer shown separately');
                else if (k === 'mentionable') details.push(after[k] ? 'Now mentionable by anyone' : 'No longer mentionable');
                else if (k === 'position') details.push('Moved in the role order');
                else if (k === 'permissions') details.push('Permissions changed');
            }
            if (strs(d.permissions_added).length) details.push(`Gained: ${list(strs(d.permissions_added))}`);
            if (strs(d.permissions_removed).length) details.push(`Lost: ${list(strs(d.permissions_removed))}`);
            return out('role', 'accent', `${actor} edited the role "${n}"`);
        }
        case 'role.delete': return out('role', 'danger', `${actor} deleted the role "${str(d.name) ?? roleName}"`);

        // ── Channels ──
        case 'channel.create': {
            const kind = str(d.kind) === 'huddle' ? 'Calls channel' : str(d.kind) === 'voice' ? 'voice channel' : 'channel';
            if (num(d.slowmode_seconds)) details.push(`Slowmode: ${slowmodeLabel(num(d.slowmode_seconds) ?? 0).toLowerCase()}`);
            if (d.age_restricted === true) details.push('Age-restricted (18+)');
            return out('hash', 'ok', `${actor} created the ${kind} ${channelLabel(str(d.name) ?? chanName)}`);
        }
        case 'channel.update': {
            const before = obj(d.before);
            const after = obj(d.after);
            const nowName = str(after.name) ?? chanName;
            const changed = Object.keys(after).filter(k => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
            const lines: string[] = [];
            for (const k of changed) {
                if (k === 'name') lines.push(`Renamed ${channelLabel(String(before.name))} to ${channelLabel(String(after.name))}`);
                else if (k === 'icon_name' || k === 'icon_emoji') lines.push('Icon changed');
                else if (k === 'topic') lines.push('Topic changed');
                else if (k === 'parent_category_id') lines.push(`Moved from ${containerName(before.parent_category_id)} to ${containerName(after.parent_category_id)}`);
                else if (k === 'position') lines.push('Moved in the list');
                else if (k === 'call_naming') lines.push('Call naming changed');
                else if (k === 'end_call_when_starter_leaves') lines.push(after[k] ? 'Calls now end when the starter leaves' : 'Calls no longer end when the starter leaves');
                else if (k === 'member_limit' || k === 'max_calls') lines.push('Limits changed');
                else if (k === 'slowmode_seconds') lines.push(num(after[k]) ? `Slowmode set to ${slowmodeLabel(num(after[k]) ?? 0).toLowerCase()}` : 'Slowmode turned off');
                else if (k === 'age_restricted') lines.push(after[k] ? 'Channel marked age-restricted (18+)' : 'Channel is no longer age-restricted');
            }
            const only = new Set(changed.map(k => (k === 'icon_name' || k === 'icon_emoji') ? 'icon' : k));
            if (only.size === 1 && only.has('name')) return out('hash', 'accent', `${actor} renamed ${channelLabel(String(before.name))} to ${channelLabel(String(after.name))}`);
            if (only.size === 1 && only.has('icon')) return out('hash', 'accent', `${actor} changed the icon of ${channelLabel(nowName)}`);
            if (only.size === 1 && only.has('parent_category_id')) return out('hash', 'accent', `${actor} moved ${channelLabel(nowName)} from ${containerName(before.parent_category_id)} to ${containerName(after.parent_category_id)}`);
            details.push(...lines);
            return out('hash', 'accent', `${actor} edited ${channelLabel(nowName)}`);
        }
        case 'channel.delete': {
            const extra = num(d.server_saved_destroyed);
            if (extra) details.push(`${extra} server-saved message${extra === 1 ? '' : 's'} removed with it`);
            return out('hash', 'danger', `${actor} deleted ${channelLabel(str(d.name) ?? chanName)}`);
        }
        case 'channel.reorder': {
            pushMoves(details, d, nameOf, containerName);
            const n = num(d.count);
            return out('layout', 'neutral', `${actor} reordered the channels${n ? ` (${n} listed)` : ''}`);
        }
        case 'channel.override.update': {
            overrideLines(details, d);
            return out('permissions', 'accent', `${actor} changed the permissions of ${overrideTarget(d, names)} on ${channelLabel(chanName)}`);
        }
        case 'channel.override.delete': {
            overrideLines(details, d);
            return out('permissions', 'neutral', `${actor} removed the permission override of ${overrideTarget(d, names)} on ${channelLabel(chanName)}`);
        }

        // ── Categories and sub-categories ──
        case 'category.create': return out('folder', 'ok', `${actor} created the category "${str(d.name) ?? catName(d.category_id)}"`);
        case 'category.update': return categoryEdit('category', actor, d, nameOf, details, out);
        case 'category.delete': {
            if (d.with_contents === true) {
                contentsLines(details, d);
                return out('folder', 'danger', `${actor} deleted the category "${str(d.name) ?? catName(d.category_id)}" and everything in it`);
            }
            const subs = num(d.promoted_subcategories);
            if (subs) details.push(`${subs} sub-categor${subs === 1 ? 'y' : 'ies'} moved up to the top level`);
            return out('folder', 'danger', `${actor} deleted the category "${str(d.name) ?? catName(d.category_id)}"`);
        }
        case 'category.reorder': {
            const cats = Array.isArray(d.categories) ? d.categories : [];
            for (const c of cats) { const n = str(obj(c).name); if (n) details.push(`Moved "${n}"`); }
            return out('layout', 'neutral', `${actor} reordered the categories`);
        }
        case 'category.override.update': {
            overrideLines(details, d);
            return out('permissions', 'accent', `${actor} changed the permissions of ${overrideTarget(d, names)} on the category "${catName(d.category_id)}"`);
        }
        case 'category.override.delete': {
            overrideLines(details, d);
            return out('permissions', 'neutral', `${actor} removed the permission override of ${overrideTarget(d, names)} on the category "${catName(d.category_id)}"`);
        }
        case 'subcategory.create': {
            const parent = containerName(d.parent_category_id);
            return out('folder', 'ok', `${actor} created the sub-category "${str(d.name) ?? catName(d.category_id, 'a sub-category')}" in ${parent}`);
        }
        case 'subcategory.update': return categoryEdit('sub-category', actor, d, nameOf, details, out);
        case 'subcategory.move': {
            const before = obj(d.before);
            const after = obj(d.after);
            const n = str(d.name) ?? str(after.name) ?? catName(d.category_id, 'a sub-category');
            const to = after.parent_category_id ?? null;
            const from = before.parent_category_id ?? null;
            if (str(before.name) && str(after.name) && before.name !== after.name) details.push(`Renamed from "${String(before.name)}"`);
            if (!to) return out('folder', 'accent', `${actor} moved the sub-category "${n}" out to the top level`);
            if (!from) return out('folder', 'accent', `${actor} made the category "${n}" a sub-category of ${containerName(to)}`);
            return out('folder', 'accent', `${actor} moved the sub-category "${n}" into ${containerName(to)}`);
        }
        case 'subcategory.delete': {
            if (d.with_contents === true) {
                contentsLines(details, d);
                return out('folder', 'danger', `${actor} deleted the sub-category "${str(d.name) ?? catName(d.category_id, 'a sub-category')}" and everything in it`);
            }
            const parent = str(d.parent_category_id);
            if (parent) details.push(`Its contents moved up into ${containerName(parent)}`);
            return out('folder', 'danger', `${actor} deleted the sub-category "${str(d.name) ?? catName(d.category_id, 'a sub-category')}"`);
        }

        // ── Dividers and the list layout ──
        case 'divider.create': return out('divider', 'ok', `${actor} created ${dividerName(d)}${panelNote(d)}`);
        case 'divider.update': {
            const before = obj(d.before);
            const after = obj(d.after);
            for (const k of Object.keys(after)) {
                if (JSON.stringify(before[k] ?? null) === JSON.stringify(after[k] ?? null)) continue;
                if (k === 'label') details.push(`Label: "${String(before.label ?? '')}" to "${String(after.label ?? '')}"`);
                else if (k === 'style') details.push(`Style: ${String(before.style)} to ${String(after.style)}`);
                else if (k === 'color') details.push('Color changed');
            }
            return out('divider', 'accent', `${actor} edited ${dividerName({ ...d, label: str(after.label) ?? d.label })}${panelNote(d)}`);
        }
        case 'divider.delete': return out('divider', 'danger', `${actor} deleted ${dividerName(d)}${panelNote(d)}`);
        case 'layout.update': {
            const moves = Array.isArray(d.moves) ? d.moves : [];
            const re = num(d.reordered);
            if (moves.length === 1 && num(d.moved) === 1) {
                const m = obj(moves[0]);
                const kind = m.kind === 'subcategory' ? 'sub-category' : m.kind === 'divider' ? 'divider' : 'channel';
                const nm = str(m.name) ?? `a ${kind}`;
                const shown = kind === 'channel' ? `#${nm}` : `"${nm}"`;
                if (re) details.push(`${re} other item${re === 1 ? '' : 's'} changed position`);
                return out('layout', 'accent', `${actor} moved the ${kind} ${shown} into ${containerName(m.to)}`);
            }
            pushMoves(details, d, nameOf, containerName);
            if (re) details.push(`${re} item${re === 1 ? '' : 's'} changed position`);
            return out('layout', 'neutral', `${actor} rearranged the channel list`);
        }

        // ── Server ──
        case 'server.update': {
            if (d.created === true) {
                return out('server', 'ok', `${actor} created the server${str(d.source) ? ' from a template' : ''}`);
            }
            const before = obj(d.before);
            const after = obj(d.after);
            for (const k of Object.keys(after)) {
                if (JSON.stringify(before[k] ?? null) === JSON.stringify(after[k] ?? null)) continue;
                if (k === 'name') details.push(`Name: "${String(before.name)}" to "${String(after.name)}"`);
                else if (k === 'description') details.push('Description changed');
                else if (k === 'icon_attachment') details.push(after[k] ? 'Icon changed' : 'Icon removed');
                else if (k === 'banner_attachment') details.push(after[k] ? 'Banner changed' : 'Banner removed');
                else if (k === 'default_notification_level') details.push(`Default notifications: ${String(before[k])} to ${String(after[k])}`);
                else if (k === 'guide_enabled') details.push(after[k] === false ? 'Server guide turned off' : 'Server guide turned on');
                else if (k === 'message_styles') details.push(`Message styles: ${messageStylesLabel(before[k])} to ${messageStylesLabel(after[k])}`);
                else if (k === 'system_channel_id') details.push(after[k] ? `System messages now go to ${channelLabel(nameOf(after[k], 'a channel'))}` : 'System messages turned off');
            }
            return out('server', 'accent', `${actor} changed the server settings`);
        }
        case 'server.transfer_ownership': {
            const prev = str(d.previous_owner_user_id);
            if (prev && names[prev]) details.push(`Previous owner: ${names[prev]}`);
            return out('crown', 'accent', `${actor} transferred ownership to ${target}`);
        }

        // ── Invites, emojis ──
        case 'invite.create': {
            const max = num(d.max_uses);
            if (max) details.push(`${max} use${max === 1 ? '' : 's'} allowed`);
            if (str(d.expires_at)) details.push('Expires');
            return out('link', 'ok', `${actor} created an invite link`);
        }
        case 'invite.delete': return out('link', 'danger', `${actor} deleted an invite link`);
        case 'emoji.create': return out('smile', 'ok', `${actor} added the emoji :${str(d.name) ?? 'emoji'}:`);
        case 'emoji.update': return out('smile', 'accent', `${actor} renamed the emoji :${str(d.before) ?? 'emoji'}: to :${str(d.after) ?? 'emoji'}:`);
        case 'emoji.delete': return out('smile', 'danger', `${actor} deleted the emoji :${str(d.name) ?? 'emoji'}:`);

        // ── Pins and server saves (never their content) ──
        case 'channel.pin.create': return out('pin', 'neutral', `${actor} pinned a message in ${channelLabel(chanName)}`);
        case 'channel.pin.delete': return out('pin', 'neutral', `${actor} unpinned a message in ${channelLabel(chanName)}`);
        case 'channel.pin.autoremove_on_delete': return out('pin', 'neutral', `A pin in ${channelLabel(chanName)} was removed with its message`);
        case 'channel.save.create': return out('save', 'neutral', `${actor} saved a message to the server in ${channelLabel(chanName)}`);
        case 'channel.save.delete': return out('save', 'neutral', `${actor} removed a server-saved message in ${channelLabel(chanName)}`);

        // ── Message-history import (counts only, never content) ──
        case 'import.start': {
            const n = typeof d.channels === 'number' ? d.channels : null;
            return out('save', 'accent', `${actor} started importing message history${n !== null ? ` into ${n} channel${n === 1 ? '' : 's'}` : ''}`);
        }
        case 'import.complete': {
            const n = typeof d.rows === 'number' ? d.rows : null;
            return out('save', 'ok', `${actor} finished importing message history${n !== null ? ` (${fmtCount(n)} message${n === 1 ? '' : 's'})` : ''}`);
        }
        case 'import.cancel': {
            const n = typeof d.deleted === 'number' ? d.deleted : 0;
            return out('save', 'danger', `${actor} stopped a message import${n > 0 ? ` and deleted ${fmtCount(n)} imported message${n === 1 ? '' : 's'}` : ''}`);
        }
        case 'import.save': {
            const n = typeof d.count === 'number' ? d.count : 0;
            return out(d.pinned ? 'pin' : 'save', 'neutral', `${actor} ${d.pinned ? 'saved and pinned' : 'saved'} ${fmtCount(n)} imported message${n === 1 ? '' : 's'} in ${channelLabel(chanName)}`);
        }

        // ── Calls ──
        case 'huddle.call.spawn': return out('phone', 'ok', `${actor} started a call${str(d.name) ? ` "${String(d.name)}"` : ''} in ${channelLabel(chanName)}`);
        case 'huddle.call.rename': return out('phone', 'neutral', `${actor} renamed a call in ${channelLabel(chanName)} to "${str(d.after) ?? 'a new name'}"`);
        case 'huddle.call.destroy': {
            const r = str(d.reason);
            if (r) details.push(`Reason: ${r.replace(/_/g, ' ')}`);
            return out('phone', 'danger', `A call in ${channelLabel(chanName)} was ended${e.actor_username ? ` by ${actor}` : ''}`);
        }
        case 'huddle.member.move': return out('phone', 'neutral', `${actor} moved ${target} into a call in ${channelLabel(chanName)}`);
        case 'huddle.member.disconnect': return out('phone', 'danger', `${actor} disconnected ${target} from a call in ${channelLabel(chanName)}`);

        // ── Verification (contract 18): who decided what; a member's answers never reach the log ──
        case 'app.verify_decision': {
            if (str(d.door)) details.push(i18n.t('Door: {door}', { door: String(d.door) }));
            if (str(d.note)) details.push(i18n.t('Note: {note}', { note: String(d.note) }));
            const v = { actor, target };
            switch (d.decision) {
                case 'pass': return out('shield', 'ok', i18n.t('{actor} let {target} through Verification', v));
                case 'refuse': return out('shield', 'danger', i18n.t('{actor} told {target} "not now" in Verification', v));
                case 'again': return out('shield', 'neutral', i18n.t('{actor} gave {target} new tries in Verification', v));
                case 'role': return out('shield', 'neutral', i18n.t('{actor} started the role for {target} again after Verification', v));
                case 'rerun': return out('shield', 'accent', i18n.t('{actor} asked {target} to verify again', v));
                case 'end': return out('shield', 'danger', i18n.t('{actor} took the Verification pass of {target} away', v));
                default: return out('shield', 'accent', i18n.t('{actor} asked everybody to verify again ({count})', { actor, count: num(d.count) ?? 0 }));
            }
        }
        case 'app.verify_settings':
            return out('shield', 'accent', d.switched === 'on' ? i18n.t('{actor} switched Verification on', { actor }) : d.switched === 'off' ? i18n.t('{actor} switched Verification off', { actor }) : i18n.t('{actor} changed the Verification settings', { actor }));
        case 'app.verify_raid':
            return out('shield', d.on ? 'danger' : 'neutral', d.by === 'automatic' ? i18n.t('Verification switched raid mode on by itself') : d.on ? i18n.t('{actor} switched raid mode on in Verification', { actor }) : i18n.t('{actor} switched raid mode off in Verification', { actor }));
        case 'app.verify_setup':
            if (str(d.role)) details.push(i18n.t('Role: {role}', { role: String(d.role) }));
            return out('shield', 'accent', d.did === 'set up' ? i18n.t('{actor} used the Verification helper to set up the server', { actor }) : i18n.t('{actor} took the Verification set-up back', { actor }));

        // ── Warnings, cases and appeals ──
        case 'member.warn': {
            const cn = num(d.case_number); if (cn) details.push(i18n.t('Case #{n}', { n: cn }));
            const step = num(d.ladder_step); const act = str(d.ladder_action);
            if (step && act) details.push(i18n.t('Reached step {step} of the warning ladder ({action})', { step, action: LADDER_ACTION_WORDS[act] ?? humanizeAction(act).toLowerCase() }));
            if (!reason) details.push(i18n.t('No reason given'));
            return out('shield', 'danger', i18n.t('{actor} warned {target}', { actor, target }));
        }
        case 'member.warn_clear': {
            const cn = num(d.case_number); if (cn) details.push(i18n.t('Case #{n}', { n: cn }));
            return out('shield', 'ok', i18n.t('{actor} cleared a warning for {target}', { actor, target }));
        }
        case 'member.softban': {
            if (!reason) details.push(i18n.t('No reason given'));
            return out('ban', 'danger', i18n.t('{actor} removed {target} and deleted their recent messages (they can rejoin)', { actor, target }));
        }
        case 'case.close': {
            const many = Array.isArray(d.case_numbers) ? d.case_numbers.length : 0;
            if (many) return out('shield', 'ok', i18n.t('{actor} closed {n, plural, one {# case} other {# cases}}', { actor, n: many }));
            const cn = num(d.case_number);
            return out('shield', 'ok', cn ? i18n.t('{actor} closed case #{n} about {target}', { actor, n: cn, target }) : i18n.t('{actor} closed a case about {target}', { actor, target }));
        }
        case 'case.appeal': {
            const cn = num(d.case_number); if (cn) details.push(i18n.t('Case #{n}', { n: cn }));
            return out('shield', d.decision === 'accepted' ? 'ok' : 'neutral', d.decision === 'accepted' ? i18n.t('{actor} accepted {target}’s appeal', { actor, target }) : i18n.t('{actor} turned down {target}’s appeal', { actor, target }));
        }
        // ── Automatic protection ──
        case 'honeypot.trip': return out('shield', 'danger', i18n.t('{target} posted in the trap channel {channel}', { target, channel: channelLabel(chanName) }));
        case 'spam.flood': case 'spam.reaction': {
            const n = num(d.count), w = num(d.window_s);
            if (n !== null && w !== null) details.push(i18n.t('{n} in {w} seconds', { n, w }));
            if (d.test === true) details.push(i18n.t('Test only: nothing was done'));
            const what = e.action === 'spam.flood' ? i18n.t('sent messages too fast') : i18n.t('added reactions too fast');
            return out('shield', d.test === true ? 'neutral' : 'danger', i18n.t('Spam protection noticed that {target} {what}', { target, what }));
        }
        case 'join.flag': {
            const c = str(d.check); if (c) details.push(i18n.t('Check: {check}', { check: humanizeAction(c).toLowerCase() }));
            return out('userPlus', 'accent', i18n.t('Join checks held {target} for a moderator to look at', { target }));
        }
        case 'lockdown.extend': {
            const m = num(d.added_minutes); if (m) details.push(i18n.t('{t} longer', { t: fmtDuration(m * 60) }));
            const until = str(d.until);
            if (until && !Number.isNaN(Date.parse(until))) details.push(i18n.t('Until {when}', { when: formatDateTime(new Date(until), undefined, { dateStyle: 'medium', timeStyle: 'short' }) }));
            return out('shield', 'danger', i18n.t('{actor} extended the lockdown', { actor }));
        }
        case 'alert.dismiss': {
            const n = num(d.count) ?? 1;
            return out('shield', 'neutral', i18n.t('{actor} dismissed {n, plural, one {a safety alert} other {# safety alerts}}', { actor, n }));
        }
        case 'channel.lock': {
            const exp = str(d.expires_at);
            if (exp && !Number.isNaN(Date.parse(exp))) details.push(i18n.t('Until {when}', { when: formatDateTime(new Date(exp), undefined, { dateStyle: 'medium', timeStyle: 'short' }) }));
            return out('hash', 'danger', d.automatic === true ? i18n.t('{channel} was locked automatically', { channel: channelLabel(chanName) }) : i18n.t('{actor} locked {channel}', { actor, channel: channelLabel(chanName) }));
        }
        case 'channel.unlock':
            return out('hash', 'ok', d.automatic === true ? i18n.t('{channel} unlocked on its own (its lock ended)', { channel: channelLabel(chanName) }) : i18n.t('{actor} unlocked {channel}', { actor, channel: channelLabel(chanName) }));
        case 'invite.use': return out('link', 'ok', e.target_username ? i18n.t('{actor} joined with {target}’s invite link', { actor, target }) : i18n.t('{actor} joined with an invite link', { actor }));
        // ── Rules and filters ──
        case 'ruleset.publish': {
            const v = num(d.version), r = num(d.rules);
            if (r !== null) details.push(i18n.t('{n, plural, one {# filter} other {# filters}} in force', { n: r }));
            if (v) details.push(i18n.t('Version {v}', { v }));
            return out('shield', 'accent', i18n.t('{actor} saved the message filters', { actor }));
        }
        case 'rules.gate': {
            if (d.reaccept === true) details.push(i18n.t('Everyone must accept the rules again'));
            return out('shield', 'accent', d.gate === false ? i18n.t('{actor} stopped asking new members to accept the rules', { actor }) : d.gate === true ? i18n.t('{actor} now asks new members to accept the rules', { actor }) : i18n.t('{actor} changed who must accept the rules', { actor }));
        }
        // ── Automations, role pickers, welcome ──
        case 'automation.create': return out('info', 'ok', i18n.t('{actor} created the automation "{name}"', { actor, name: str(d.name) ?? i18n.t('Untitled') }));
        case 'automation.update': return out('info', 'accent', i18n.t('{actor} edited the automation "{name}"', { actor, name: str(d.name) ?? i18n.t('Untitled') }));
        case 'automation.delete': return out('info', 'danger', i18n.t('{actor} deleted the automation "{name}"', { actor, name: str(d.name) ?? i18n.t('Untitled') }));
        case 'automation.pause': {
            const r = str(d.reason); if (r) details.push(i18n.t('Why: {why}', { why: humanizeAction(r).toLowerCase() }));
            return out('info', 'neutral', e.actor_user_id ? i18n.t('{actor} paused an automation', { actor }) : i18n.t('An automation paused itself'));
        }
        case 'app.auto_update': {
            const added = [...(Array.isArray(d.new_capabilities) ? d.new_capabilities : []), ...(Array.isArray(d.new_websites) ? d.new_websites : []), ...(Array.isArray(d.new_permissions) ? d.new_permissions : [])];
            if (added.length) details.push(i18n.t('New: {list}', { list: added.map(String).join(', ') }));
            if (d.chat === 'added') details.push(i18n.t('It adds a chat.'));
            if (d.chat === 'removed') details.push(i18n.t('It removes its chat. Old messages are kept.'));
            if (Array.isArray(d.runs_on)) details.push(i18n.t('Runs on: {where}', { where: platformLabel(d.runs_on) }));
            return out('info', 'accent', i18n.t('{app} updated to {version} automatically', { app: str(d.app_name) ?? i18n.t('An app'), version: str(d.version) ?? '?' }));
        }
        case 'app.auto_update_setting': {
            const app = str(d.app_name);
            if (!app) return out('info', 'accent', d.auto_update === true ? i18n.t('{actor} turned automatic app updates on', { actor }) : i18n.t('{actor} turned automatic app updates off', { actor }));
            return out('info', 'accent', d.mode === 'always' ? i18n.t('{actor} set {app} to always update', { actor, app })
                : d.mode === 'never' ? i18n.t('{actor} set {app} to never update by itself', { actor, app })
                    : i18n.t('{actor} set {app} to follow the server for updates', { actor, app }));
        }
        case 'automation.resume': return out('info', 'ok', i18n.t('{actor} switched an automation back on', { actor }));
        case 'automation.settings': {
            const sec = str(d.section) ?? '';
            const what = SETTINGS_SECTION_WORDS[sec] ?? humanizeAction(sec).toLowerCase();
            return out(sec === 'welcome' || sec === 'onboarding' ? 'userPlus' : sec === 'sticky_roles' ? 'role' : 'info', 'accent', i18n.t('{actor} changed {what}', { actor, what }));
        }
        case 'rolemenu.update':
            return out('role', d.before === null ? 'ok' : 'accent', d.before === null ? i18n.t('{actor} created the role picker "{name}"', { actor, name: str(d.name) ?? i18n.t('Untitled') }) : i18n.t('{actor} edited the role picker "{name}"', { actor, name: str(d.name) ?? i18n.t('Untitled') }));
        case 'rolemenu.delete': return out('role', 'danger', i18n.t('{actor} deleted the role picker "{name}"', { actor, name: str(d.name) ?? i18n.t('Untitled') }));
        case 'infocard.update':
            return out('pin', 'accent', d.after === null ? i18n.t('{actor} removed the info card in {channel}', { actor, channel: channelLabel(chanName) }) : i18n.t('{actor} updated the info card in {channel}', { actor, channel: channelLabel(chanName) }));
        case 'scheduled_message.create': {
            const n = num(d.count) ?? 1;
            const first = str(d.first_release_at);
            if (first && !Number.isNaN(Date.parse(first))) details.push(i18n.t('First one {when}', { when: formatDateTime(new Date(first), undefined, { dateStyle: 'medium', timeStyle: 'short' }) }));
            if (d.recurring === true) details.push(i18n.t('Repeats'));
            return out('hash', 'ok', i18n.t('{actor} scheduled {n, plural, one {a message} other {# messages}} in {channel}', { actor, n, channel: channelLabel(chanName) }));
        }
        case 'scheduled_message.cancel': return out('hash', 'neutral', d.series_id ? i18n.t('{actor} canceled a repeating scheduled message', { actor }) : i18n.t('{actor} canceled a scheduled message', { actor }));
        // ── Discovery, stickers, apps, webhooks, export ──
        case 'discovery.listing_update': {
            if (d.back_to_review === true) details.push(i18n.t('Sent back for review'));
            return out('server', 'accent', i18n.t('{actor} edited the server’s Discover listing', { actor }));
        }
        case 'discovery.submit': return out('server', 'ok', i18n.t('{actor} sent the server to Discover for review', { actor }));
        case 'discovery.withdraw': return out('server', 'neutral', i18n.t('{actor} took the server out of Discover', { actor }));
        case 'sticker.create': return out('smile', 'ok', i18n.t('{actor} added the sticker "{name}"', { actor, name: str(d.name) ?? i18n.t('sticker') }));
        case 'sticker.update': return out('smile', 'accent', i18n.t('{actor} renamed a sticker to "{name}"', { actor, name: str(d.after) ?? str(d.name) ?? i18n.t('sticker') }));
        case 'sticker.delete': return out('smile', 'danger', i18n.t('{actor} deleted the sticker "{name}"', { actor, name: str(d.name) ?? i18n.t('sticker') }));
        case 'audit.export': return out('info', 'neutral', i18n.t('{actor} downloaded {n, plural, one {# audit log entry} other {# audit log entries}}', { actor, n: num(d.count) ?? 0 }));
        case 'app.install': {
            const perms = strs(d.permissions); if (perms.length) details.push(i18n.t('Can: {perms}', { perms: perms.slice(0, 6).map(p => humanizeAction(p).toLowerCase()).join(', ') }));
            return out('server', 'ok', i18n.t('{actor} added the app {app}', { actor, app: str(d.app_name) ?? target }));
        }
        case 'app.update': return out('server', 'accent', i18n.t('{actor} changed what the app {app} can do', { actor, app: str(d.app_name) ?? target }));
        case 'app.uninstall': return out('server', 'danger', i18n.t('{actor} removed the app {app}', { actor, app: str(d.app_name) ?? target }));
        case 'app.quarantine': return out('shield', 'danger', i18n.t('Rogue-moderator protection froze the app {app}', { app: target }));
        case 'app.command_permissions': return out('permissions', 'accent', i18n.t('{actor} changed who can use the commands of {app}', { actor, app: target }));
        case 'webhook.create': return out('link', 'ok', i18n.t('{actor} created the webhook "{name}" in {channel}', { actor, name: str(d.webhook_name) ?? i18n.t('webhook'), channel: channelLabel(chanName) }));
        case 'webhook.update': return out('link', 'accent', i18n.t('{actor} edited the webhook "{name}" in {channel}', { actor, name: str(d.webhook_name) ?? i18n.t('webhook'), channel: channelLabel(chanName) }));
        case 'webhook.delete': return out('link', 'danger', i18n.t('{actor} deleted the webhook "{name}"', { actor, name: str(d.webhook_name) ?? i18n.t('webhook') }));

        default:
            return fallback(e);
    }
}

// ── Shared pieces ─────────────────────────────────────────────────────────

function dividerName(d: Obj): string {
    const label = str(d.label);
    return label ? i18n.t('the divider "{label}"', { label }) : i18n.t('a divider');
}

function panelNote(d: Obj): string {
    return d.list_kind === 'calls' ? ' ' + i18n.t('in the Calls panel') : '';
}

function overrideTarget(d: Obj, names: Record<string, string>): string {
    const id = str(d.target_id);
    const kind = d.target_kind === 'member' ? 'member' : 'role';
    const nm = id ? names[id] : undefined;
    if (kind === 'member') return nm ?? 'a member';
    return nm ? `the ${nm} role` : 'a role';
}

function overrideLines(details: string[], d: Obj): void {
    const allow = strs(d.allow_names);
    const deny = strs(d.deny_names);
    if (allow.length) details.push(`Allowed: ${list(allow)}`);
    if (deny.length) details.push(`Denied: ${list(deny)}`);
    const bAllow = strs(d.before_allow_names);
    const bDeny = strs(d.before_deny_names);
    if (bAllow.length || bDeny.length) {
        const parts: string[] = [];
        if (bAllow.length) parts.push(`allowed ${list(bAllow)}`);
        if (bDeny.length) parts.push(`denied ${list(bDeny)}`);
        details.push(`Before: ${parts.join('; ')}`);
    }
}

function pushMoves(
    details: string[], d: Obj,
    nameOf: (id: unknown, alt: string) => string,
    containerName: (id: unknown) => string,
): void {
    const moves = Array.isArray(d.moves) ? d.moves : [];
    for (const raw of moves) {
        const m = obj(raw);
        const kind = m.kind === 'subcategory' ? 'sub-category' : m.kind === 'divider' ? 'divider' : 'channel';
        const nm = str(m.name) ?? nameOf(m.id, `a ${kind}`);
        const shown = kind === 'channel' ? `#${nm}` : `"${nm}"`;
        details.push(i18n.t('Moved {kind} {shown} from {containerName} to {containerName2}', { kind, shown, containerName: containerName(m.from), containerName2: containerName(m.to) }));
    }
    const total = num(d.moved);
    if (total && total > moves.length) details.push(`...and ${total - moves.length} more`);
}

/** What a "delete with contents" took with it: counts, then the channel names. */
function contentsLines(details: string[], d: Obj): void {
    const parts = [
        [num(d.channels_deleted), 'channel', 'channels'],
        [num(d.subcategories_deleted), 'sub-category', 'sub-categories'],
        [num(d.dividers_deleted), 'divider', 'dividers'],
    ] as const;
    const said = parts.filter(([n]) => !!n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
    if (said.length) details.push(`Deleted ${said.join(', ')}`);
    const chans = Array.isArray(d.channels) ? d.channels : [];
    for (const c of chans) { const n = str(obj(c).name); if (n) details.push(`#${n}`); }
    if (d.truncated === true) details.push('…and more');
    const saved = num(d.server_saved_destroyed);
    if (saved) details.push(`${saved} server-saved message${saved === 1 ? '' : 's'} destroyed`);
    const calls = num(d.calls_ended);
    if (calls) details.push(`${calls} live call${calls === 1 ? '' : 's'} ended`);
}

function categoryEdit(
    kind: 'category' | 'sub-category', actor: string, d: Obj,
    nameOf: (id: unknown, alt: string) => string,
    details: string[],
    out: (icon: AuditIcon, tone: AuditTone, sentence: string) => AuditDescription,
): AuditDescription {
    const before = obj(d.before);
    const after = obj(d.after);
    const now = str(d.name) ?? str(after.name) ?? nameOf(d.category_id, `a ${kind}`);
    if (str(before.name) && str(after.name) && before.name !== after.name) {
        return out('folder', 'accent', `${actor} renamed the ${kind} "${String(before.name)}" to "${String(after.name)}"`);
    }
    if (JSON.stringify(before.icon_name ?? null) !== JSON.stringify(after.icon_name ?? null)) details.push('Icon changed');
    // Divider categories: the header look.
    const styleBefore = str(before.header_style);
    const styleAfter = str(after.header_style);
    if (!styleBefore && styleAfter) details.push(i18n.t('Now a divider category ({styleAfter} style)', { styleAfter }));
    else if (styleBefore && !styleAfter) details.push(i18n.t('Now an ordinary category'));
    else if (styleBefore && styleAfter && styleBefore !== styleAfter) details.push(i18n.t('Divider style changed from {styleBefore} to {styleAfter}', { styleBefore, styleAfter }));
    if (styleBefore && styleAfter && JSON.stringify(before.header_color ?? null) !== JSON.stringify(after.header_color ?? null)) details.push(i18n.t('Divider color changed'));
    return out('folder', 'accent', `${actor} edited the ${kind} "${now}"`);
}
