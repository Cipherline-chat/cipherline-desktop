/**
 * Burst coalescing (SPEC 4.2): consecutive entries by the SAME actor with the SAME action less than 3 minutes
 * apart collapse into one row ("Priya deleted 42 messages from zed.zip in #memes"). Pure, unit-tested.
 *
 * Runs over everything loaded so far, so a burst split by a page boundary merges once the next page arrives.
 * Entries that carry a before/after (a settings change) or whose own detail matters (safety, lockdown, rules,
 * snapshots, server settings) never coalesce: two edits a minute apart are two different edits.
 */
import { humanizeAction } from '../auditLog';
import type { AuditRow } from './auditModel';
import { t } from '../../../i18n';

export const BURST_GAP_MS = 3 * 60_000;

export type AuditItem =
    | { kind: 'row'; entry: AuditRow }
    | { kind: 'burst'; id: string; /** newest first */ entries: AuditRow[] };

const NEVER_COALESCE = ['safety.', 'lockdown.', 'ruleset.', 'rules.', 'snapshot.', 'server.', 'antinuke.', 'raid.', 'audit.', 'automation.'];

export function actorKey(e: AuditRow): string {
    return e.actor_user_id ? `u:${e.actor_user_id}` : e.actor_label ? `l:${e.actor_label}` : 'none';
}

function hasDiff(e: AuditRow): boolean {
    const d = e.data_jsonb;
    return !!d && typeof d === 'object' && ('before' in (d as object) || 'after' in (d as object));
}

export function canCoalesce(e: AuditRow): boolean {
    return actorKey(e) !== 'none' && !hasDiff(e) && !NEVER_COALESCE.some(p => e.action.startsWith(p));
}

const ms = (e: AuditRow) => new Date(e.created_at).getTime();

/** `rows` newest first. A run of 2 or more compatible neighbours becomes one burst; the chain may be longer than 3 minutes overall. */
export function coalesce(rows: readonly AuditRow[]): AuditItem[] {
    const out: AuditItem[] = [];
    let i = 0;
    while (i < rows.length) {
        const first = rows[i];
        let j = i + 1;
        if (canCoalesce(first)) {
            while (
                j < rows.length && canCoalesce(rows[j])
                && rows[j].action === first.action && actorKey(rows[j]) === actorKey(first)
                && ms(rows[j - 1]) - ms(rows[j]) < BURST_GAP_MS
            ) j++;
        }
        if (j - i >= 2) out.push({ kind: 'burst', id: `burst:${first.id}`, entries: rows.slice(i, j) });
        else out.push({ kind: 'row', entry: first });
        i = j;
    }
    return out;
}

const same = <T,>(xs: Array<T | null | undefined>): T | null => (xs.length && xs.every(x => x != null && x === xs[0]) ? (xs[0] as T) : null);

const dataOf = (e: AuditRow): Record<string, unknown> => (e.data_jsonb && typeof e.data_jsonb === 'object' ? e.data_jsonb as Record<string, unknown> : {});
const roleOf = (e: AuditRow): string | null => e.target_role_name ?? (typeof dataOf(e).role_name === 'string' ? dataOf(e).role_name as string : null);

/** "deleted 42 messages from zed.zip in #memes": the verb phrase only (the actor is named by the row). */
export function burstPhrase(entries: readonly AuditRow[]): string {
    const n = entries.length;
    const target = same(entries.map(e => e.target_username));
    const channel = same(entries.map(e => e.target_channel_name));
    const role = same(entries.map(roleOf));
    switch (entries[0].action) {
        case 'message.delete': return `deleted ${n} messages${target ? ` from ${target}` : ''}${channel ? ` in #${channel}` : ''}`;
        case 'member.ban': case 'member.temp_ban': return `banned ${n} members`;
        case 'member.kick': return `kicked ${n} members`;
        case 'member.unban': return `unbanned ${n} members`;
        case 'member.mute': return `timed out ${n} members`;
        case 'member.unmute': return `ended ${n} timeouts`;
        case 'member.role_added': return role ? `gave ${n} members the ${role} role` : `gave roles to ${n} members`;
        case 'member.role_removed': return role ? `took the ${role} role from ${n} members` : `took roles from ${n} members`;
        case 'channel.create': return `created ${n} channels`;
        case 'channel.delete': return `deleted ${n} channels`;
        case 'channel.update': return `changed ${n} channels`;
        case 'role.create': return `created ${n} roles`;
        case 'role.delete': return `deleted ${n} roles`;
        case 'role.update': return `changed ${n} roles`;
        case 'category.delete': case 'subcategory.delete': return `deleted ${n} categories`;
        case 'join.approve': return `let ${n} people in`;
        case 'join.deny': return `turned ${n} people away`;
        case 'member.release': return `released ${n} people`;
        case 'invite.create': return `created ${n} invite links`;
        case 'invite.delete': case 'invite.revoke': return `revoked ${n} invite links`;
        case 'emoji.create': return `added ${n} emojis`;
        case 'emoji.delete': return `removed ${n} emojis`;
        case 'sticker.create': return `added ${n} stickers`;
        case 'channel.pin.create': return `pinned ${n} messages`;
        case 'channel.pin.delete': return `unpinned ${n} messages`;
        default: return t('{action} ({n} times)', { action: humanizeAction(entries[0].action).toLowerCase(), n });
    }
}
