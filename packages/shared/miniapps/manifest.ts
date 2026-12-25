/**
 * App manifest (contract §2) and its validator. The API (release upload), both hosts (before running) and the SDK
 * build script all call `validateManifest`. Unknown fields are an error; nothing is coerced.
 */
import { appChatErrors, type AppChatDecl } from './appchat';
import { isNameAllowed } from '../name-rules';
import { appDomainsErrors } from './domains';
import {
    ACTION_ID_RE, APP_ID_RE, SEMVER_RE, SETTING_ID_RE, isFirstPartyAppId,
} from './ids';
import { MINIAPP_BRIDGE_VERSION, MINIAPP_MANIFEST_VERSION, MiniappLimits } from './limits';
import { VERIFY_APP_ID } from './verify';
import { ABILITIES, ABILITY_CAPABILITIES, type AbilityCapability, type HelperDecl, type MessageActionDecl, type RulesDecl } from './abilities';

export type Capability = 'members.names' | 'chat.post_card' | 'call.sound' | 'media.youtube' | 'ui.fullscreen' | 'files' | 'mentions' | 'topics' | 'inbox'
    | 'notify' | 'email' | 'automations' | 'verify' | 'web.page' | AbilityCapability;
export const CAPABILITIES: readonly Capability[] = [
    'members.names', 'chat.post_card', 'call.sound', 'media.youtube', 'ui.fullscreen', 'files', 'mentions', 'topics', 'inbox',
    'notify', 'email', 'automations', 'verify', 'web.page',
    ...ABILITY_CAPABILITIES,
];
export type Layout = 'center' | 'split' | 'right_panel' | 'call_stage';
export const LAYOUTS: readonly Layout[] = ['center', 'split', 'right_panel', 'call_stage'];
/**
 * Where the desktop host draws an open app (owner 2026-12-12):
 *   text   the chat pane's area only (Board Night)
 *   full   everything right of the channel list: the chat pane plus the right-hand panel
 *   panel  the right-hand panel only; the chat pane keeps showing channels
 * Optional: a manifest without it gets `manifestShape()`'s default from `layouts`.
 */
export type AppShape = 'text' | 'full' | 'panel';
export const APP_SHAPES: readonly AppShape[] = ['text', 'full', 'panel'];
export type AgeRating = '0+' | '13+' | '18+';
export type ActionDefault = 'everyone' | 'managers' | 'nobody';

