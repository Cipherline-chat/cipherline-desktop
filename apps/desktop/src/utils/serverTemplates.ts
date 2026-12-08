/**
 * Server message templates: the wording a moderator writes for members (the welcome text, level-up and role notices, call pings).
 *
 * THE SERVER NEVER COMPOSES MESSAGE TEXT (docs/plans/moderation-suite.md 6.1, 6.2). The server part of the config holds only a short
 * `template_id` (`automation-settings/welcome` -> `template_id`, `send_notice` -> `template_id`). The words live END-TO-END ENCRYPTED in the
 * hidden `policy` channel, exactly like the custom word lists (utils/rules/policyLists.ts): one policy message per template, encrypted under the
 * channel's sender key, signed by the editing device, which only a rules manager may post. The `template_id` IS that message's id.
 *
 * A template is IMMUTABLE: editing posts a NEW message and the settings point at its id (the old one is simply no longer referenced), so
 * a reader can cache by id forever and a half-saved edit can never be seen half-way. Readers verify the decrypted body (schema, this server,
 * the kind the setting expected) and render nothing they do not recognise; the text is plain (no markup is executed) and variables come
 * from a CLOSED list, so a template can never pull in anything but names.
 *
 * PURE + injected I/O (policy crypto, http), like policyLists.ts, so the tests drive the real encode/verify path with fakes for the network only.
 */
import type { PolicyCrypto, PolicyRow } from './rules/policyLists';
import { t } from '../i18n';

export const TEMPLATE_SCHEMA = 'cipherline.template/v1' as const;
export const TEMPLATE_KINDS = ['welcome', 'level_up', 'role_added', 'call_ping', 'custom'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];
export const TEMPLATE_MAX_CHARS = 1000;

export interface TemplateBody { schema: typeof TEMPLATE_SCHEMA; server_id: string; kind: TemplateKind; text: string }

/** The closed list of fill-ins. Anything else in braces is left as plain text (so a typo is visible, never silently dropped). */
export const TEMPLATE_VARIABLES = [
    { name: 'user', get label() { return t('Member name'); }, sample: 'Wren' },
    { name: 'server', get label() { return t('Server name'); }, sample: 'Game night' },
    { name: 'channel', get label() { return t('Channel'); }, sample: '#general' },
    { name: 'role', get label() { return t('Role'); }, sample: 'Regular' },
] as const;
export type TemplateVarName = (typeof TEMPLATE_VARIABLES)[number]['name'];
export type TemplateVars = Partial<Record<TemplateVarName, string>>;

/** Starter wordings per kind, shown in the editor and used when a setting has no template yet. */
export const DEFAULT_TEMPLATE_TEXT: Record<TemplateKind, string> = {
    get welcome() { return t('Welcome to \'{\'server\'}\', \'{\'user\'}\'! Say hi in \'{\'channel\'}\'.'); },
    get level_up() { return t('Nice one, \'{\'user\'}\'. You are now \'{\'role\'}\'.'); },
    get role_added() { return t('You now have the \'{\'role\'}\' role in \'{\'server\'}\'.'); },
    get call_ping() { return t('\'{\'user\'}\' started a call in \'{\'channel\'}\'.'); },
    custom: '',
};

export function templateProblem(text: unknown): string | null {
    if (typeof text !== 'string') return 'Write the message first.';
    if (!text.trim()) return 'Write the message first.';
    if (text.length > TEMPLATE_MAX_CHARS) return `Keep it under ${TEMPLATE_MAX_CHARS} characters.`;
    return null;
}

/** Fill `{user}` style variables. Unknown braces stay as typed; a missing value falls back to a neutral word, never "undefined". */
export function renderTemplate(text: string, vars: TemplateVars): string {
    const fallback: Record<TemplateVarName, string> = { user: 'a new member', server: 'this server', channel: 'a channel', role: 'a role' };
    return text.replace(/\{([a-z]+)\}/g, (whole, name: string) => (name in fallback ? (vars[name as TemplateVarName]?.trim() || fallback[name as TemplateVarName]) : whole));
}

/** Preview text for the editor (sample names). */
export const previewTemplate = (text: string, serverName?: string | null): string =>
    renderTemplate(text, { ...(Object.fromEntries(TEMPLATE_VARIABLES.map(v => [v.name, v.sample])) as TemplateVars), ...(serverName?.trim() ? { server: serverName.trim() } : {}) });

/** Which of several wordings a given member sees: stable per (member, template set), spread evenly. */
export function pickVariant(ids: readonly string[], seed: string): string | null {
    if (!ids.length) return null;
    let h = 2166136261;
    for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return ids[h % ids.length];
}

