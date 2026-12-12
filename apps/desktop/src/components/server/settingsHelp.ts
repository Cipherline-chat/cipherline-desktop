import type { ServerSettingsTab } from '../../utils/serverSettingsAccess';
import { t } from '../../i18n';

/**
 * The book icon in every Server Settings page header opens a few plain sentences about that page
 * (docs/design/moderation-ux/SPEC.md 1.1, 2.4). They ship WITH the app, so a guide can never go stale the way a
 * third-party bot's wiki does. Long explanations belong here, not on the page. Safety draws its own header and help
 * (components/server/safety/safetyHelp.ts), so it has no entry here.
 */
export const SETTINGS_HELP: Partial<Record<ServerSettingsTab, { title: string; lines: string[] }>> = {
    overview: { get title() { return t('Overview'); }, lines: ['The name, description, icon and banner everyone sees. Names and icons are readable by the server, like an address on a door, so keep anything private out of them.'] },
    storage: { get title() { return t('Storage'); }, lines: ['How much saved space this server uses and what happens when it runs out. Saved items are encrypted; only members can open them.'] },
    members: { get title() { return t('Members'); }, lines: ['Everyone in the server. Use the chips to find people who joined this week, are timed out or are banned.', 'Moderate opens one window for Warn, Time out, Kick and Ban, with the member\'s history beside it.', 'Ban by ID bans people who never joined, from a pasted list of IDs.'] },
    roles: { get title() { return t('Roles'); }, lines: ['Roles bundle permissions and a colour. A role can only manage roles below it. Moderators need the role-order to match who should be able to act on whom.'] },
    invites: { get title() { return t('Invites'); }, lines: ['Every invite, active and past. Revoking an invite stops new joins through it; people already in stay.'] },
    emojis: { get title() { return t('Emojis'); }, lines: ['Custom emojis members can use in messages and reactions.'] },
    stickers: { get title() { return t('Stickers'); }, lines: ['Custom stickers members can send.'] },
    rules: { get title() { return t('Rules & filters'); }, lines: ['Rules are the numbered list members read, and optionally accept before chatting.', 'Filters run on each member\'s own device, because messages are end-to-end encrypted: Cipherline\'s servers never read them. Say so to your members.', 'Word lists are held by every member\'s app. Do not put anything private in them.'] },
    moderation: { get title() { return t('Moderation'); }, lines: ['Cases are the record of every warning, timeout, kick and ban. Reasons are shown to the member, so write them as if they will read them.', 'Reports are what members send in. The reporter stays anonymous to moderators.', 'Protected roles can never be actioned by other moderators; only the owner can.'] },
    audit: { get title() { return t('Audit log'); }, lines: ['What changed and who did it, kept for 90 days. It never holds message text or IP addresses.', 'Use the views, search and filters to find something. Some entries can be undone; undoing writes its own entry.', 'Log channels copies chosen entries into a private channel. Removed messages can keep a copy of what moderators delete, if you turn it on.'] },
    welcome: { get title() { return t('Welcome & roles'); }, lines: ['What happens when someone joins: starting roles, a welcome row, and keeping a member\'s roles if they leave and come back.', 'Role menus let members pick their own roles. Menus can never grant a role that can moderate or manage the server.'] },
    insights: { get title() { return t('Insights & activity'); }, lines: [
        'When people are active: this community hour by hour, in your own time zone, worked out from when messages were sent and when people joined. Never what anyone wrote, and never who. Hours with fewer than 10 show as quiet without a number.',
        'Leaderboard & levels: counting is off until you turn it on. Only totals are kept per member (messages, hours in voice, days active), and each member can opt out from their own Leaderboard page.',
        'The leaderboard is hidden until you show it. Members open it from the server name menu. Level roles hand out a role when someone reaches a number; roles with powerful permissions are never offered.',
        'You see the half your role allows: the activity chart needs View audit log, the leaderboard and levels need Manage server.',
    ]},
    discovery: { get title() { return t('Discovery'); }, lines: [
        'Discover is where people find public servers to join. Cipherline checks every server by hand before it is listed, and checks the list of requirements again before each listing is shown.',
        'A listed server is still end-to-end encrypted. Discover and the public page show only the name, icon, banner, member count and what you write in your listing; never messages or who is a member.',
        'Only the owner can apply or change the listing. Take it out of Discover any time; members stay.',
    ]},
    automations: { get title() { return t('Automations'); }, lines: ['Recipes are ready-made automations. New ones start in Test only, so you can see what they would do before they act.', 'Automations run on Cipherline\'s servers and only see metadata (who joined, when), never message text.'] },
};