export interface ActionDecl {
    id: string;
    label: string;
    description?: string;
    default: ActionDefault;
    risky?: boolean;
}
export interface FileShelfDecl {
    /** `any`: any kind of file, under the rules of chat attachments (§32). Alone or beside the two. */
    accept: Array<'audio' | 'image' | 'any'>;
    max_bytes: number;
    max_audio_seconds?: number;
    upload_action: string;
    delete_any_action: string;
    /** call.sound apps only: the action a member must hold for call.playSound. Absent = SPEAK in the call is enough. */
    play_action?: string;
    prefetch?: 'none' | 'on_open' | 'on_call_join';
}
/** §16.1: who may do what with topics. Every value is a declared action id. */
export interface TopicsDecl {
    moderate_action: string;
    create_action?: string;
    reply_action?: string;
    /** Who may lock a topic and still write in a locked one; `moderate_action` when absent. */
    lock_action?: string;
}
/** §16.1: who may read and manage the inbox. Every value is a declared action id. */
export interface InboxDecl {
    read_action: string;
    manage_action: string;
    submit_action?: string;
    /** Images a member may attach to one submission, 0 to 5. Absent = 0. */
    max_files?: number;
}
/** What an app setting can be; every host draws each of them. */
export const SETTING_TYPES = ['switch', 'number', 'text', 'choice'] as const;
export interface SettingDecl {
    id: string;
    label: string;
    description?: string;
    type: (typeof SETTING_TYPES)[number];
    default: boolean | number | string;
    min?: number;
    max?: number;
    max_length?: number;
    choices?: Array<{ id: string; label: string }>;
}
export interface MiniappManifest {
    manifest_version: 1;
    id: string;
    name: string;
    version: string;
    description: string;
    icon: string;
    banner?: string;
    age_rating: AgeRating;
    kind: 'on_device' | 'connected';
    bridge: number;
    min_host?: string;
    entry: string;
    platforms: Array<'desktop' | 'phone'>;
    sessions: {
        shared: boolean;
        private?: { min: number; max: number; spectators: boolean };
    };
    layouts: Layout[];
    shape?: AppShape;
    /** §2.1: the app's own chat. Left out or false = none. Read it with `appChatOf`. */
    chat?: AppChatDecl;
    capabilities: Capability[];
    actions: ActionDecl[];
    files?: FileShelfDecl;
    topics?: TopicsDecl;
    inbox?: InboxDecl;
    settings?: SettingDecl[];
    /** Contract §5.5: the app draws its own page in App Settings (a frame with `ctx.surface = "settings"`). */
    settings_page?: boolean;
    /** Contract §9.7: the action a member needs to change which websites the app may show. */
    web?: { manage_action: string };
    domains?: string[];
    bot_application_id?: string;
    /** §37 */
    helper?: HelperDecl;
    /** §40 */
    message_actions?: MessageActionDecl[];
    /** §36, with `account.link`. `providers` defaults to ['steam']; `steam_id` to false (the app only learns that the member said yes). */
    account?: { providers?: Array<'steam' | 'minecraft'>; steam_id?: boolean };
    /** §41 */
    rules?: RulesDecl;
}

/**
 * Contract §19: an app has rooms when it declares this action; who holds it may open one. An action and not a field of its own,
 * because every client before 2026-12-23 (and the phone apps) refuses a manifest with a field it does not know: this way one release
 * runs everywhere, and a host without rooms simply does not announce them.
 */
export const ROOMS_ACTION = 'rooms.create';
export const hasRooms = (m: Pick<MiniappManifest, 'actions'>): boolean => m.actions.some((a) => a.id === ROOMS_ACTION);

/** The shape the host draws an app in: the manifest's own, else `panel` for an app whose first layout is the side
 *  panel, else `text`. */
export function manifestShape(m: Pick<MiniappManifest, 'layouts' | 'shape'>): AppShape {
    if (m.shape && APP_SHAPES.includes(m.shape)) return m.shape;
    return m.layouts?.[0] === 'right_panel' ? 'panel' : 'text';
}

export type ManifestResult = { ok: true; manifest: MiniappManifest } | { ok: false; errors: string[] };

const PATH_RE = /^[A-Za-z0-9._/-]{1,128}$/;
const TOP_FIELDS = [
    'manifest_version', 'id', 'name', 'version', 'description', 'icon', 'banner', 'age_rating', 'kind', 'bridge',
    'min_host', 'entry', 'platforms', 'sessions', 'layouts', 'shape', 'chat', 'capabilities', 'actions', 'files', 'settings', 'settings_page', 'topics', 'inbox',
    'web', 'domains', 'bot_application_id',
    ...Object.values(ABILITIES).flatMap((a) => a.manifestFields ?? []),
];
/** Every top-level field a manifest may have: whoever decides something per field can check that none is missed. */
export const MANIFEST_FIELDS: readonly string[] = TOP_FIELDS;
const REQUIRED = [
    'manifest_version', 'id', 'name', 'version', 'description', 'icon', 'age_rating', 'kind', 'bridge', 'entry',
    'platforms', 'sessions', 'layouts', 'capabilities', 'actions',
];

/** A bundle path: safe characters, no `..`, no dot-files, no leading slash (contract §3.1). */
export function isBundlePath(p: unknown): p is string {
    if (typeof p !== 'string' || !PATH_RE.test(p)) return false;
    if (p.startsWith('/') || p.endsWith('/') || p.includes('//')) return false;
    return p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..' && !seg.startsWith('.'));
}

