/**
 * Bot platform wire contract (v0, 2026-12-11) — TYPES AND CONSTANTS ONLY.
 *
 * The prose contract is docs/plans/bot-platform-contract.md; the design is docs/plans/bot-platform.md. The two must change
 * together. Exported from the package index as a namespace (`import { Bots } from '@cipherline/shared'`) so Discord-shaped
 * names (Embed, Component, ...) never collide with Cipherline's own types.
 *
 * Discord compatibility: names, numbers and shapes follow Discord API v10 on purpose so bots port easily. Differences:
 * ids are UUID strings, permission bitfields are Cipherline's bits, and every content-bearing field travels SEALED
 * (the server never sees bot/user content). Nothing here is runtime logic: validators live with their owning tasks.
 */

import { AppPermissionBits } from './permissions';

// ── Versions, hosts ─────────────────────────────────────────────────────────

export const BOT_API_VERSION = 10 as const;
export const BOT_PROTOCOL_VERSION = 1 as const;
export const BOT_TOKEN_PREFIX = 'clbot_' as const;
export const INTERACTION_ACK_MS = 3_000;
export const INTERACTION_TOKEN_TTL_MS = 15 * 60_000;

// ── Permissions added by the platform (Cipherline bits, see permissions.ts `AppPermissionBits`) ─────

/** Run commands and press bot components. Default on for @everyone. Bit 35. */
export const PERMISSION_USE_APPLICATIONS = AppPermissionBits.USE_APPLICATIONS;
/** Add/remove/configure apps in a server. Bit 36. */
export const PERMISSION_MANAGE_APPLICATIONS = AppPermissionBits.MANAGE_APPLICATIONS;
/** Create/edit/delete webhooks. Bit 37. */
export const PERMISSION_MANAGE_WEBHOOKS = AppPermissionBits.MANAGE_WEBHOOKS;

// ── Data scopes (what a bot may SEE) ────────────────────────────────────────

export const APP_SCOPES = [
    'server.structure',
    'server.members',
    'server.moderation',
    'server.invites',
    'voice.state',
    'messages.shared',
    'server.activity',
    'server.automations',
] as const;
export type AppScope = (typeof APP_SCOPES)[number];

/** OAuth2 scopes in the install URL (Discord names). */
export type InstallOAuthScope = 'bot' | 'applications.commands';

// ── Gateway ─────────────────────────────────────────────────────────────────

export enum GatewayOpcode {
    Dispatch = 0,
    Heartbeat = 1,
    Identify = 2,
    Resume = 6,
    Reconnect = 7,
    RequestGuildMembers = 8,
    InvalidSession = 9,
    Hello = 10,
    HeartbeatAck = 11,
}

export enum GatewayCloseCode {
    UnknownError = 4000,
    UnknownOpcode = 4001,
    DecodeError = 4002,
    NotAuthenticated = 4003,
    AuthenticationFailed = 4004,
    AlreadyAuthenticated = 4005,
    InvalidSeq = 4007,
    RateLimited = 4008,
    SessionTimedOut = 4009,
    InvalidShard = 4010,
    InvalidApiVersion = 4012,
    InvalidIntents = 4013,
    DisallowedIntents = 4014,
    AppSuspended = 4100,
}

/** Discord bit values; Cipherline-only intents start at bit 40. */
export const GatewayIntentBits = {
    Guilds: 1n << 0n,
    GuildMembers: 1n << 1n,
    GuildModeration: 1n << 2n,
    GuildExpressions: 1n << 3n,
    GuildIntegrations: 1n << 4n,
    GuildWebhooks: 1n << 5n,
    GuildInvites: 1n << 6n,
    GuildVoiceStates: 1n << 7n,
    /** Rejected in v1 (close 4014). */
    GuildPresences: 1n << 8n,
    GuildMessages: 1n << 9n,
    GuildMessageReactions: 1n << 10n,
    GuildMessageTyping: 1n << 11n,
    DirectMessages: 1n << 12n,
    DirectMessageReactions: 1n << 13n,
    DirectMessageTyping: 1n << 14n,
    /** Accepted, no effect: content is always present for handed messages and absent otherwise. */
    MessageContent: 1n << 15n,
    AutoModerationConfiguration: 1n << 20n,
    AutoModerationExecution: 1n << 21n,
    ClAutomations: 1n << 40n,
    ClSafety: 1n << 41n,
    ClModCases: 1n << 42n,
    ClActivity: 1n << 43n,
} as const;

/**
 * Application flags (Discord's `flags` bitfield, plus Cipherline bits from 40). The privileged-intent flags gate
 * which intents IDENTIFY may request (contract 4.3, T3). The non-LIMITED bits are granted by staff on verification;
 * a developer may toggle only the `*Limited` ones from the portal (`APP_SELF_SERVICE_FLAGS`).
 */
