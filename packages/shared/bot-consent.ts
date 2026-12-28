/**
 * Bot consent catalogue (owner 2026-12-11): every permission a bot may ask for and every data scope, in plain words,
 * plus the fixed "can never see" list. ONE source for the website install page, the developer portal and (through
 * its i18n mirror, pinned by a test) the desktop install review. Lifted from apps/website/src/developers/*.ts.
 * Pure data, no runtime logic.
 */
import { Permissions } from './permissions';
import { PERMISSION_MANAGE_APPLICATIONS, PERMISSION_MANAGE_WEBHOOKS, PERMISSION_USE_APPLICATIONS, type AppScope } from './bots';
import { RESERVED_MANAGE_AUTOMATIONS_BIT, RESERVED_MANAGE_SAFETY_BIT, RESERVED_VIEW_MOD_INBOX_BIT } from './automations';

export type PermGroup = 'general' | 'moderation' | 'text' | 'voice' | 'apps'

export const GROUP_LABEL: Record<PermGroup, string> = {
  general: 'Server',
  moderation: 'Members and moderation',
  text: 'Text channels',
  voice: 'Calls',
  apps: 'Bots and webhooks',
}

export interface PermInfo {
  key: string
  bit: bigint
  label: string
  /** What it lets the bot do, one line. */
  hint: string
  group: PermGroup
  /** Shown in red at install (plan section 8). */
  dangerous: boolean
  /** Discord permission names this bit covers, for porting. */
  discord: string[]
}

const P = Permissions
export const BOT_PERMISSIONS: readonly PermInfo[] = [
  { key: 'ADMINISTRATOR', bit: P.ADMINISTRATOR, label: 'Administrator', hint: 'Every permission, in every channel. Almost no bot needs this.', group: 'general', dangerous: true, discord: ['ADMINISTRATOR'] },
  { key: 'MANAGE_SERVER', bit: P.MANAGE_SERVER, label: 'Manage server', hint: 'Change the server name, icon and banner.', group: 'general', dangerous: true, discord: ['MANAGE_GUILD'] },
  { key: 'MANAGE_ROLES', bit: P.MANAGE_ROLES, label: 'Manage roles', hint: 'Create and edit roles below its own, and give them to members.', group: 'general', dangerous: true, discord: ['MANAGE_ROLES'] },
  { key: 'MANAGE_CHANNELS', bit: P.MANAGE_CHANNELS, label: 'Manage channels', hint: 'Create, edit and delete channels and their permissions.', group: 'general', dangerous: true, discord: ['MANAGE_CHANNELS'] },
  { key: 'MANAGE_EMOJIS', bit: P.MANAGE_EMOJIS, label: 'Manage emoji', hint: 'Add, rename and delete custom emoji.', group: 'general', dangerous: false, discord: ['MANAGE_GUILD_EXPRESSIONS'] },
  { key: 'VIEW_AUDIT_LOG', bit: P.VIEW_AUDIT_LOG, label: 'View audit log', hint: 'Read who changed what in the server.', group: 'general', dangerous: false, discord: ['VIEW_AUDIT_LOG'] },
  { key: 'CREATE_INVITE', bit: P.CREATE_INVITE, label: 'Create invites', hint: 'Make invite links (never the keys inside them).', group: 'general', dangerous: false, discord: ['CREATE_INSTANT_INVITE'] },
  { key: 'MANAGE_AUTOMATIONS', bit: RESERVED_MANAGE_AUTOMATIONS_BIT, label: 'Manage automations', hint: 'Change welcome messages, schedules and other automations.', group: 'general', dangerous: true, discord: [] },

  { key: 'KICK_MEMBERS', bit: P.KICK_MEMBERS, label: 'Kick members', hint: 'Remove members from the server.', group: 'moderation', dangerous: true, discord: ['KICK_MEMBERS'] },
  { key: 'BAN_MEMBERS', bit: P.BAN_MEMBERS, label: 'Ban members', hint: 'Ban and unban members.', group: 'moderation', dangerous: true, discord: ['BAN_MEMBERS'] },
  { key: 'MUTE_MEMBERS', bit: P.MUTE_MEMBERS, label: 'Time out members', hint: 'Stop a member posting for a while.', group: 'moderation', dangerous: false, discord: ['MODERATE_MEMBERS'] },
  { key: 'MANAGE_NICKNAMES', bit: P.MANAGE_NICKNAMES, label: 'Manage nicknames', hint: 'Change other members’ nicknames.', group: 'moderation', dangerous: false, discord: ['MANAGE_NICKNAMES'] },
  { key: 'CHANGE_NICKNAME', bit: P.CHANGE_NICKNAME, label: 'Change its own nickname', hint: 'Set its own nickname in the server.', group: 'moderation', dangerous: false, discord: ['CHANGE_NICKNAME'] },
  { key: 'MANAGE_SAFETY', bit: RESERVED_MANAGE_SAFETY_BIT, label: 'Manage safety', hint: 'Start a lockdown, approve joins, change spam and raid settings.', group: 'moderation', dangerous: true, discord: [] },
  { key: 'VIEW_MOD_INBOX', bit: RESERVED_VIEW_MOD_INBOX_BIT, label: 'View the mod inbox', hint: 'See reports and mod cases (never who reported).', group: 'moderation', dangerous: false, discord: [] },

  { key: 'VIEW_CHANNEL', bit: P.VIEW_CHANNEL, label: 'View channels', hint: 'See that channels exist. It still never reads what is said in them.', group: 'text', dangerous: false, discord: ['VIEW_CHANNEL'] },
  { key: 'SEND_MESSAGES', bit: P.SEND_MESSAGES, label: 'Send messages', hint: 'Post in channels it can see.', group: 'text', dangerous: false, discord: ['SEND_MESSAGES'] },
  { key: 'EMBED_LINKS', bit: P.EMBED_LINKS, label: 'Embed links', hint: 'Post embeds and link previews.', group: 'text', dangerous: false, discord: ['EMBED_LINKS'] },
  { key: 'ATTACH_FILES', bit: P.ATTACH_FILES, label: 'Attach files', hint: 'Upload images and files (encrypted like everyone’s).', group: 'text', dangerous: false, discord: ['ATTACH_FILES'] },
  { key: 'ADD_REACTIONS', bit: P.ADD_REACTIONS, label: 'Add reactions', hint: 'React to messages.', group: 'text', dangerous: false, discord: ['ADD_REACTIONS'] },
  { key: 'MENTION_EVERYONE', bit: P.MENTION_EVERYONE, label: 'Mention @everyone', hint: 'Ping the whole server.', group: 'text', dangerous: false, discord: ['MENTION_EVERYONE'] },
  { key: 'MANAGE_MESSAGES', bit: P.MANAGE_MESSAGES, label: 'Manage messages', hint: 'Skips slow mode. A bot cannot pin or delete other people’s messages.', group: 'text', dangerous: false, discord: ['MANAGE_MESSAGES', 'PIN_MESSAGES'] },
  { key: 'STYLE_MESSAGES', bit: P.STYLE_MESSAGES, label: 'Style messages', hint: 'Post messages with a card style.', group: 'text', dangerous: false, discord: [] },

  { key: 'CONNECT', bit: P.CONNECT, label: 'Join calls', hint: 'Join a call. Voice bots need this with Speak. It never hears anyone.', group: 'voice', dangerous: false, discord: ['CONNECT'] },
  { key: 'SPEAK', bit: P.SPEAK, label: 'Speak in calls', hint: 'Play audio in a call it joined. It cannot listen.', group: 'voice', dangerous: false, discord: ['SPEAK'] },
  { key: 'MODERATE_CALL_MEDIA', bit: P.MODERATE_CALL_MEDIA, label: 'Mute and deafen in calls', hint: 'Server-mute, deafen, or turn off someone’s camera or screen share.', group: 'voice', dangerous: false, discord: ['MUTE_MEMBERS', 'DEAFEN_MEMBERS'] },
  { key: 'MANAGE_CALL_MEMBERS', bit: P.MANAGE_CALL_MEMBERS, label: 'Move and disconnect', hint: 'Move members between calls, or take them out.', group: 'voice', dangerous: false, discord: ['MOVE_MEMBERS'] },

  { key: 'USE_APPLICATIONS', bit: PERMISSION_USE_APPLICATIONS, label: 'Use bots', hint: 'Lets it run other bots’ commands. Rarely needed.', group: 'apps', dangerous: false, discord: ['USE_APPLICATION_COMMANDS'] },
  { key: 'MANAGE_WEBHOOKS', bit: PERMISSION_MANAGE_WEBHOOKS, label: 'Manage webhooks', hint: 'Create, edit and delete webhooks.', group: 'apps', dangerous: true, discord: ['MANAGE_WEBHOOKS'] },
  { key: 'MANAGE_APPLICATIONS', bit: PERMISSION_MANAGE_APPLICATIONS, label: 'Manage bots', hint: 'Add, remove and configure other bots.', group: 'apps', dangerous: true, discord: [] },
]