const isObj = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

function onlyKeys(o: Record<string, unknown>, allowed: string[], where: string, errs: string[]): void {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) errs.push(`${where}: unknown field "${k}"`);
}

/** True when a name tries to pass as us or as staff. First-party ids (`cl.`) are exempt. */
export function nameLooksOfficial(name: string): boolean {
    const folded = name.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');
    return /cipherline|cipherl1ne|c1pherline/.test(folded)
        || /(^|[^a-z])(staff|admin|official|moderator|support|system)([^a-z]|$)/i.test(name.normalize('NFKC'));
}

export function validateManifest(input: unknown): ManifestResult {
    const errs: string[] = [];
    if (!isObj(input)) return { ok: false, errors: ['manifest must be an object'] };
    const m = input;
    onlyKeys(m, TOP_FIELDS, 'manifest', errs);
    for (const k of REQUIRED) if (m[k] === undefined) errs.push(`manifest: missing field "${k}"`);
    if (errs.length) return { ok: false, errors: errs };

    if (m.manifest_version !== MINIAPP_MANIFEST_VERSION) errs.push(`manifest_version: unsupported (this validator knows ${MINIAPP_MANIFEST_VERSION})`);
    const id = m.id;
    if (typeof id !== 'string' || !APP_ID_RE.test(id)) errs.push('id: lowercase letters and digits in two or three parts with dots, like "acme.scrim" (the first part starts with a letter and has 2 to 16 characters; later parts may also use "-")');
    const firstParty = typeof id === 'string' && isFirstPartyAppId(id);

    if (typeof m.name !== 'string' || m.name.length < 2 || m.name.length > 32) errs.push('name: 2-32 characters');
    else if (m.name !== m.name.trim()) errs.push('name: no leading or trailing spaces');
    else if (!firstParty && nameLooksOfficial(m.name)) errs.push('name: may not look like Cipherline or staff');
    else if (!isNameAllowed(m.name)) errs.push('name: not allowed');

    if (typeof m.version !== 'string' || !SEMVER_RE.test(m.version)) errs.push('version: must be semver x.y.z');
    if (typeof m.description !== 'string' || m.description.length === 0 || m.description.length > 200) errs.push('description: 1-200 characters');
    if (!isBundlePath(m.icon)) errs.push('icon: must be a bundle path');
    if (m.banner !== undefined && !isBundlePath(m.banner)) errs.push('banner: must be a bundle path');
    if (!isBundlePath(m.entry) || !/\.html$/.test(m.entry as string)) errs.push('entry: must be a bundle path to an .html file');
    if (!['0+', '13+', '18+'].includes(m.age_rating as string)) errs.push('age_rating: 0+, 13+ or 18+');
    // Connected apps (apps-store plan 5.1): exact https hosts in `domains`; on-device apps list none.
    if (m.kind !== 'on_device' && m.kind !== 'connected') errs.push('kind: "on_device" or "connected"');
    if (m.kind === 'on_device' && m.domains !== undefined) errs.push('domains: only connected apps list domains');
    if (m.kind === 'connected') errs.push(...appDomainsErrors(m.domains));
    if (m.bot_application_id !== undefined) errs.push('bot_application_id: reserved for a later stage');
    if (m.bridge !== MINIAPP_BRIDGE_VERSION) errs.push(`bridge: unsupported major (v1 speaks ${MINIAPP_BRIDGE_VERSION})`);
    if (m.min_host !== undefined && (typeof m.min_host !== 'string' || !SEMVER_RE.test(m.min_host))) errs.push('min_host: must be semver x.y.z');

    // platforms and layouts
    const platforms = m.platforms;
    if (!Array.isArray(platforms) || platforms.length < 1 || platforms.length > 2
        || platforms.some((p) => p !== 'desktop' && p !== 'phone') || new Set(platforms).size !== platforms.length) {
        errs.push('platforms: 1-2 unique values from desktop, phone');
    }
    const layouts = m.layouts;
    if (!Array.isArray(layouts) || layouts.length < 1 || layouts.some((l) => !LAYOUTS.includes(l as Layout)) || new Set(layouts).size !== layouts.length) {
        errs.push('layouts: at least one unique value from center, split, right_panel, call_stage');
    }
    if (m.shape !== undefined && !APP_SHAPES.includes(m.shape as AppShape)) errs.push('shape: one of text, full, panel');
    errs.push(...appChatErrors(m.chat));

    // sessions
    const sess = m.sessions;
    if (!isObj(sess)) errs.push('sessions: expected object');
    else {
        onlyKeys(sess, ['shared', 'private'], 'sessions', errs);
        if (typeof sess.shared !== 'boolean') errs.push('sessions.shared: expected boolean');
        if (sess.private !== undefined) {
            const pr = sess.private;
            if (!isObj(pr)) errs.push('sessions.private: expected object');
            else {
                onlyKeys(pr, ['min', 'max', 'spectators'], 'sessions.private', errs);
                const okInt = (n: unknown) => typeof n === 'number' && Number.isInteger(n);
                if (!okInt(pr.min) || !okInt(pr.max) || (pr.min as number) < 1 || (pr.max as number) < (pr.min as number) || (pr.max as number) > 8) {
                    errs.push('sessions.private: 1 <= min <= max <= 8 (integers)');
                }
                if (typeof pr.spectators !== 'boolean') errs.push('sessions.private.spectators: expected boolean');
            }
        }
        if (sess.shared === false && sess.private === undefined) errs.push('sessions: an app needs a shared or a private session');
    }

    // capabilities
    const caps = m.capabilities;
    if (!Array.isArray(caps)) errs.push('capabilities: a list, for example ["members.names"] (or [] for none)');
    else {
        const unknown = caps.filter((c) => !CAPABILITIES.includes(c as Capability)).map((c) => (typeof c === 'string' ? `"${c.slice(0, 40)}"` : typeof c));
        if (unknown.length) errs.push(`capabilities: unknown ${unknown.join(', ')}. Known: ${CAPABILITIES.join(', ')}`);
        if (new Set(caps).size !== caps.length) errs.push('capabilities: the same capability is listed twice');
    }
    // Checking newcomers is Cipherline's own app only (contract 18.1): no other app may draw, or claim to be, the door of a server.
    if (Array.isArray(caps) && caps.includes('verify') && m.id !== VERIFY_APP_ID) errs.push('capabilities: "verify" belongs to the Cipherline Verification app');

    // actions
    const actionIds = new Set<string>();
    if (!Array.isArray(m.actions) || m.actions.length > 32) errs.push('actions: expected array of at most 32');
    else {
        m.actions.forEach((a, i) => {
            const w = `actions[${i}]`;
            if (!isObj(a)) { errs.push(`${w}: expected object`); return; }
            onlyKeys(a, ['id', 'label', 'description', 'default', 'risky'], w, errs);
            if (typeof a.id !== 'string' || !ACTION_ID_RE.test(a.id)) errs.push(`${w}.id: bad action id`);
            else if (actionIds.has(a.id)) errs.push(`${w}.id: duplicate "${a.id}"`);
            else actionIds.add(a.id);
            if (typeof a.label !== 'string' || a.label.length < 1 || a.label.length > 48) errs.push(`${w}.label: 1-48 characters`);
            if (a.description !== undefined && (typeof a.description !== 'string' || a.description.length > 200)) errs.push(`${w}.description: at most 200 characters`);
            if (!['everyone', 'managers', 'nobody'].includes(a.default as string)) errs.push(`${w}.default: everyone, managers or nobody`);
            if (a.risky !== undefined && typeof a.risky !== 'boolean') errs.push(`${w}.risky: expected boolean`);
        });
    }

    // files
    const hasFilesCap = Array.isArray(caps) && caps.includes('files');
    if (m.files !== undefined) {
        const f = m.files;
        if (!isObj(f)) errs.push('files: expected object');
        else {
            onlyKeys(f, ['accept', 'max_bytes', 'max_audio_seconds', 'upload_action', 'delete_any_action', 'play_action', 'prefetch'], 'files', errs);
            if (!Array.isArray(f.accept) || f.accept.length < 1 || f.accept.some((c) => c !== 'audio' && c !== 'image' && c !== 'any') || new Set(f.accept).size !== f.accept.length) {
                errs.push('files.accept: unique values from audio, image, any');
            }
            if (typeof f.max_bytes !== 'number' || !Number.isInteger(f.max_bytes) || f.max_bytes < 1 || f.max_bytes > MiniappLimits.FILE_MAX_BYTES_PRO) {
                errs.push(`files.max_bytes: integer 1-${MiniappLimits.FILE_MAX_BYTES_PRO}`);
            }
            if (f.max_audio_seconds !== undefined) {
                if (typeof f.max_audio_seconds !== 'number' || f.max_audio_seconds <= 0 || f.max_audio_seconds > 600) errs.push('files.max_audio_seconds: 0-600');
                else if (Array.isArray(f.accept) && !f.accept.includes('audio')) errs.push('files.max_audio_seconds: only with accept audio');
            }
            for (const k of ['upload_action', 'delete_any_action'] as const) {
                if (typeof f[k] !== 'string' || !actionIds.has(f[k] as string)) errs.push(`files.${k}: must name a declared action`);
            }
            if (f.play_action !== undefined) {
                if (typeof f.play_action !== 'string' || !actionIds.has(f.play_action)) errs.push('files.play_action: must name a declared action');
                else if (!(Array.isArray(caps) && caps.includes('call.sound'))) errs.push('files.play_action: only with the "call.sound" capability');
            }
            if (f.prefetch !== undefined && !['none', 'on_open', 'on_call_join'].includes(f.prefetch as string)) errs.push('files.prefetch: none, on_open or on_call_join');
        }
        if (!hasFilesCap) errs.push('files: requires the "files" capability');
    } else if (hasFilesCap) errs.push('capabilities: "files" requires a files declaration');
    if (Array.isArray(caps) && caps.includes('call.sound') && !hasFilesCap) errs.push('capabilities: "call.sound" plays shelf files and requires "files"');

    // topics and inbox (§16.1): a capability and its block go together, every action named is declared
    for (const spec of [
        { name: 'topics', required: ['moderate_action'], optional: ['create_action', 'reply_action', 'lock_action'], extra: [] as string[] },
        { name: 'inbox', required: ['read_action', 'manage_action'], optional: ['submit_action'], extra: ['max_files'] },
    ] as const) {
        const has = Array.isArray(caps) && caps.includes(spec.name);
        const block = m[spec.name];
        if (block === undefined) {
            if (has) errs.push(`capabilities: "${spec.name}" requires a ${spec.name} declaration`);
            continue;
        }
        if (!has) errs.push(`${spec.name}: requires the "${spec.name}" capability`);
        if (!isObj(block)) { errs.push(`${spec.name}: expected object`); continue; }
        onlyKeys(block, [...spec.required, ...spec.optional, ...spec.extra], spec.name, errs);
        for (const k of spec.required) {
            if (typeof block[k] !== 'string' || !actionIds.has(block[k] as string)) errs.push(`${spec.name}.${k}: must name a declared action`);
        }
        for (const k of spec.optional) {
            if (block[k] !== undefined && (typeof block[k] !== 'string' || !actionIds.has(block[k] as string))) errs.push(`${spec.name}.${k}: must name a declared action`);
        }
        const sess = m.sessions;
        if (!isObj(sess) || sess.shared !== true) errs.push(`${spec.name}: needs a shared session`);
    }
    if (isObj(m.inbox)) {
        const n = m.inbox.max_files;
        if (n !== undefined && (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MiniappLimits.INBOX_FILES)) errs.push(`inbox.max_files: integer 0-${MiniappLimits.INBOX_FILES}`);
        // A connected app could send what it is shown to its own websites.
        if (m.kind !== 'on_device') errs.push('inbox: only for apps of kind "on_device"');
    }
    // web slot (contract §9.7, W8): Cipherline's own apps only, because an app could hide data in the address it asks for
    const hasWebCap = Array.isArray(caps) && caps.includes('web.page');
    if (m.web !== undefined) {
        if (!isObj(m.web)) errs.push('web: expected object');
        else {
            onlyKeys(m.web, ['manage_action'], 'web', errs);
            if (typeof m.web.manage_action !== 'string' || !actionIds.has(m.web.manage_action)) errs.push('web.manage_action: must name a declared action');
        }
        if (!hasWebCap) errs.push('web: requires the "web.page" capability');
    } else if (hasWebCap) errs.push('capabilities: "web.page" requires a web declaration');
    if (hasWebCap && !isFirstPartyAppId(String(m.id))) errs.push('capabilities: "web.page" is for Cipherline apps only');

    // settings
    if (m.settings !== undefined) {
        if (!Array.isArray(m.settings) || m.settings.length > 16) errs.push('settings: expected array of at most 16');
        else {
            const seen = new Set<string>();
            m.settings.forEach((st, i) => validateSetting(st, i, seen, errs));
        }
    }

    // §32-§42: each ability checks its own fields
    for (const a of Object.values(ABILITIES)) a.checkManifest?.({ manifest: m, caps: Array.isArray(caps) ? caps : [], actionIds, errs });
    if (Array.isArray(caps) && caps.includes('net.transfer') && m.kind !== 'connected') errs.push('capabilities: "net.transfer" is for apps of kind "connected"');

    // §5.5: the app's own page in App Settings
    if (m.settings_page !== undefined && typeof m.settings_page !== 'boolean') errs.push('settings_page: expected boolean');

    return errs.length ? { ok: false, errors: errs } : { ok: true, manifest: input as unknown as MiniappManifest };
}