export const ApplicationFlags = {
    GatewayGuildMembers: 1n << 14n,
    GatewayGuildMembersLimited: 1n << 15n,
    ClGatewayModeration: 1n << 40n,
    ClGatewayModerationLimited: 1n << 41n,
} as const;

/** Flags a developer may set or clear themselves (PATCH /v1/applications/:aid `flags`). */
export const APP_SELF_SERVICE_FLAGS: bigint = ApplicationFlags.GatewayGuildMembersLimited | ApplicationFlags.ClGatewayModerationLimited;

/** Privileged intents → the app flags that allow requesting them (either one). Contract 4.3. */
export const PRIVILEGED_INTENT_FLAGS: Partial<Record<keyof typeof GatewayIntentBits, bigint>> = {
    GuildMembers: ApplicationFlags.GatewayGuildMembers | ApplicationFlags.GatewayGuildMembersLimited,
    GuildModeration: ApplicationFlags.ClGatewayModeration | ApplicationFlags.ClGatewayModerationLimited,
    AutoModerationExecution: ApplicationFlags.ClGatewayModeration | ApplicationFlags.ClGatewayModerationLimited,
    ClSafety: ApplicationFlags.ClGatewayModeration | ApplicationFlags.ClGatewayModerationLimited,
    ClModCases: ApplicationFlags.ClGatewayModeration | ApplicationFlags.ClGatewayModerationLimited,
};

/**
 * Intent → scope a server must have granted for events of that intent to flow there. `Guilds` and
 * `GuildExpressions` (structure events) need `server.structure` (contract 4.3); without it GUILD_CREATE is the
 * stub `{id, name, member_count, cl_scopes_granted, roles: [], channels: [], emojis: [], cl_structure_hidden: true}`.
 */
export const INTENT_REQUIRED_SCOPE: Partial<Record<keyof typeof GatewayIntentBits, AppScope>> = {
    Guilds: 'server.structure',
    GuildExpressions: 'server.structure',
    GuildMembers: 'server.members',
    GuildModeration: 'server.moderation',
    GuildInvites: 'server.invites',
    GuildVoiceStates: 'voice.state',
    AutoModerationConfiguration: 'server.moderation',
    AutoModerationExecution: 'server.moderation',
    ClAutomations: 'server.automations',
    ClSafety: 'server.moderation',
    ClModCases: 'server.moderation',
    ClActivity: 'server.activity',
};

export interface GatewayPayload<T = unknown> {
    op: GatewayOpcode;
    d: T;
    s: number | null;
    t: GatewayDispatchEvent | null;
}

export interface GatewayIdentify {
    token: string;
    /** Decimal string or number of the intents bitfield. */
    intents: string | number;
    properties: { os: string; browser: string; device: string };
    shard?: [number, number];
}

export interface GatewayReady {
    v: typeof BOT_API_VERSION;
    user: BotUser;
    guilds: { id: string; unavailable: true }[];
    session_id: string;
    resume_gateway_url: string;
    application: { id: string; flags: number };
}

export type GatewayDispatchEvent =
    | 'READY' | 'RESUMED'
    | 'GUILD_CREATE' | 'GUILD_UPDATE' | 'GUILD_DELETE'
    | 'GUILD_ROLE_CREATE' | 'GUILD_ROLE_UPDATE' | 'GUILD_ROLE_DELETE'
    | 'CHANNEL_CREATE' | 'CHANNEL_UPDATE' | 'CHANNEL_DELETE' | 'CHANNEL_PINS_UPDATE'
    | 'GUILD_MEMBER_ADD' | 'GUILD_MEMBER_UPDATE' | 'GUILD_MEMBER_REMOVE' | 'GUILD_MEMBERS_CHUNK'
    | 'GUILD_BAN_ADD' | 'GUILD_BAN_REMOVE' | 'GUILD_AUDIT_LOG_ENTRY_CREATE'
    | 'GUILD_EMOJIS_UPDATE' | 'GUILD_STICKERS_UPDATE'
    | 'INVITE_CREATE' | 'INVITE_DELETE'
    | 'VOICE_STATE_UPDATE' | 'WEBHOOKS_UPDATE'
    | 'INTEGRATION_CREATE' | 'INTEGRATION_DELETE'
    | 'INTERACTION_CREATE'
    | 'MESSAGE_CREATE' | 'MESSAGE_UPDATE' | 'MESSAGE_DELETE' | 'MESSAGE_DELETE_BULK'
    | 'MESSAGE_REACTION_ADD' | 'MESSAGE_REACTION_REMOVE'
    | 'AUTO_MODERATION_RULE_CREATE' | 'AUTO_MODERATION_RULE_UPDATE' | 'AUTO_MODERATION_RULE_DELETE'
    | 'AUTO_MODERATION_ACTION_EXECUTION'
    | 'APPLICATION_COMMAND_PERMISSIONS_UPDATE' | 'USER_UPDATE'
    | 'CL_AUTOMATION_RUN' | 'CL_LOCKDOWN_UPDATE' | 'CL_RAID_ALERT' | 'CL_ANTINUKE_TRIP'
    | 'CL_MOD_CASE_CREATE' | 'CL_MOD_CASE_UPDATE' | 'CL_SERVER_REPORT_CREATE' | 'CL_ACTIVITY_TIER';

