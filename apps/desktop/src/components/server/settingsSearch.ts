import type { ServerSettingsTab } from '../../utils/serverSettingsAccess';
import { t } from '../../i18n';
import type { RulesPage } from './ServerRulesTab';
import type { SafetyTarget } from './safety/safetyLogic';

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
    /** The page it lives on, shown small under the label for non-page entries ("in Safety"). For an `opens` entry: what it opens, shown as is. */
    page: string;
    keywords: readonly string[];
    /** Insights & activity only: which view to open. */
    insightsView?: 'activity' | 'leaderboard';
    /** Members only: open the list with this filter chip already on. */
    membersFilter?: 'banned' | 'timed_out';
    /** Rules & filters only: open this sub-page. */
    rulesPage?: RulesPage;
    /** Safety only: open this sub-page, or scroll this section of the Safety home page into view. */
    safetyTarget?: SafetyTarget;
    /** Not a settings page: close settings and open the Moderation inbox (only offered when the viewer can open it) or the
     *  Server guide (from the server menu; everyone can open it, managers edit it there). */
    opens?: 'mod_inbox' | 'server_guide';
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
    e('rules', t('Rules & filters'), t('Rules & filters'), ['automod', 'auto mod', 'filters', 'blocked words', 'links', 'spam', 'word list'], { isPage: true }),
    e('moderation', 'Moderation', 'Moderation', ['mods', 'moderator', 'cases', 'reports', 'punishments'], { isPage: true }),
    e('audit', 'Audit log', 'Audit log', ['history', 'log', 'who did what', 'changes'], { isPage: true }),
    e('welcome', t('Welcome & roles'), t('Welcome & roles'), ['join', 'new members', 'starter role', 'sticky roles', 'role menu', 'welcome', 'onboarding'], { isPage: true }),
    e('insights', t('Insights & activity'), t('Insights & activity'), ['insights', 'activity', 'heatmap', 'busiest', 'quiet hours', 'stats', 'analytics'], { isPage: true, insightsView: 'activity' }),
    e('insights', t('Insights & activity'), t('Leaderboard & levels'), ['leaderboard', 'levels', 'level roles', 'xp', 'ranking', 'most active'], { insightsView: 'leaderboard' }),
    e('discovery', t('Discovery'), t('Discovery'), ['discover', 'public server', 'list my server', 'listing', 'directory', 'find my server', 'google', 'search engines', 'apply'], { isPage: true }),
    e('automations', 'Automations', 'Automations', ['recipes', 'schedule', 'bots', 'automatic', 'auto reply', 'autoresponder', 'scheduled message', 'timed message', 'triggers'], { isPage: true }),
    // Safety
    e('safety', 'Safety', 'Protection level', ['off', 'relaxed', 'balanced', 'strict', 'preset'], { safetyTarget: 'level' }),
    e('safety', 'Safety', t('Lock down the server'), ['lockdown', 'raid', 'emergency', 'freeze', 'end lockdown']),
    e('safety', 'Safety', 'Join checks', ['account age', 'minimum age', 'email', 'verified', 'verification', 'verify', 'captcha', 'new accounts', 'name patterns', 'puzzle', 'approval', 'approve', 'waiting to join', 'waiting room', 'gate', 'screening'], { safetyTarget: 'join' }),
    e('safety', 'Safety', 'Trap channel', ['honeypot', 'bots', 'do not post', 'catch spam'], { safetyTarget: 'spam' }),
    e('safety', 'Safety', t('Spam and raids'), ['flood', 'joins per minute', 'raid mode'], { safetyTarget: 'spam' }),
    e('safety', 'Safety', 'Rogue-moderator protection', ['anti nuke', 'mass delete', 'trusted admins', 'budget'], { safetyTarget: 'rogue' }),
    e('safety', 'Safety', t('Restore a deleted channel'), ['undo', 'recovery', 'snapshot', 'backup', 'restore'], { safetyTarget: 'recovery' }),
    e('safety', 'Safety', 'Friend-request safety', ['dm', 'direct messages', 'spam dms'], { safetyTarget: 'dm' }),
    e('safety', 'Safety', 'Appeals', ['appeal', 'ban appeal', 'unban request', 'second chance', 'logs and appeals'], { safetyTarget: 'logs' }),
    e('safety', 'Safety', 'Ban sync', ['share bans', 'sync bans', 'ban list', 'other servers', 'my servers'], { safetyTarget: 'bansync' }),
    e('safety', 'Safety', 'Who moderates', ['moderators', 'mods', 'moderator role', 'mod role', 'staff'], { safetyTarget: 'mods' }),
    e('welcome', t('Opens from the server menu'), 'Server guide', ['guide', 'server guide', 'welcome post', 'info page', 'about this server', 'pinned welcome'], { opens: 'server_guide' }),
    e('safety', t('Opens the Moderation screen'), 'Moderation inbox', ['mod inbox', 'inbox', 'live moderation', 'live mod', 'mod queue', 'queue', 'flagged messages', 'join requests', 'reports'], { opens: 'mod_inbox' }),
    // Rules & filters
    e('rules', t('Rules & filters'), 'Server rules', ['accept rules', 'rules text', 'agree', 'welcome gate', 'rules gate', 'code of conduct', 'guidelines'], { rulesPage: 'rules' }),
    e('rules', t('Rules & filters'), 'Filters', ['automod', 'auto mod', 'filter', 'block invites', 'invite links', 'mentions', 'caps', 'emoji spam', 'repeated messages', 'own words', 'hide message', 'tell mods'], { rulesPage: 'filters' }),
    e('rules', t('Rules & filters'), 'Explicit media', ['nsfw', 'explicit', 'nudity', 'adult', 'blur', 'sensitive media'], { rulesPage: 'filters' }),
    e('rules', t('Rules & filters'), t('Test a message'), ['try a filter', 'test filter', 'check a message'], { rulesPage: 'test' }),
    e('rules', t('Rules & filters'), t('Word and link lists'), ['blocked words', 'allowed links', 'bad words', 'swear', 'profanity', 'banned words', 'allowlist'], { rulesPage: 'lists' }),
    // Moderation
    e('moderation', 'Moderation', 'Cases', ['warnings', 'case number', 'history', 'pardon']),
    e('moderation', 'Moderation', 'Reports', ['reported messages', 'abuse', 'review']),
    e('moderation', 'Moderation', 'Protected roles', ['immune', 'cannot be banned', 'exempt']),
    e('moderation', 'Moderation', 'Punishments', ['warn ladder', 'require a reason', 'default timeout', 'ask before acting twice']),
    e('moderation', 'Moderation', 'Reasons', ['canned reasons', 'presets']),
    e('moderation', 'Moderation', 'Purge messages', ['delete many', 'clean up', 'bulk delete']),
    // Members
    e('members', 'Members', t('Time out a member'), ['mute', 'timeout', 'silence', 'cooldown']),
    e('members', 'Members', t('Warn a member'), ['warning', 'strike']),
    e('members', 'Members', 'Banned members', ['bans', 'unban', 'banned list'], { membersFilter: 'banned' }),
    e('members', 'Members', 'Timed-out members', ['muted', 'timeouts'], { membersFilter: 'timed_out' }),
    e('members', 'Members', t('Ban by ID'), ['pre-emptive', 'user id', 'paste ids', 'bulk ban']),
    e('members', 'Members', t('Waiting to join'), ['join requests', 'approval', 'approve', 'applicants', 'waiting room', 'pending']),
    // Audit
    e('audit', 'Audit log', t('Export the audit log'), ['csv', 'json', 'download']),
    e('audit', 'Audit log', 'Settings history', ['before after', 'restore', 'changed settings']),
    e('audit', 'Audit log', 'Log channels', ['mod log', 'mod-log', 'log channel', 'private log', 'moderation log']),
    e('audit', 'Audit log', t('Made through an AI assistant'), ['ai', 'assistant', 'mcp', 'filter']),
    e('audit', 'Audit log', 'Removed messages', ['log edits', 'deleted messages', 'moderator copy', 'keep a copy']),
    e('safety', 'Safety', 'Message flood', ['spam', 'too fast', 'rate', 'slow down'], { safetyTarget: 'spam' }),
    e('safety', 'Safety', 'Reaction spam', ['reactions', 'too fast', 'emoji spam'], { safetyTarget: 'spam' }),
    e('safety', 'Safety', t('Let AI assistants change settings'), ['ai', 'assistant', 'mcp', 'block ai'], { safetyTarget: 'rogue' }),
    // Community
    e('welcome', t('Welcome & roles'), 'Welcome message', ['welcome', 'greeting', 'greet', 'hello', 'join message', 'new member message', 'welcome card']),
    e('welcome', t('Welcome & roles'), 'Starting roles', ['default role', 'welcome', 'new member role', 'auto role', 'autorole', 'automatic role', 'join role']),
    e('welcome', t('Welcome & roles'), 'Onboarding questions', ['join questions', 'questions', 'onboarding', 'survey', 'ask new members', 'questionnaire', 'roles from answers']),
    e('welcome', t('Welcome & roles'), t('Where new members land'), ['landing channel', 'first channel', 'default channel', 'channel after joining']),
    e('welcome', t('Welcome & roles'), 'Sticky roles', ['keep roles', 'rejoin', 'come back']),
    e('welcome', t('Welcome & roles'), 'Role menus', ['reaction roles', 'self assign', 'pick a role', 'colour roles', 'pronouns']),
    e('insights', t('Insights & activity'), 'Count activity', ['activity counters', 'message count', 'active days', 'voice hours', 'time zone', 'channels that do not count'], { insightsView: 'leaderboard' }),
    e('insights', t('Insights & activity'), t('Show the leaderboard'), ['leaderboard', 'top members', 'ranking', 'most active'], { insightsView: 'leaderboard' }),
    e('insights', t('Insights & activity'), 'Level roles', ['levels', 'xp', 'milestones', 'role at a number', 'rank roles'], { insightsView: 'leaderboard' }),
    e('automations', 'Automations', 'Recipes', ['templates', 'starter automations', 'warn ladder', 'timeout after warnings', 'give a role']),
    e('automations', 'Automations', t('Scheduled and automatic messages'), ['scheduled message', 'schedule', 'auto reply', 'autoresponder', 'timed message', 'announcement', 'reminder']),
    e('automations', 'Automations', 'Automation activity', ['run log', 'did it run', 'failed']),
];