/** §5.5: whether App Settings shows a tab named after the app (host fields, the app's own page, or both). */
export const hasSettingsTab = (m: Pick<MiniappManifest, 'settings' | 'settings_page'>): boolean =>
    m.settings_page === true || (Array.isArray(m.settings) && m.settings.length > 0);

/**
 * §5.5 `settings.set`: why `value` cannot be saved for the declared setting `decl` (null = fine). The host checks this
 * before `PATCH /installs/:id`; the API checks Manage and the value's shape again.
 */
export function settingValueProblem(decl: SettingDecl, value: unknown): string | null {
    switch (decl.type) {
        case 'switch': return typeof value === 'boolean' ? null : `${decl.id}: expected true or false`;
        case 'number':
            if (typeof value !== 'number' || !Number.isFinite(value)) return `${decl.id}: expected a number`;
            if (decl.min !== undefined && value < decl.min) return `${decl.id}: below ${decl.min}`;
            if (decl.max !== undefined && value > decl.max) return `${decl.id}: above ${decl.max}`;
            return null;
        case 'text':
            if (typeof value !== 'string') return `${decl.id}: expected text`;
            return value.length > (decl.max_length ?? MiniappLimits.SETTING_TEXT_MAX) ? `${decl.id}: too long` : null;
        case 'choice':
            return typeof value === 'string' && (decl.choices ?? []).some((c) => c.id === value) ? null : `${decl.id}: not one of the choices`;
        default: return `${decl.id}: unknown setting type`;
    }
}

