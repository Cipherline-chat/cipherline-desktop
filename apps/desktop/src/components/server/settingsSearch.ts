import type { ServerSettingsTab } from '../../utils/serverSettingsAccess';

/**
 * "Find a setting" (docs/design/moderation-ux/SPEC.md 1.1): matches page names, the main settings inside each page and
 * their synonyms ("automod" -> Rules & filters, "immune" -> Protected roles, "mute" -> Time out) and jumps to the page.
 * Pure (no React, no I/O) and unit-tested. Only pages the viewer can see are offered, so search can never lead
 * anywhere the rail does not.
 */
export interface SettingsSearchEntry {
    id: string;
    tab: ServerSettingsTab;
    /** What the row says. A page entry is the page's own name. */
    label: string;
    /** The page it lives on, shown small under the label for non-page entries. */
    page: string;
    keywords: readonly string[];
    /** Members only: open the list with this filter chip already on. */
    membersFilter?: 'banned' | 'timed_out';
    isPage?: boolean;
}

const e = (tab: ServerSettingsTab, page: string, label: string, keywords: string[], extra: Partial<SettingsSearchEntry> = {}): SettingsSearchEntry =>
    ({ id: `${tab}:${label}`, tab, page, label, keywords, ...extra });

export const SETTINGS_INDEX: readonly SettingsSearchEntry[] = [
    // Pages
    e('overview', 'Overview', 'Overview', ['server name', 'description', 'icon', 'banner', 'delete server', 'transfer'], { isPage: true }),
    e('storage', 'Storage', 'Storage', ['saved', 'space', 'quota', 'limit', 'uploads'], { isPage: true }),
    e('members', 'Members', 'Members', ['people', 'kick', 'ban', 'nickname', 'who is here'], { isPage: true }),
    e('roles', 'Roles', 'Roles', ['permissions', 'colour', 'color', 'hierarchy', 'admin'], { isPage: true }),
    e('invites', 'Invites', 'Invites', ['links', 'invite link', 'revoke'], { isPage: true }),
    e('emojis', 'Emojis', 'Emojis', ['custom emoji', 'reactions'], { isPage: true }),
    e('stickers', 'Stickers', 'Stickers', ['custom stickers'], { isPage: true }),
    e('safety', 'Safety', 'Safety', ['protection', 'raid', 'security', 'lock', 'anti nuke'], { isPage: true }),
    e('rules', 'Rules & filters', 'Rules & filters', ['automod', 'filters', 'blocked words', 'links', 'spam', 'word list'], { isPage: true }),
    e('moderation', 'Moderation', 'Moderation', ['mods', 'cases', 'reports', 'punishments'], { isPage: true }),
    e('audit', 'Audit log', 'Audit log', ['history', 'log', 'who did what', 'changes'], { isPage: true }),
    e('welcome', 'Welcome & roles', 'Welcome & roles', ['join', 'new members', 'starter role', 'sticky roles', 'role menu'], { isPage: true }),
    e('automations', 'Automations', 'Automations', ['recipes', 'schedule', 'bots', 'automatic'], { isPage: true }),
    // Safety
    e('safety', 'Safety', 'Protection level', ['off', 'relaxed', 'balanced', 'strict', 'preset']),
    e('safety', 'Safety', 'Lock down the server', ['lockdown', 'raid', 'emergency', 'freeze', 'end lockdown']),
    e('safety', 'Safety', 'Join checks', ['account age', 'email', 'verified', 'new accounts', 'name patterns', 'puzzle', 'approval', 'waiting to join']),
    e('safety', 'Safety', 'Trap channel', ['honeypot', 'bots', 'do not post', 'catch spam']),
    e('safety', 'Safety', 'Spam and raids', ['flood', 'joins per minute', 'raid mode']),
    e('safety', 'Safety', 'Rogue-moderator protection', ['anti nuke', 'mass delete', 'trusted admins', 'budget']),
    e('safety', 'Safety', 'Restore a deleted channel', ['undo', 'recovery', 'snapshot', 'backup', 'restore']),
    e('safety', 'Safety', 'Friend-request safety', ['dm', 'direct messages', 'spam dms']),
    // Rules & filters
    e('rules', 'Rules & filters', 'Server rules', ['accept rules', 'rules text', 'agree', 'welcome gate']),
    e('rules', 'Rules & filters', 'Word and link lists', ['blocked words', 'allowed links', 'bad words', 'swear']),
    // Moderation
    e('moderation', 'Moderation', 'Cases', ['warnings', 'case number', 'history', 'pardon']),
    e('moderation', 'Moderation', 'Reports', ['reported messages', 'abuse', 'review']),
    e('moderation', 'Moderation', 'Protected roles', ['immune', 'cannot be banned', 'exempt']),
    e('moderation', 'Moderation', 'Punishments', ['warn ladder', 'require a reason', 'default timeout', 'ask before acting twice']),
    e('moderation', 'Moderation', 'Reasons', ['canned reasons', 'presets']),
    e('moderation', 'Moderation', 'Purge messages', ['delete many', 'clean up', 'bulk delete']),
    // Members
    e('members', 'Members', 'Time out a member', ['mute', 'timeout', 'silence', 'cooldown']),
    e('members', 'Members', 'Warn a member', ['warning', 'strike']),
    e('members', 'Members', 'Banned members', ['bans', 'unban', 'banned list'], { membersFilter: 'banned' }),
    e('members', 'Members', 'Timed-out members', ['muted', 'timeouts'], { membersFilter: 'timed_out' }),
    e('members', 'Members', 'Ban by ID', ['pre-emptive', 'user id', 'paste ids', 'bulk ban']),
    e('members', 'Members', 'Waiting to join', ['join requests', 'approval', 'applicants']),
    // Audit
    e('audit', 'Audit log', 'Export the audit log', ['csv', 'json', 'download']),
    e('audit', 'Audit log', 'Settings history', ['before after', 'restore', 'changed settings']),
    e('audit', 'Audit log', 'Log channels', ['mod log', 'mod-log', 'log channel', 'private log', 'moderation log']),
    e('audit', 'Audit log', 'Made through an AI assistant', ['ai', 'assistant', 'mcp', 'filter']),
    e('audit', 'Audit log', 'Removed messages', ['log edits', 'deleted messages', 'moderator copy', 'keep a copy']),
    e('safety', 'Safety', 'Message flood', ['spam', 'too fast', 'rate', 'slow down']),
    e('safety', 'Safety', 'Reaction spam', ['reactions', 'too fast', 'emoji spam']),
    e('safety', 'Safety', 'Let AI assistants change settings', ['ai', 'assistant', 'mcp', 'block ai']),
    // Community
    e('welcome', 'Welcome & roles', 'Starting roles', ['default role', 'welcome', 'new member role']),
    e('welcome', 'Welcome & roles', 'Sticky roles', ['keep roles', 'rejoin', 'come back']),
    e('welcome', 'Welcome & roles', 'Role menus', ['reaction roles', 'self assign', 'pick a role', 'colour roles', 'pronouns']),
    e('welcome', 'Welcome & roles', 'Activity counters and levels', ['level roles', 'leaderboard', 'xp', 'message count', 'active days', 'voice hours']),
    e('automations', 'Automations', 'Recipes', ['templates', 'starter automations']),
    e('automations', 'Automations', 'Automation activity', ['run log', 'did it run', 'failed']),
];