// ── Core objects ────────────────────────────────────────────────────────────

export interface BotUser {
    id: string;
    username: string;
    global_name: string | null;
    avatar: string | null;
    bot: boolean;
    system: false;
    discriminator: '0';
    public_flags: number;
    cl_verified_app?: boolean;
}

export interface BotRole {
    id: string;
    name: string;
    color: number;
    hoist: boolean;
    position: number;
    /** Cipherline permission bits, decimal string. */
    permissions: string;
    managed: boolean;
    mentionable: boolean;
    tags?: { bot_id?: string };
}

export enum BotChannelType {
    GuildText = 0,
    DM = 1,
    GuildVoice = 2,
    GuildCategory = 4,
    ClDivider = 100,
}

export interface BotOverwrite { id: string; type: 0 | 1; allow: string; deny: string }

export interface BotChannel {
    id: string;
    type: BotChannelType;
    guild_id?: string;
    name: string | null;
    position: number;
    parent_id: string | null;
    permission_overwrites: BotOverwrite[];
    /** Topics are E2EE content: always null to bots. */
    topic: null;
    rate_limit_per_user: number;
    nsfw: false;
    cl_key_scope: 'server' | 'channel';
}

export interface BotMember {
    user?: BotUser;
    nick: string | null;
    avatar: null;
    roles: string[];
    joined_at: string;
    communication_disabled_until: string | null;
    mute?: boolean;
    deaf?: boolean;
    /** Present in interactions: resolved channel permissions, decimal string. */
    permissions?: string;
}

// ── Messages, embeds, components (the OPENED body; on the wire it is sealed) ─────

export const MessageFlags = {
    SuppressEmbeds: 1 << 2,
    Ephemeral: 1 << 6,
    Loading: 1 << 7,
    SuppressNotifications: 1 << 12,
    IsComponentsV2: 1 << 15,
} as const;

export const EMBED_LIMITS = {
    perMessage: 10, totalChars: 6000, title: 256, description: 4096, fields: 25, fieldName: 256, fieldValue: 1024,
    footerText: 2048, authorName: 256,
} as const;

/** Every url here must be `attachment://<filename>` (no hot-linking); other urls render without that image. */
export interface Embed {
    title?: string;
    type?: 'rich';
    description?: string;
    url?: string;
    timestamp?: string;
    color?: number;
    footer?: { text: string; icon_url?: string };
    image?: { url: string };
    thumbnail?: { url: string };
    author?: { name: string; url?: string; icon_url?: string };
    fields?: { name: string; value: string; inline?: boolean }[];
}

export enum ComponentType {
    ActionRow = 1,
    Button = 2,
    StringSelect = 3,
    TextInput = 4,
    UserSelect = 5,
    RoleSelect = 6,
    MentionableSelect = 7,
    ChannelSelect = 8,
    Section = 9,
    TextDisplay = 10,
    Thumbnail = 11,
    MediaGallery = 12,
    File = 13,
    Separator = 14,
    Container = 17,
    Label = 18,
    FileUpload = 19,
    RadioGroup = 21,
    CheckboxGroup = 22,
    Checkbox = 23,
}

export enum ButtonStyle { Primary = 1, Secondary = 2, Success = 3, Danger = 4, Link = 5 }

/** Structural type; full per-type validation lives in the renderer task (T8) and the SDK. */
export interface Component {
    type: ComponentType;
    id?: number;
    custom_id?: string;
    [key: string]: unknown;
}

export interface AppAttachment {
    id: string;
    filename: string;
    size: number;
    content_type?: string;
    description?: string;
    width?: number;
    height?: number;
    /** Inside sealed bodies only. */
    cl_file_key_b64?: string;
    cl_blob_id?: string;
}

export interface AllowedMentions {
    parse?: ('users' | 'roles' | 'everyone')[];
    users?: string[];
    roles?: string[];
    replied_user?: boolean;
}