const norm = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Rough English stem, so "approve" finds "approval" and "questions" finds "question". Never shorter than 4 letters. */
const stem = (w: string): string => {
    const m = /^(.{4,}?)(ations?|ing|ed|es|al|s|e)$/.exec(w);
    return m ? m[1] : w;
};

/**
 * A typed word matches a word of the entry when that word STARTS with it, or both share a stem. Matching anywhere inside a
 * word (the old rule) let "age" find Storage and Messages; prefixes keep partly typed words working ("welc").
 */
const wordHit = (typed: string, words: readonly string[]): boolean => {
    const s = stem(typed);
    return words.some(h => h.startsWith(typed) || (s.length >= 4 && stem(h).startsWith(s)));
};

const rank = (entry: SettingsSearchEntry, words: string[]): number | null => {
    const label = norm(entry.label);
    const labelWords = label.split(' ');
    const hayWords = `${label} ${entry.keywords.map(norm).join(' ')} ${norm(entry.page)}`.split(' ');
    if (!words.every(w => wordHit(w, hayWords))) return null;
    let score = 0;
    if (label.startsWith(words[0])) score += 4;
    if (words.every(w => wordHit(w, labelWords))) score += 3;
    if (entry.isPage) score += 1;
    return score;
};

/**
 * Entries matching every typed word (anywhere in label, synonyms or page), best first, limited to pages the viewer can
 * see. An empty query returns nothing (the rail shows its normal sections instead).
 */
export function searchSettings(query: string, visible: Readonly<Partial<Record<ServerSettingsTab, boolean>>>, limit = 8, opts: { canOpenInbox?: boolean } = {}): SettingsSearchEntry[] {
    const words = norm(query).split(' ').filter(Boolean);
    if (words.length === 0) return [];
    const out: Array<{ entry: SettingsSearchEntry; score: number; order: number }> = [];
    SETTINGS_INDEX.forEach((entry, order) => {
        if (!visible[entry.tab]) return;
        if (entry.opens === 'mod_inbox' && !opts.canOpenInbox) return;
        const score = rank(entry, words);
        if (score !== null) out.push({ entry, score, order });
    });
    out.sort((a, b) => b.score - a.score || a.order - b.order);
    return out.slice(0, limit).map(x => x.entry);
}
