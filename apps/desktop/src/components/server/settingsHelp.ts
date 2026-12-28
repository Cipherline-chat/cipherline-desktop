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
    boosts: { get title() { return t('Boosts'); }, lines: ['Members can boost this server to give it more apps and more storage. A boost stays on the server it was added to.'] },
    members: { get title() { return t('Members'); }, lines: ['Everyone in the server. Use the chips to find people who joined this week, are timed out or are banned.', 'Moderate opens one window for Warn, Time out, Kick and Ban, with the member\'s history beside it.', 'Ban by ID bans people who never joined, from a pasted list of IDs.'] },
    roles: { get title() { return t('Roles'); }, lines: ['Roles bundle permissions and a color. A role can only manage roles below it. Moderators need the role-order to match who should be able to act on whom.'] },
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
        'A listed server’s public page can show up in search results on Google, Bing, Yahoo and other search engines. Messages never do.',
        'Only the owner can apply or change the listing. Take it out of Discover any time; members stay.',
    ]},
    miniapps: { get title() { return t('Apps'); }, lines: ['Apps draw a screen in their own channel and run on members\' own computers, sealed off from messages, calls and keys.', 'App settings (also on right-click in the channel list) holds who can see and use each app, what each role may do in it, its own settings and its storage.', 'An app that asks for more in a new version stays on the old one until you approve.'] },
    apps: { get title() { return t('Bots'); }, lines: ['Bots added to this server each list what they are allowed to do; you can narrow that or remove a bot at any time.', 'Messages stay end-to-end encrypted: a bot only gets what is sent to it, such as a command and its options.', 'Only adults can add or manage bots.'] },
    webhooks: { get title() { return t('Webhooks'); }, lines: [
        'A webhook is a link another service (a build server, a feed reader) uses to post into one channel. Anyone with the link can post there, so treat it like a password.',
        'Sealed webhooks are signed on the sender\'s side with a key made on your device, so Cipherline cannot fake their posts. Plain webhooks work exactly like Discord\'s and show up only once Cipherline turns them on.',
        'The link is shown once, and this device remembers it. On another device use New URL: the old link stops at once.',
        'Webhook posts follow this server\'s rules, slowmode, lockdown and 18+ channels, like a member\'s. Only adults can make webhooks.',
    ]},
    automations: { get title() { return t('Automations'); }, lines: ['Recipes are ready-made automations. New ones start in Test only, so you can see what they would do before they act.', 'Automations run on Cipherline\'s servers and only see metadata (who joined, when), never message text.'] },
};