/** Plaintext inside SealedPost / SealedReply. */
export interface AppMessageBody {
    content?: string;
    embeds?: Embed[];
    components?: Component[];
    attachments?: AppAttachment[];
    flags?: number;
    allowed_mentions?: AllowedMentions;
    message_reference?: { message_id: string; channel_id?: string; fail_if_not_exists?: boolean };
    /** A CardStyle object (card-style.ts), never CSS text. Needs STYLE_MESSAGES; readers run normalizeCardStyle. */
    cl_card_style?: unknown;
    /**
     * T5: the per-post display name a webhook sender chose (Discord's execute `username`, GitHub/Slack forms). Inside the
     * sealed body only; readers show it in place of the webhook's name, always with the WEBHOOK tag.
     */
    cl_author_name?: string;
}

// ── Sealed envelopes (exact bytes: T1 spec + golden vectors) ────────────────

export interface SealedToBot {
    v: typeof BOT_PROTOCOL_VERSION;
    alg: 'x25519-hkdf-sha256-aes256gcm';
    to_device_id: string;
    epk_b64: string;
    nonce_b64: string;
    ct_b64: string;
    sender_user_id: string;
    sender_device_id: string;
    sig_b64: string;
}

/** The invoker's copy for its own other devices (contract section 5 `self_fanout`; T1 spec, ALG toSelf). */
export interface SealedSelf {
    v: typeof BOT_PROTOCOL_VERSION;
    alg: 'x25519-hkdf-sha256-aes256gcm-self';
    to_device_id: string;
    epk_b64: string;
    nonce_b64: string;
    ct_b64: string;
    sender_device_id: string;
    sig_b64: string;
}

/**
 * A bot device bundle (contract section 8 `GET|PUT .../bot/devices`). Public keys only (I2). `proof_b64` signs
 * UTF-8("cipherline-bot-device-register:v1:" + app_id + ":" + device_id + ":" + identity_pub_b64 + ":" +
 * prekey_pub_b64 + ":" + proof_ts) with the identity key; `prekey_sig_b64` signs the raw prekey. Upload only:
 * reads return the bundle without `proof_b64` / `proof_ts`.
 *
 * Revision 2 (T1 spec section 14, review H1): every device carries a certificate by the app ROOT key. Members pin
 * the root per app and seal only to devices whose certificate verifies under it.
 */
export interface BotDeviceBundle {
    device_id: string;
    identity_pub_b64: string;
    prekey_pub_b64: string;
    prekey_sig_b64: string;
    /** Ed25519 by the app root key over lp(label) || lp(app_id) || lp(device_id) || lp(identity) || lp(prekey) || lp(cert_created_at). */
    cert_b64: string;
    /** Integer unix seconds, part of the certificate. */
    cert_created_at: number;
    proof_b64?: string;
    /** Integer unix seconds; accepted within ±300 s of the server clock. */
    proof_ts?: number;
}

/** `GET /v1/applications/:aid/devices` (members): the root key to pin and the certified devices. */
export interface AppDevicesForMembers {
    application_id: string;
    /** Ed25519, standard base64. Null until the developer registers it (then there are no devices either). */
    root_pub_b64: string | null;
    /** First 32 hex digits of SHA-256(root), in groups of 4; what the portal, Apps page and install screen show. */
    root_fingerprint: string | null;
    /** Set when the root CHANGED after first being registered: clients show a loud warning, like a safety number. */
    root_key_changed_at: string | null;
    devices: BotDeviceBundle[];
}

/** Body of a bot post (`POST /channels/{id}/messages`), a sealed webhook execute, and callback data for 4/7. */
export interface SealedPostRequest {
    sealed_post: SealedPost;
    declared: Declared;
    /** Franking commitment for reports on `kind='app'` rows (T1 spec, franking-app vectors). Optional. */
    franking_commitment_b64?: string;
}

export interface SealedReply {
    v: typeof BOT_PROTOCOL_VERSION;
    alg: 'aes256gcm-replykey';
    interaction_id: string;
    nonce_b64: string;
    ct_b64: string;
    bot_device_id: string;
    sig_b64: string;
}

export interface SealedPost {
    v: typeof BOT_PROTOCOL_VERSION;
    alg: 'x25519-hkdf-sha256-aes256gcm-inbox';
    scope: 'server' | 'channel';
    epoch: number;
    epk_b64: string;
    nonce_b64: string;
    ct_b64: string;
    signer: { kind: 'app' | 'webhook'; id: string; device_id?: string };
    sig_b64: string;
}

export interface InboxKey {
    channel_id: string;
    scope: 'server' | 'channel';
    epoch: number;
    inbox_pub_b64: string;
    key_hash: string;
}

/** The only clear metadata a bot/webhook post carries; checked against permissions like member posts. */
export interface Declared {
    mentions_everyone?: boolean;
    mention_user_ids?: string[];
    mention_role_ids?: string[];
    styled?: boolean;
    suppress_notifications?: boolean;
    has_components?: boolean;
    reply_to_message_id?: string;
}