export interface ScopeInfo { scope: AppScope; label: string; hint: string; defaultOn: boolean }

export const SCOPE_INFO: readonly ScopeInfo[] = [
  { scope: 'server.structure', label: 'Server layout', hint: 'Channel names, roles and emoji it can view. Every bot gets this.', defaultOn: true },
  { scope: 'server.members', label: 'Members', hint: 'The member list, roles, nicknames and join dates, and members joining or leaving.', defaultOn: false },
  { scope: 'server.moderation', label: 'Moderation', hint: 'Bans, the audit log, mod cases, reports (never who reported) and safety alerts.', defaultOn: false },
  { scope: 'server.invites', label: 'Invites', hint: 'Invites being made, removed and used. Never the keys inside them.', defaultOn: false },
  { scope: 'voice.state', label: 'Who is in calls', hint: 'Who is in which call it can see. Never what is said or shown.', defaultOn: false },
  { scope: 'messages.shared', label: 'Messages you share with it', hint: 'Only a message a member picks and sends to it, for example to translate.', defaultOn: false },
  { scope: 'server.activity', label: 'Activity counts', hint: 'Message counts per member, only if the server turned counting on.', defaultOn: false },
  { scope: 'server.automations', label: 'Automations', hint: 'Automation runs and settings.', defaultOn: false },
]

export const scopeInfo = (s: AppScope): ScopeInfo =>
  SCOPE_INFO.find((x) => x.scope === s) ?? { scope: s, label: s, hint: '', defaultOn: false }

/** Always true for every bot, whatever it asks for. */
export const NEVER_SEES: readonly { label: string; hint: string }[] = [
  { label: 'Messages nobody sends it', hint: 'It gets a message only when someone writes to it directly, uses one of its commands or buttons, or shares one with it. Replies and @mentions in a channel never reach it.' },
  { label: 'Reactions on other messages', hint: 'Only reactions on its own messages reach it.' },
  { label: 'Calls', hint: 'It can’t hear, see or record any call.' },
  { label: 'DMs between members', hint: 'Your private chats stay between you.' },
  { label: 'Your encryption keys', hint: 'It never gets a key, so it can never read the server.' },
]
