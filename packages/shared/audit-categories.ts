/**
 * Audit-log categories: ONE mapping from the dotted `audit_log_entries.action` strings to the eight
 * categories the log is filtered by, shared by the API (turns a category filter into SQL prefixes),
 * desktop and phone (labels, descriptions, counts). docs/design/moderation-ux/SPEC.md section 4.3 / 4.7.
 *
 * Pure data + pure functions. A new action needs NO change here to keep working: an action that no
 * prefix claims falls into `server` ("Server settings"), so it still shows up under a category.
 */

export type AuditCategoryId =
    | 'members' | 'messages' | 'channels' | 'roles' | 'safety' | 'rules' | 'invites' | 'server';

export interface AuditCategory {
    id: AuditCategoryId;
    label: string;
    description: string;
    /** Action prefixes this category owns. The LONGEST matching prefix across all categories wins. */
    prefixes: readonly string[];
}

export const AUDIT_CATEGORIES: readonly AuditCategory[] = [
    { id: 'members', label: 'Members', description: 'Joins, leaves, bans, kicks, timeouts, nicknames and role changes on a person',
        prefixes: ['member.', 'join.'] },
    { id: 'messages', label: 'Messages', description: 'Deleted messages, purges, pins and saves',
        prefixes: ['message.', 'channel.pin.', 'channel.save.'] },
    { id: 'channels', label: 'Channels', description: 'Channels, categories, dividers, calls and layout',
        prefixes: ['channel.', 'category.', 'subcategory.', 'divider.', 'layout.', 'huddle.'] },
    { id: 'roles', label: 'Roles', description: 'Roles created, edited, deleted or reordered',
        prefixes: ['role.'] },
    { id: 'safety', label: 'Safety & reports', description: 'Protection level, lockdown, raids, snapshots, restores and reports',
        prefixes: ['safety.', 'lockdown.', 'raid.', 'antinuke.', 'snapshot.', 'report.', 'channel.restore'] },
    { id: 'rules', label: 'Rules & automations', description: 'Server rules, filters and automations',
        prefixes: ['ruleset.', 'rules.', 'automation.', 'automod.', 'filter.'] },
    { id: 'invites', label: 'Invites', description: 'Invite links created, used or revoked',
        prefixes: ['invite.'] },
    { id: 'server', label: 'Server settings', description: 'Name, icon, emojis, stickers, imports and exports',
        prefixes: ['server.', 'emoji.', 'sticker.', 'import.', 'audit.'] },
];

export const AUDIT_CATEGORY_IDS: readonly AuditCategoryId[] = AUDIT_CATEGORIES.map(c => c.id);

export function isAuditCategoryId(v: string): v is AuditCategoryId {
    return (AUDIT_CATEGORY_IDS as readonly string[]).includes(v);
}

/** The category an action belongs to (longest matching prefix wins; unclaimed actions are `server`). */
export function auditCategoryOf(action: string): AuditCategoryId {
    let best: AuditCategoryId = 'server';
    let bestLen = -1;
    for (const c of AUDIT_CATEGORIES) {
        for (const p of c.prefixes) {
            if (action.startsWith(p) && p.length > bestLen) { best = c.id; bestLen = p.length; }
        }
    }
    return best;
}

/**
 * SQL-shaped description of a category: LIKE patterns it includes, and LIKE patterns of LONGER prefixes owned
 * by OTHER categories that must be carved out (so `channels` does not swallow `channel.pin.*`).
 * `unclaimed` is true for `server`, which also takes every action no prefix claims.
 */
export function auditCategoryPatterns(id: AuditCategoryId): { include: string[]; exclude: string[]; unclaimed: boolean } {
    const own = AUDIT_CATEGORIES.find(c => c.id === id)!;
    const include = own.prefixes.map(p => p + '%');
    const exclude: string[] = [];
    for (const other of AUDIT_CATEGORIES) {
        if (other.id === id) continue;
        for (const op of other.prefixes) {
            if (own.prefixes.some(p => op.startsWith(p) && op.length > p.length)) exclude.push(op + '%');
        }
    }
    return { include, exclude, unclaimed: id === 'server' };
}

/** Saved "views": server-side presets so counts are right. */
export type AuditViewId = 'everything' | 'moderation' | 'settings';
export const AUDIT_VIEW_IDS: readonly AuditViewId[] = ['everything', 'moderation', 'settings'];
export function isAuditViewId(v: string): v is AuditViewId {
    return (AUDIT_VIEW_IDS as readonly string[]).includes(v);
}

/** `moderation`: people and safety actions, without the join/leave/nickname/role-change churn. */
export const AUDIT_MODERATION_VIEW = {
    include: ['member.%', 'join.%', 'message.%', 'report.%', 'safety.%', 'lockdown.%', 'raid.%', 'antinuke.%', 'snapshot.%', 'channel.restore'],
    exclude: ['member.join', 'member.leave', 'member.role_%', 'member.nickname_set'],
} as const;

/** Prefix of the `actor_label` written for a deleted (pseudonymised) moderator. */
export const AUDIT_FORMER_MODERATOR_PREFIX = 'Former moderator';