export const SEALED_LIMITS = { postBytes: 64 * 1024, toBotBytes: 16 * 1024, maxBotDevices: 8 } as const;

/** Plaintext inside SealedToBot. */
export interface InvocationPlain {
    v: typeof BOT_PROTOCOL_VERSION;
    type: InteractionType;
    data: unknown;
    reply_key_b64: string;
    channel_inbox: InboxKey;
    resolved?: unknown;
    /** Message commands only; `#k=` fragments stripped by the client. */
    shared_message?: { id: string; author_id: string; body: AppMessageBody };
}

// ── Interactions ────────────────────────────────────────────────────────────

export enum InteractionType {
    Ping = 1,
    ApplicationCommand = 2,
    MessageComponent = 3,
    ApplicationCommandAutocomplete = 4,
    ModalSubmit = 5,
}

export enum InteractionCallbackType {
    Pong = 1,
    ChannelMessageWithSource = 4,
    DeferredChannelMessageWithSource = 5,
    DeferredUpdateMessage = 6,
    UpdateMessage = 7,
    ApplicationCommandAutocompleteResult = 8,
    Modal = 9,
}

/** As delivered to the bot (gateway INTERACTION_CREATE or HTTP endpoint) BEFORE the SDK opens `sealed`. */
export interface InteractionWire {
    id: string;
    application_id: string;
    type: InteractionType;
    guild_id?: string;
    channel_id?: string;
    member?: BotMember;
    user?: BotUser;
    token: string;
    version: 1;
    app_permissions: string;
    locale?: string;
    guild_locale?: string;
    entitlements: [];
    authorizing_integration_owners: Record<string, string>;
    context: 0 | 1;
    sealed: SealedToBot[];
    data_hint?: { name?: string; custom_id_hash?: string; component_type?: ComponentType };
    /**
     * The message the component is on (component clicks) or the message handed to the bot. REQUIRED for type 3 and
     * for handed messages (revision 2, review M2): `message.id` is in the to-bot / to-self AAD, so the server cannot
     * move a click onto another message. Forwarded by T4.
     */
    message?: { id: string; channel_id: string; /** Discord message flags of the clicked message (64 = ephemeral). Always 0 in v1: components live on public app rows only. */ flags?: number };
}

export interface InteractionCallbackWire {
    type: InteractionCallbackType;
    data?: {
        flags?: number;
        sealed_reply?: SealedReply;
        sealed_post?: SealedPost;
        declared?: Declared;
        franking_commitment_b64?: string;
    };
}

// ── Application commands ────────────────────────────────────────────────────

export enum ApplicationCommandType { ChatInput = 1, User = 2, Message = 3 }

export enum ApplicationCommandOptionType {
    SubCommand = 1, SubCommandGroup = 2, String = 3, Integer = 4, Boolean = 5, User = 6, Channel = 7, Role = 8,
    Mentionable = 9, Number = 10, Attachment = 11,
}

export interface ApplicationCommandOption {
    type: ApplicationCommandOptionType;
    name: string;
    name_localizations?: Record<string, string>;
    description: string;
    description_localizations?: Record<string, string>;
    required?: boolean;
    choices?: { name: string; value: string | number; name_localizations?: Record<string, string> }[];
    options?: ApplicationCommandOption[];
    channel_types?: BotChannelType[];
    min_value?: number;
    max_value?: number;
    min_length?: number;
    max_length?: number;
    autocomplete?: boolean;
}

export interface ApplicationCommand {
    id: string;
    type: ApplicationCommandType;
    application_id: string;
    guild_id?: string;
    name: string;
    name_localizations?: Record<string, string>;
    description: string;
    description_localizations?: Record<string, string>;
    options?: ApplicationCommandOption[];
    /** Cipherline bits, decimal string, or null = everyone with USE_APPLICATIONS. */
    default_member_permissions: string | null;
    contexts?: (0 | 1)[];
    nsfw: false;
    version: string;
}

export const COMMAND_LIMITS = { globalChatInput: 100, user: 5, message: 5, perGuild: 100, options: 25, choices: 25 } as const;

