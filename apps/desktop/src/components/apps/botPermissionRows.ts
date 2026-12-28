/**
 * Permission and data-scope rows shown wherever a bot's access is listed (Server settings, the install review, the
 * directory). The bits, order and risk come from the shared consent catalogue (packages/shared/bot-consent.ts, the
 * same one the website install page uses); the words below are its i18n mirror, pinned to it by
 * botPermissionRows.test.ts so the two can never drift.
 */
import { BotConsent } from '@cipherline/shared';
import { t } from '../../i18n';

export const PERMISSION_TEXT: Record<string, { label: () => string; hint: () => string }> = {
    ADMINISTRATOR: { label: () => t('Administrator'), hint: () => t('Every permission, in every channel. Almost no bot needs this.') },
    MANAGE_SERVER: { label: () => t('Manage server'), hint: () => t('Change the server name, icon and banner.') },
    MANAGE_ROLES: { label: () => t('Manage roles'), hint: () => t('Create and edit roles below its own, and give them to members.') },
    MANAGE_CHANNELS: { label: () => t('Manage channels'), hint: () => t('Create, edit and delete channels and their permissions.') },
    MANAGE_EMOJIS: { label: () => t('Manage emoji'), hint: () => t('Add, rename and delete custom emoji.') },
    VIEW_AUDIT_LOG: { label: () => t('View audit log'), hint: () => t('Read who changed what in the server.') },
    CREATE_INVITE: { label: () => t('Create invites'), hint: () => t('Make invite links (never the keys inside them).') },
    MANAGE_AUTOMATIONS: { label: () => t('Manage automations'), hint: () => t('Change welcome messages, schedules and other automations.') },
    KICK_MEMBERS: { label: () => t('Kick members'), hint: () => t('Remove members from the server.') },
    BAN_MEMBERS: { label: () => t('Ban members'), hint: () => t('Ban and unban members.') },
    MUTE_MEMBERS: { label: () => t('Time out members'), hint: () => t('Stop a member posting for a while.') },
    MANAGE_NICKNAMES: { label: () => t('Manage nicknames'), hint: () => t('Change other members’ nicknames.') },
    CHANGE_NICKNAME: { label: () => t('Change its own nickname'), hint: () => t('Set its own nickname in the server.') },
    MANAGE_SAFETY: { label: () => t('Manage safety'), hint: () => t('Start a lockdown, approve joins, change spam and raid settings.') },
    VIEW_MOD_INBOX: { label: () => t('View the mod inbox'), hint: () => t('See reports and mod cases (never who reported).') },
    VIEW_CHANNEL: { label: () => t('View channels'), hint: () => t('See that channels exist. It still never reads what is said in them.') },
    SEND_MESSAGES: { label: () => t('Send messages'), hint: () => t('Post in channels it can see.') },
    EMBED_LINKS: { label: () => t('Embed links'), hint: () => t('Post embeds and link previews.') },
    ATTACH_FILES: { label: () => t('Attach files'), hint: () => t('Upload images and files (encrypted like everyone’s).') },
    ADD_REACTIONS: { label: () => t('Add reactions'), hint: () => t('React to messages.') },
    MENTION_EVERYONE: { label: () => t('Mention @everyone'), hint: () => t('Ping the whole server.') },
    MANAGE_MESSAGES: { label: () => t('Manage messages'), hint: () => t('Skips slow mode. A bot cannot pin or delete other people’s messages.') },
    STYLE_MESSAGES: { label: () => t('Style messages'), hint: () => t('Post messages with a card style.') },
    CONNECT: { label: () => t('Join calls'), hint: () => t('Join a call. Voice bots need this with Speak. It never hears anyone.') },
    SPEAK: { label: () => t('Speak in calls'), hint: () => t('Play audio in a call it joined. It cannot listen.') },
    MODERATE_CALL_MEDIA: { label: () => t('Mute and deafen in calls'), hint: () => t('Server-mute, deafen, or turn off someone’s camera or screen share.') },
    MANAGE_CALL_MEMBERS: { label: () => t('Move and disconnect'), hint: () => t('Move members between calls, or take them out.') },
    USE_APPLICATIONS: { label: () => t('Use bots'), hint: () => t('Lets it run other bots’ commands. Rarely needed.') },
    MANAGE_WEBHOOKS: { label: () => t('Manage webhooks'), hint: () => t('Create, edit and delete webhooks.') },
    MANAGE_APPLICATIONS: { label: () => t('Manage bots'), hint: () => t('Add, remove and configure other bots.') },
};

export const SCOPE_TEXT: Record<string, { label: () => string; hint: () => string }> = {
    'server.structure': { label: () => t('Server layout'), hint: () => t('Channel names, roles and emoji it can view. Every bot gets this.') },
    'server.members': { label: () => t('Members'), hint: () => t('The member list, roles, nicknames and join dates, and members joining or leaving.') },
    'server.moderation': { label: () => t('Moderation'), hint: () => t('Bans, the audit log, mod cases, reports (never who reported) and safety alerts.') },
    'server.invites': { label: () => t('Invites'), hint: () => t('Invites being made, removed and used. Never the keys inside them.') },
    'voice.state': { label: () => t('Who is in calls'), hint: () => t('Who is in which call it can see. Never what is said or shown.') },
    'messages.shared': { label: () => t('Messages you share with it'), hint: () => t('Only a message a member picks and sends to it, for example to translate.') },
    'server.activity': { label: () => t('Activity counts'), hint: () => t('Message counts per member, only if the server turned counting on.') },
    'server.automations': { label: () => t('Automations'), hint: () => t('Automation runs and settings.') },
};