export interface TemplateIo {
    crypto: PolicyCrypto;
    ensurePolicyChannel(): Promise<{ channel_id: string }>;
    ensurePolicyKey(channelId: string): Promise<void>;
    postPolicyMessage(channelId: string, enc: { epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string }): Promise<{ id: string }>;
    fetchRow(channelId: string, messageId: string): Promise<PolicyRow | null>;
}

export type SaveTemplateResult = { ok: true; id: string } | { ok: false; code: 'invalid' | 'keys' | 'error'; message: string };

const SAVE_WORDS = {
    get invalid() { return t('Write the message first.'); },
    get keys() { return t('This server\'s keys are still syncing, so the message could not be locked yet. Try again in a moment.'); },
    get error() { return t('The message did not save. Nothing was changed.'); },
} as const;

/** Encrypt and post one template. The id to store in the setting is the posted message's id. */
export async function saveTemplate(io: TemplateIo, serverId: string, kind: TemplateKind, text: string): Promise<SaveTemplateResult> {
    const problem = templateProblem(text);
    if (problem) return { ok: false, code: 'invalid', message: problem };
    let channelId: string;
    let enc;
    try {
        channelId = (await io.ensurePolicyChannel()).channel_id;
        await io.ensurePolicyKey(channelId);
        const body: TemplateBody = { schema: TEMPLATE_SCHEMA, server_id: serverId, kind, text: text.trim() };
        enc = await io.crypto.encrypt(JSON.stringify(body), channelId);
    } catch { return { ok: false, code: 'keys', message: SAVE_WORDS.keys }; }
    try {
        const posted = await io.postPolicyMessage(channelId, enc);
        if (typeof posted?.id !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(posted.id)) return { ok: false, code: 'error', message: SAVE_WORDS.error };
        return { ok: true, id: posted.id };
    } catch { return { ok: false, code: 'error', message: SAVE_WORDS.error }; }
}

export type LoadTemplateResult = { kind: 'ok'; text: string } | { kind: 'unavailable' } | { kind: 'mismatch' };

/** Read and verify one template. `unavailable` = keys still syncing / offline (try later); `mismatch` = decrypted but not what the setting expected (never shown). */
export async function loadTemplate(io: TemplateIo, serverId: string, channelId: string, id: string, expectKind?: TemplateKind): Promise<LoadTemplateResult> {
    let row: PolicyRow | null;
    try { row = await io.fetchRow(channelId, id); } catch { return { kind: 'unavailable' }; }
    if (!row || row.deleted || !row.ciphertext_b64) return { kind: 'unavailable' };
    let plain: string;
    try { plain = await io.crypto.decrypt(row, channelId); } catch { return { kind: 'unavailable' }; }
    let parsed: Partial<TemplateBody>;
    try { parsed = JSON.parse(plain) as Partial<TemplateBody>; } catch { return { kind: 'mismatch' }; }
    if (!parsed || parsed.schema !== TEMPLATE_SCHEMA || parsed.server_id !== serverId) return { kind: 'mismatch' };
    if (typeof parsed.kind !== 'string' || !(TEMPLATE_KINDS as readonly string[]).includes(parsed.kind)) return { kind: 'mismatch' };
    if (expectKind && parsed.kind !== expectKind) return { kind: 'mismatch' };
    if (templateProblem(parsed.text)) return { kind: 'mismatch' };
    return { kind: 'ok', text: parsed.text as string };
}

/** Immutable by id, so a cache never goes stale. Only successes are kept (a later retry can still succeed). */
export class TemplateCache {
    private readonly ok = new Map<string, string>();
    private readonly flying = new Map<string, Promise<LoadTemplateResult>>();
    private readonly max: number;
    constructor(max = 200) { this.max = max; }
    get(serverId: string, id: string): string | undefined { return this.ok.get(`${serverId}:${id}`); }
    async load(io: TemplateIo, serverId: string, channelId: string, id: string, kind?: TemplateKind): Promise<LoadTemplateResult> {
        const key = `${serverId}:${id}`;
        const hit = this.ok.get(key);
        if (hit !== undefined) return { kind: 'ok', text: hit };
        const going = this.flying.get(key);
        if (going) return going;
        const p = loadTemplate(io, serverId, channelId, id, kind).then(r => {
            if (r.kind === 'ok') { if (this.ok.size >= this.max) this.ok.delete(this.ok.keys().next().value as string); this.ok.set(key, r.text); }
            return r;
        }).finally(() => { this.flying.delete(key); });
        this.flying.set(key, p);
        return p;
    }
}