// ── Per-command permissions (item 11, branch claude/bot-parity-command-perms; contract 9.5.c) ──────────────
//
// Discord's application command permissions, with UUID ids. One row per (server, app, command): `id` is the command id,
// or the APPLICATION id for the bot-wide defaults that apply to every command without its own overrides.
//
// Constants (Discord uses guild_id and guild_id - 1; a UUID cannot be decremented):
//   @everyone    type ROLE, id = the server id (Discord's convention). The server's real @everyone role id is accepted
//                on write and stored as the server id.
//   All channels type CHANNEL, id = COMMAND_PERMISSION_ALL_CHANNELS (the nil UUID).
//
// Precedence (Discord's, server-enforced by apps/api app-interactions/command-permissions.ts):
//   0. USE_APPLICATIONS in the channel is required first (nothing overrides it); ADMINISTRATOR (and the owner) may
//      use every command everywhere.
//   1. Channel: command-level entry for this channel > command-level All channels > bot-level entry for this channel
//      > bot-level All channels > allowed.
//   2. Member, command level then bot level, first level that says anything wins: the member's USER entry > any of
//      their ROLE entries (one allow beats denies) > the @everyone entry. Neither level says anything →
//      the command's `default_member_permissions`.

export enum ApplicationCommandPermissionType { Role = 1, User = 2, Channel = 3 }

/** Discord: the "all channels" constant is guild_id - 1. Here: the nil UUID. */
export const COMMAND_PERMISSION_ALL_CHANNELS = '00000000-0000-0000-0000-000000000000';
/** Overwrites per command (and per bot-wide row). */
export const COMMAND_PERMISSIONS_MAX = 100;

export interface ApplicationCommandPermission {
    /** Role, user or channel id, or a constant (@everyone = server id, All channels = COMMAND_PERMISSION_ALL_CHANNELS). */
    id: string;
    type: ApplicationCommandPermissionType;
    /** true allows, false denies. */
    permission: boolean;
}

/** Discord's GuildApplicationCommandPermissions. `id` = the command id, or the application id for bot-wide defaults. */
export interface GuildApplicationCommandPermissions {
    id: string;
    application_id: string;
    guild_id: string;
    permissions: ApplicationCommandPermission[];
}

/** `PUT /v1/servers/:sid/apps/:aid/commands/:cmd/permissions` body (Discord's shape). `[]` = back to the defaults. */
export interface PutCommandPermissionsBody {
    permissions: ApplicationCommandPermission[];
}

/** `GET /v1/servers/:sid/apps/:aid/commands/permissions` (member, MANAGE_APPLICATIONS): the editor's one read. */
export interface ServerAppCommandPermissionsView {
    application_id: string;
    guild_id: string;
    /** The commands members of this server can be offered (global + this server's, a server command shadowing a global one). */
    commands: ApplicationCommand[];
    /** Only rows that exist (Discord). The bot-wide row, when present, has `id === application_id`. */
    permissions: GuildApplicationCommandPermissions[];
}

// ── Webhooks ────────────────────────────────────────────────────────────────

export interface Webhook {
    id: string;
    type: 1 | 3;
    guild_id: string;
    channel_id: string;
    user?: BotUser;
    name: string;
    avatar: string | null;
    application_id?: string | null;
    token?: string;
    url?: string;
    cl_kind: 'plain' | 'sealed';
    /** T5: the webhook's Ed25519 public key (base64); members verify its posts with it. */
    cl_signing_pub_b64?: string;
    /** T5: true for Plain webhooks; the client labels their posts "Delivered through Cipherline". */
    cl_delivered_through_cipherline?: boolean;
}

/** Discord execute body accepted by the PLAIN ingest. */
export interface WebhookExecuteBody {
    content?: string;
    username?: string;
    avatar_url?: string;
    tts?: false;
    embeds?: Embed[];
    allowed_mentions?: AllowedMentions;
    components?: Component[];
    flags?: number;
    attachments?: { id: number | string; filename?: string; description?: string }[];
}

/** Outgoing event webhook envelope (Discord's). */
export interface EventWebhookBody {
    version: 1;
    application_id: string;
    type: 0 | 1;
    /**
     * Revision 2 (T1 spec section 19 item 8, T5): a unique id per delivery, inside the signed body, so the bot's
     * replay ledger can refuse a repeat within the signature window.
     */
    event?: { id: string; type: string; timestamp: string; data: unknown };
}

/**
 * What the server delivers with every `kind='app'` channel row (revision 2, T1 spec sections 9-10; rows are T4).
 * Members need both to open and check the post: `declared` is bound into the post AAD by hash, and the commitment
 * is compared with the one recomputed from the opened body (`franking: ok | mismatch | absent`).
 */
export interface AppRowSealedFields {
    sealed_post: SealedPost;
    /** Exactly the Declared block the sender submitted (stored as received). */
    declared: Declared;
    /** The stored franking commitment, or null when the sender sent none. Never dropped silently. */
    franking_commitment_b64: string | null;
    /** For an edit: the id of the row this version replaces (bound by `_bp.edit_of`). */
    edit_of?: string | null;
}

// ── Errors ──────────────────────────────────────────────────────────────────

export interface BotApiError {
    code: number;
    message: string;
    errors?: unknown;
    cl_code?: string;
}