/** §5.5: check a `settings.set` request against the manifest; returns the first problem or null. */
export function settingsSetProblem(m: Pick<MiniappManifest, 'settings'>, values: Record<string, unknown>): string | null {
    const decls = new Map((m.settings ?? []).map((d) => [d.id, d]));
    for (const [k, v] of Object.entries(values)) {
        const d = decls.get(k);
        if (!d) return `${k}: this app declares no such setting`;
        const p = settingValueProblem(d, v);
        if (p) return p;
    }
    return null;
}

function validateSetting(st: unknown, i: number, seen: Set<string>, errs: string[]): void {
    const w = `settings[${i}]`;
    if (!isObj(st)) { errs.push(`${w}: expected object`); return; }
    onlyKeys(st, ['id', 'label', 'description', 'type', 'default', 'min', 'max', 'max_length', 'choices'], w, errs);
    if (typeof st.id !== 'string' || !SETTING_ID_RE.test(st.id)) errs.push(`${w}.id: bad setting id`);
    else if (seen.has(st.id)) errs.push(`${w}.id: duplicate "${st.id}"`);
    else seen.add(st.id);
    if (typeof st.label !== 'string' || st.label.length < 1 || st.label.length > 48) errs.push(`${w}.label: 1-48 characters`);
    if (st.description !== undefined && (typeof st.description !== 'string' || st.description.length > 200)) errs.push(`${w}.description: at most 200 characters`);
    switch (st.type) {
        case 'switch':
            if (typeof st.default !== 'boolean') errs.push(`${w}.default: expected boolean`);
            for (const k of ['min', 'max', 'max_length', 'choices']) if (st[k] !== undefined) errs.push(`${w}.${k}: not valid for a switch`);
            break;
        case 'number': {
            if (typeof st.default !== 'number' || !Number.isFinite(st.default)) { errs.push(`${w}.default: expected number`); break; }
            const lo = st.min, hi = st.max;
            if ((lo !== undefined && typeof lo !== 'number') || (hi !== undefined && typeof hi !== 'number')) errs.push(`${w}: min/max must be numbers`);
            else {
                if (typeof lo === 'number' && st.default < lo) errs.push(`${w}.default: below min`);
                if (typeof hi === 'number' && st.default > hi) errs.push(`${w}.default: above max`);
                if (typeof lo === 'number' && typeof hi === 'number' && lo > hi) errs.push(`${w}: min above max`);
            }
            for (const k of ['max_length', 'choices']) if (st[k] !== undefined) errs.push(`${w}.${k}: not valid for a number`);
            break;
        }
        case 'text': {
            const ml = st.max_length ?? MiniappLimits.SETTING_TEXT_MAX;
            if (typeof ml !== 'number' || !Number.isInteger(ml) || ml < 1 || ml > MiniappLimits.SETTING_TEXT_MAX) errs.push(`${w}.max_length: integer 1-${MiniappLimits.SETTING_TEXT_MAX}`);
            else if (typeof st.default !== 'string' || st.default.length > ml) errs.push(`${w}.default: string within max_length`);
            for (const k of ['min', 'max', 'choices']) if (st[k] !== undefined) errs.push(`${w}.${k}: not valid for text`);
            break;
        }
        case 'choice': {
            const ch = st.choices;
            if (!Array.isArray(ch) || ch.length < 2 || ch.length > 16
                || ch.some((c) => !isObj(c) || typeof c.id !== 'string' || typeof c.label !== 'string' || !SETTING_ID_RE.test(c.id) || Object.keys(c).length !== 2)
                || new Set(ch.map((c) => (c as { id: string }).id)).size !== ch.length) {
                errs.push(`${w}.choices: 2-16 unique {id,label}`);
            } else if (typeof st.default !== 'string' || !ch.some((c) => (c as { id: string }).id === st.default)) errs.push(`${w}.default: must be one of the choices`);
            for (const k of ['min', 'max', 'max_length']) if (st[k] !== undefined) errs.push(`${w}.${k}: not valid for a choice`);
            break;
        }
        default: errs.push(`${w}.type: switch, number, text or choice`);
    }
}

/** Action ids an app declares, as a set (helper for the SDK and hosts). */
export const manifestActionIds = (m: MiniappManifest): Set<string> => new Set(m.actions.map((a) => a.id));
export const hasCapability = (m: MiniappManifest, c: Capability): boolean => m.capabilities.includes(c);