const norm = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

const rank = (entry: SettingsSearchEntry, words: string[]): number | null => {
    const label = norm(entry.label);
    const hay = `${label} ${entry.keywords.map(norm).join(' ')} ${norm(entry.page)}`;
    if (!words.every(w => hay.includes(w))) return null;
    let score = 0;
    if (label.startsWith(words[0])) score += 4;
    if (words.every(w => label.includes(w))) score += 3;
    if (entry.isPage) score += 1;
    return score;
};

/**
 * Entries matching every typed word (anywhere in label, synonyms or page), best first, limited to pages the viewer can
 * see. An empty query returns nothing (the rail shows its normal sections instead).
 */
export function searchSettings(query: string, visible: Readonly<Partial<Record<ServerSettingsTab, boolean>>>, limit = 8): SettingsSearchEntry[] {
    const words = norm(query).split(' ').filter(Boolean);
    if (words.length === 0) return [];
    const out: Array<{ entry: SettingsSearchEntry; score: number; order: number }> = [];
    SETTINGS_INDEX.forEach((entry, order) => {
        if (!visible[entry.tab]) return;
        const score = rank(entry, words);
        if (score !== null) out.push({ entry, score, order });
    });
    out.sort((a, b) => b.score - a.score || a.order - b.order);
    return out.slice(0, limit).map(x => x.entry);
}