export const BotErrorCode = {
    General: 0,
    UnknownChannel: 10003,
    UnknownGuild: 10004,
    UnknownMember: 10007,
    UnknownMessage: 10008,
    UnknownUser: 10013,
    UnknownEmoji: 10014,
    UnknownWebhook: 10015,
    UnknownInteraction: 10062,
    AppSuspended: 20028,
    InteractionAlreadyAcknowledged: 40060,
    StaleEpoch: 40070,
    MissingAccess: 50001,
    CannotMessageUser: 50007,
    MissingPermissions: 50013,
    InvalidFormBody: 50035,
    InvalidJson: 50109,
    ScopeNotGranted: 90001,
    UnsupportedE2ee: 130000,
} as const;

// ── Per-command permissions errors (item 11, branch claude/bot-parity-command-perms) ──
/** Discord 10063 / 10066 (Unknown application command / Unknown application command permissions). */
export const COMMAND_PERMISSION_ERRORS = { UnknownApplicationCommand: 10063, UnknownApplicationCommandPermissions: 10066 } as const;
/** `cl_code` of the 403 (code 50013) a member gets when the server's command permissions refuse a command. */
export const COMMAND_NOT_PERMITTED = 'COMMAND_NOT_PERMITTED' as const;

// ── Bot status line + bio (contract 9.5.f, branch claude/bot-parity-status) ──
/**
 * A bot's status line: developer-set text shown under its name (member list, profile card, bot DM header). NOT live
 * presence: bots have no online/offline in v1. `type` uses Discord's ActivityType numbers so discord.js code
 * (`setActivity('chess', { type: ActivityType.Playing })`) means the same thing here. Streaming (1) is not offered.
 */
export const BotStatusType = { Playing: 0, Listening: 2, Watching: 3, Custom: 4, Competing: 5 } as const;
export type BotStatusType = (typeof BotStatusType)[keyof typeof BotStatusType];
/** Every accepted type, in the order a picker lists them (Custom first). */
export const BOT_STATUS_TYPES: readonly BotStatusType[] = [4, 0, 3, 2, 5];
/** Longest status text, in UTF-16 units after cleaning (same unit as an input's maxLength). */
export const BOT_STATUS_TEXT_MAX = 128;
/** Longest bio (= the application description). */
export const BOT_BIO_MAX = 400;

export interface BotStatus { text: string; type: BotStatusType }

export function isBotStatusType(v: unknown): v is BotStatusType {
    return typeof v === 'number' && (BOT_STATUS_TYPES as readonly number[]).includes(v);
}

// Control characters (C0 except \n, DEL, C1), the Arabic letter mark, zero-width and bidi marks/embeddings/overrides/
// isolates, word joiner and invisible operators, BOM, interlinear annotation and object replacement characters: none
// belongs in a public label, and several can reorder or hide text (spoofing).
// eslint-disable-next-line no-control-regex
const PROFILE_STRIP_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F؜​-‏‪-‮⁠-⁩﻿￹-￼]/g;

/**
 * Cleans developer-set profile text. `line` (the status): every newline/tab becomes a space, runs of spaces collapse,
 * trimmed. `block` (the bio): newlines kept (CRLF folded), at most one blank line in a row, other controls removed,
 * trimmed. Never adds markup: clients render the result as plain text.
 */
export function cleanBotProfileText(s: string, mode: 'line' | 'block'): string {
    const t = String(s).replace(/\r\n?/g, '\n');
    if (mode === 'line') return t.replace(/[\n\t]/g, ' ').replace(PROFILE_STRIP_RE, '').replace(/ {2,}/g, ' ').trim();
    return t.replace(/\t/g, ' ').replace(PROFILE_STRIP_RE, '').replace(/ +\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Tolerant reader for clients: a well-formed `{text, type}` with non-empty text, else null. Unknown types read as Custom. */
export function parseBotStatus(raw: unknown): BotStatus | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.text !== 'string') return null;
    const text = cleanBotProfileText(r.text, 'line').slice(0, BOT_STATUS_TEXT_MAX);
    if (!text) return null;
    return { text, type: isBotStatusType(r.type) ? r.type : BotStatusType.Custom };
}

/** The English prefix for a type ("Playing" X), or null for Custom. Clients translate it (desktop `t()`). */
export function botStatusPrefix(type: BotStatusType): 'Playing' | 'Listening to' | 'Watching' | 'Competing in' | null {
    switch (type) {
        case 0: return 'Playing';
        case 2: return 'Listening to';
        case 3: return 'Watching';
        case 5: return 'Competing in';
        default: return null;
    }
}

// ── Bot directory (docs/plans/bot-directory.md) ─────────────────────────────