/** A data scope said as a permission, for the one "Permissions" list (owner 12-25). */
const SEE_TEXT: Record<string, () => string> = {
    'server.structure': () => t('See server layout'),
    'server.members': () => t('See members'),
    'server.moderation': () => t('See moderation'),
    'server.invites': () => t('See invites'),
    'voice.state': () => t('See who is in calls'),
    'messages.shared': () => t('See messages you share with it'),
    'server.activity': () => t('See activity counts'),
    'server.automations': () => t('See automations'),
};

export const NEVER_TEXT: { label: () => string; hint: () => string }[] = [
    { label: () => t('Messages nobody sends it'), hint: () => t('It gets a message only when someone writes to it directly, uses one of its commands or buttons, or shares one with it. Replies and @mentions in a channel never reach it.') },
    { label: () => t('Reactions on other messages'), hint: () => t('Only reactions on its own messages reach it.') },
    { label: () => t('Calls'), hint: () => t('It can’t hear, see or record any call.') },
    { label: () => t('DMs between members'), hint: () => t('Your private chats stay between you.') },
    { label: () => t('Your encryption keys'), hint: () => t('It never gets a key, so it can never read the server.') },
];



/** One consent row: what the bot may do, see, or never see. */
export interface ConsentRow { id: string; label: string; hint: string; danger?: boolean; bit?: bigint }

const ORDER = new Map(BotConsent.BOT_PERMISSIONS.map((p, i) => [p.key, i]));

/** Requested permission bits → rows, high risk first, then catalogue order. Unknown bits are dropped. */
export function permissionRows(requested: bigint): ConsentRow[] {
    return BotConsent.BOT_PERMISSIONS
        .filter((p) => (requested & p.bit) === p.bit && p.bit !== 0n)
        .sort((a, b) => Number(b.dangerous) - Number(a.dangerous) || ORDER.get(a.key)! - ORDER.get(b.key)!)
        .map((p) => ({ id: p.key.toLowerCase(), bit: p.bit, danger: p.dangerous, label: PERMISSION_TEXT[p.key]?.label() ?? p.label, hint: PERMISSION_TEXT[p.key]?.hint() ?? p.hint }));
}

export function scopeRows(scopes: readonly string[]): ConsentRow[] {
    return scopes.map((s) => ({ id: s.replace(/\./g, '-'), label: SEE_TEXT[s]?.() ?? s, hint: SCOPE_TEXT[s]?.hint() ?? '' }));
}

export function neverRows(): ConsentRow[] {
    return NEVER_TEXT.map((n, i) => ({ id: `never${i}`, label: n.label(), hint: n.hint() }));
}

/** The permission rows an app can be given, in the order Discord lists them. `danger` = shown in red (plan section 8). */
/** Server settings' switch rows (a subset, ordered like Discord). `danger` = shown in red. */
export const APP_PERMISSION_ROWS: { bit: bigint; label: () => string; danger?: boolean }[] = [
    { bit: 1n << 0n, label: () => t('Administrator'), danger: true },
    { bit: 1n << 1n, label: () => t('Manage server'), danger: true },
    { bit: 1n << 2n, label: () => t('Manage roles'), danger: true },
    { bit: 1n << 3n, label: () => t('Manage channels'), danger: true },
    { bit: 1n << 4n, label: () => t('Kick members'), danger: true },
    { bit: 1n << 5n, label: () => t('Ban members'), danger: true },
    { bit: 1n << 7n, label: () => t('Time out members') },
    { bit: 1n << 6n, label: () => t('Create invites') },
    { bit: 1n << 8n, label: () => t('View audit log') },
    { bit: 1n << 10n, label: () => t('Manage nicknames') },
    { bit: 1n << 13n, label: () => t('Manage emojis') },
    { bit: 1n << 14n, label: () => t('Style messages') },
    { bit: 1n << 16n, label: () => t('View channels') },
    { bit: 1n << 17n, label: () => t('Send messages') },
    { bit: 1n << 18n, label: () => t('Manage messages') },
    { bit: 1n << 19n, label: () => t('Embed links') },
    { bit: 1n << 20n, label: () => t('Attach files') },
    { bit: 1n << 22n, label: () => t('Mention everyone') },
    { bit: 1n << 23n, label: () => t('Add reactions') },
    { bit: 1n << 37n, label: () => t('Manage webhooks'), danger: true },
];

export const NEVER_SEE = (): string[] => NEVER_TEXT.map((n) => n.label());

/** `applications.commands` is an install scope, not a data scope, so it is worded here and not in the shared lists. */
export const scopeLabel = (s: string): string => s === 'applications.commands' ? t('Slash commands') : SEE_TEXT[s]?.() ?? s;
