import type { ServerSettingsTab } from '../../utils/serverSettingsAccess';

/**
 * The book icon in every Server Settings page header opens a few plain sentences about that page
 * (docs/design/moderation-ux/SPEC.md 1.1, 2.4). They ship WITH the app, so a guide can never go stale the way a
 * third-party bot's wiki does. Long explanations belong here, not on the page. Safety draws its own header and help
 * (components/server/safety/safetyHelp.ts), so it has no entry here.
 */
export const SETTINGS_HELP: Partial<Record<ServerSettingsTab, { title: string; lines: string[] }>> = {
    overview: { title: 'Overview', lines: ['The name, description, icon and banner everyone sees. Names and icons are readable by the server, like an address on a door, so keep anything private out of them.'] },
    storage: { title: 'Storage', lines: ['How much saved space this server uses and what happens when it runs out. Saved items are encrypted; only members can open them.'] },
    members: { title: 'Members', lines: ['Everyone in the server. Use the chips to find people who joined this week, are timed out or are banned.', 'Moderate opens one window for Warn, Time out, Kick and Ban, with the member\'s history beside it.', 'Ban by ID bans people who never joined, from a pasted list of IDs.'] },
    roles: { title: 'Roles', lines: ['Roles bundle permissions and a colour. A role can only manage roles below it. Moderators need the role-order to match who should be able to act on whom.'] },
    invites: { title: 'Invites', lines: ['Every invite, active and past. Revoking an invite stops new joins through it; people already in stay.'] },
    emojis: { title: 'Emojis', lines: ['Custom emojis members can use in messages and reactions.'] },
    stickers: { title: 'Stickers', lines: ['Custom stickers members can send.'] },
    rules: { title: 'Rules & filters', lines: ['Rules are the numbered list members read, and optionally accept before chatting.', 'Filters run on each member\'s own device, because messages are end-to-end encrypted: Cipherline\'s servers never read them. Say so to your members.', 'Word lists are held by every member\'s app. Do not put anything private in them.'] },
    moderation: { title: 'Moderation', lines: ['Cases are the record of every warning, timeout, kick and ban. Reasons are shown to the member, so write them as if they will read them.', 'Reports are what members send in. The reporter stays anonymous to moderators.', 'Protected roles can never be actioned by other moderators; only the owner can.'] },
    audit: { title: 'Audit log', lines: ['What changed and who did it, kept for 90 days. It never holds message text or IP addresses.', 'Use the views, search and filters to find something. Some entries can be undone; undoing writes its own entry.', 'Log channels copies chosen entries into a private channel. Removed messages can keep a copy of what moderators delete, if you turn it on.'] },
    welcome: { title: 'Welcome & roles', lines: ['What happens when someone joins: starting roles, a welcome row, and keeping a member\'s roles if they leave and come back.', 'Role menus let members pick their own roles. Menus can never grant a role that can moderate or manage the server.'] },
    insights: { title: 'Insights', lines: ['When this community is active, hour by hour, in your own time zone. It is worked out from when messages were sent and when people joined: never what anyone wrote, and never who.', 'Hours with fewer than 10 show as quiet without a number, so nobody can be picked out of a quiet hour. Only channels you can see are counted, and the moderation log never is.']},
    automations: { title: 'Automations', lines: ['Recipes are ready-made automations. New ones start in Test only, so you can see what they would do before they act.', 'Automations run on Cipherline\'s servers and only see metadata (who joined, when), never message text.'] },
};