/** Fixed category list. Order = display order. */
export const BOT_DIRECTORY_CATEGORIES = [
    'moderation', 'utility', 'fun', 'games', 'music', 'social',
    'productivity', 'community', 'developer', 'education', 'art', 'news',
] as const;
export type BotDirectoryCategory = (typeof BOT_DIRECTORY_CATEGORIES)[number];

export const BOT_DIRECTORY_REPORT_REASONS = ['scam', 'spam', 'unmarked_adult', 'harmful', 'impersonation', 'broken', 'other'] as const;
export type BotDirectoryReportReason = (typeof BOT_DIRECTORY_REPORT_REASONS)[number];

export const BOT_DIRECTORY_SORTS = ['popular', 'new', 'name'] as const;
export type BotDirectorySort = (typeof BOT_DIRECTORY_SORTS)[number];

export const BOT_DIRECTORY_LIMITS = {
    summaryMin: 10,
    summaryMax: 120,
    descriptionMax: 4000,
    categoriesMin: 1,
    categoriesMax: 3,
    tagsMax: 5,
    tagMin: 2,
    tagMax: 24,
    languagesMin: 1,
    languagesMax: 5,
    developerNameMin: 2,
    developerNameMax: 48,
    urlMax: 512,
    queryMax: 80,
    pageSize: 24,
    maxPages: 10,
    reportNoteMax: 500,
    resubmitCooldownDays: 7,
} as const;

/** What the developer edits (the draft) and what members see (live). */
export interface BotDirectoryListingFields {
    summary: string;
    description: string;
    categories: BotDirectoryCategory[];
    tags: string[];
    languages: string[];
    developer_name: string;
    website_url: string | null;
    support_url: string | null;
    adult: boolean;
}

/** State of the DRAFT revision. Whether the bot is listed is separate (`listed`). */
export type BotDirectoryDraftStatus = 'draft' | 'pending' | 'changes_requested' | 'rejected';

/** `GET /v1/applications/:aid/directory` (developer portal). */
export interface BotDirectoryListingState {
    application_id: string;
    exists: boolean;
    status: BotDirectoryDraftStatus | null;
    draft: BotDirectoryListingFields | null;
    live: BotDirectoryListingFields | null;
    listed: boolean;
    listed_at: string | null;
    removed_at: string | null;
    removed_reason: string | null;
    review_note: string | null;
    submitted_at: string | null;
    reviewed_at: string | null;
    resubmit_after: string | null;
    adult_forced: boolean;
    /** You renamed the bot after approval: hidden until the new name is reviewed. */
    name_changed: boolean;
    /** Pictures uploaded after approval: the directory shows none until the next review. */
    pictures_pending: ('icon' | 'banner')[];
    /** Submit prerequisites; submit is refused until every one is true. */
    checklist: { bot_public: boolean; root_key: boolean; devices: boolean; privacy_policy: boolean; not_suspended: boolean; public_icon: boolean };
}

/**
 * A bot picture (icon or banner) as the directory returns it. The blob is
 * encrypted at rest; the key travels with the listing, the same trade as role
 * icons (everyone who may see the bot must render it). Fetch the blob with
 * `GET /v1/applications/:aid/images/{icon|banner}` (any signed-in member).
 * The directory only returns a picture a reviewer approved: a new upload is
 * hidden (`null`) until the listing is reviewed again.
 */
export interface BotDirectoryImage {
    attachment_id: string;
    key_b64: string;
    nonce_b64: string;
    sha256: string;
}

/** One card in `GET /v1/bot-directory`. */
export interface BotDirectoryCard {
    application_id: string;
    name: string;
    icon: BotDirectoryImage | null;
    summary: string;
    categories: BotDirectoryCategory[];
    verified: boolean;
    adult: boolean;
    server_count_band: string;
    /** Store reviews (store-reviews.ts): average and count of visible reviews. Absent with no reviews or on an
     *  API without the review tables. */
    rating?: { average: number; count: number };
}

export interface BotDirectoryPage {
    items: BotDirectoryCard[];
    next_cursor: string | null;
}

export interface BotDirectoryCommand {
    name: string;
    description: string;
}

/** `GET /v1/bot-directory/:aid`. */
export interface BotDirectoryDetail extends BotDirectoryCard {
    description: string;
    languages: string[];
    developer_name: string;
    website_url: string | null;
    support_url: string | null;
    privacy_policy_url: string | null;
    terms_of_service_url: string | null;
    bot_user_id: string;
    listed_at: string;
    /** Wide picture at the top of the bot's page (approved copy only, like `icon`). */
    banner: BotDirectoryImage | null;
    commands: BotDirectoryCommand[];
    /** From the bot's install link: what it asks for. */
    install: { permissions: string; scopes: string[]; cl_scopes: string[] };
}
