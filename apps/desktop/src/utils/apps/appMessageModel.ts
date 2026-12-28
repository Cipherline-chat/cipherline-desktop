/**
 * Bot platform T8: the opened body of a bot or webhook post (contract 2.1-2.4, `Bots.AppMessageBody`) turned into a
 * render model the UI can draw without ever trusting the wire.
 *
 * Rules (plan section 9, invariants I6 and I10):
 *  - Everything is re-validated here, after the main process opened and verified the envelope. Limits are Discord's
 *    (EMBED_LIMITS, ≤ 40 components, ≤ 5 buttons per row, ≤ 25 options); anything over is cut, never guessed.
 *  - No hot-linking: every image or icon must be `attachment://<filename>` naming an encrypted attachment of the same
 *    message that carries its blob id and key. Anything else renders without that picture.
 *  - Unknown component types are skipped, never guessed. Premium buttons (style 6) are dropped.
 *  - Link buttons keep only https URLs; the UI opens them through the validated external-link path.
 *  - `cl_card_style` is passed on only when the sender declared `styled` (receivers reconcile, spec section 9); the
 *    renderer still runs `normalizeCardStyle` on it.
 *  - Components V2 (flag 1<<15): content and embeds are ignored, as Discord does.
 *
 * Pure and unit-tested (appMessageModel.test.ts).
 */
import { Bots, isExplicitLabel, type EmbedImage, type ExplicitLabel } from '@cipherline/shared';

const { MessageFlags, EMBED_LIMITS } = Bots;

export const MAX_COMPONENTS = 40;
export const MAX_ROW_BUTTONS = 5;
export const MAX_SELECT_OPTIONS = 25;
export const MAX_CONTENT = 2000;

/** An encrypted attachment a picture can be drawn from (an `EmbedImage` the existing thumb loader understands). */
/**
 * `explicit` is the SENDER's adult-content label (packages/shared explicit-label.ts), set by the bot SDK with the same model
 * and bars as a member's app (`cl_explicit` in the sealed body). The viewer acts on it exactly as for a member's picture.
 */
export type AttachmentImage = EmbedImage & { filename: string; description?: string; explicit: ExplicitLabel | null };
export interface AttachmentFile { filename: string; size: number; contentType: string | null; blobId: string | null }

export interface RenderEmbed {
    color: string | null;
    author: { name: string; url: string | null; icon: AttachmentImage | null } | null;
    title: string | null;
    url: string | null;
    description: string | null;
    fields: { name: string; value: string; inline: boolean }[];
    image: AttachmentImage | null;
    thumbnail: AttachmentImage | null;
    footer: { text: string; icon: AttachmentImage | null } | null;
    timestamp: number | null;
}

export interface RenderButton { kind: 'button'; style: 1 | 2 | 3 | 4 | 5; label: string; emoji: string | null; customId: string | null; url: string | null; disabled: boolean }
export interface RenderSelectOption { label: string; value: string; description: string | null; emoji: string | null; isDefault: boolean }
export interface RenderSelect {
    kind: 'select';
    selectType: 3 | 5 | 6 | 7 | 8;
    customId: string;
    placeholder: string | null;
    min: number;
    max: number;
    options: RenderSelectOption[];
    disabled: boolean;
    /** Channel selects (8): the Discord channel types offered, or null for every type (contract 9.5.d). */
    channelTypes: number[] | null;
    /** User / role / mentionable / channel selects: ids picked when the menu first shows (Discord `default_values`). */
    defaults: SelectDefault[];
}
export interface SelectDefault { id: string; type: 'user' | 'role' | 'channel' }
export type RenderComponent =
    | { kind: 'row'; children: (RenderButton | RenderSelect)[] }
    | RenderButton
    | RenderSelect
    | { kind: 'text'; content: string }
    | { kind: 'section'; texts: string[]; accessory: RenderButton | { kind: 'thumbnail'; image: AttachmentImage | null; description: string | null } | null }
    | { kind: 'thumbnail'; image: AttachmentImage | null; description: string | null }
    | { kind: 'gallery'; items: { image: AttachmentImage | null; description: string | null; spoiler: boolean }[] }
    | { kind: 'file'; file: AttachmentFile | null; spoiler: boolean }
    | { kind: 'separator'; divider: boolean; spacing: 1 | 2 }
    | { kind: 'container'; accent: string | null; spoiler: boolean; children: RenderComponent[] };

export interface RenderBody {
    content: string;
    embeds: RenderEmbed[];
    components: RenderComponent[];
    v2: boolean;
    ephemeral: boolean;
    suppressEmbeds: boolean;
    /** Validated later by the renderer (normalizeCardStyle); null unless declared. */
    cardStyle: unknown;
    /** Webhook per-post display name (T5), already trimmed; always shown with the WEBHOOK tag. */
    authorName: string | null;
    /** Pictures of the message that no embed or component drew (shown as pictures, under the explicit-image rules). */
    images: AttachmentImage[];
    /** Other files of the message that no embed or component drew (shown as file rows). */
    files: AttachmentFile[];
    /** Count of things dropped because they broke a rule (for a quiet "some of this message could not be shown"). */
    dropped: number;
    /** Every interactive custom_id in the message, for the click path to check it is real. */
    customIds: Set<string>;
}

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max: number): string | null => {
    if (typeof v !== 'string') return null;
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    const s = v.replace(/\u0000/g, '');
    return s.length ? s.slice(0, max) : null;
};
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);

export function colorOf(v: unknown): string | null {
    const n = int(v);
    if (n === null || n < 0 || n > 0xffffff) return null;
    return `#${n.toString(16).padStart(6, '0')}`;
}

export function httpsUrl(v: unknown): string | null {
    const s = str(v, 2048);
    if (!s) return null;
    try {
        const u = new URL(s);
        if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
        return u.toString();
    } catch {
        return null;
    }
}

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const UUIDISH = /^[0-9a-f-]{36}$/i;

/** The attachments of the message, by filename. Only ones with a blob id and key can ever be drawn. */
export function attachmentIndex(raw: unknown): Map<string, Record<string, unknown>> {
    const out = new Map<string, Record<string, unknown>>();
    if (!Array.isArray(raw)) return out;
    for (const a of raw.slice(0, 10)) {
        const r = rec(a);
        const name = str(r?.filename, 255);
        if (r && name && !out.has(name)) out.set(name, r);
    }
    return out;
}

function fileOf(a: Record<string, unknown>): AttachmentFile {
    return {
        filename: str(a.filename, 255) ?? 'file',
        size: Math.max(0, int(a.size) ?? 0),
        contentType: str(a.content_type, 100),
        blobId: typeof a.cl_blob_id === 'string' && UUIDISH.test(a.cl_blob_id) ? a.cl_blob_id : null,
    };
}

function imageOf(a: Record<string, unknown> | undefined): AttachmentImage | null {
    if (!a) return null;
    const mime = typeof a.content_type === 'string' ? a.content_type.toLowerCase() : '';
    const width = int(a.width);
    const height = int(a.height);
    const id = typeof a.cl_blob_id === 'string' && UUIDISH.test(a.cl_blob_id) ? a.cl_blob_id : null;
    const key = typeof a.cl_file_key_b64 === 'string' && B64.test(a.cl_file_key_b64) ? a.cl_file_key_b64 : null;
    const nonce = typeof a.cl_file_nonce_b64 === 'string' && B64.test(a.cl_file_nonce_b64) ? a.cl_file_nonce_b64 : null;
    if (!IMAGE_MIMES.has(mime) || !width || !height || width > 8192 || height > 8192 || !id || !key || !nonce) return null;
    return {
        mime: mime as EmbedImage['mime'], width, height, attachment_id: id, file_key_b64: key, file_nonce_b64: nonce,
        byte_size: Math.max(0, int(a.size) ?? 0) || undefined,
        filename: str(a.filename, 255) ?? 'image',
        description: str(a.description, 1024) ?? undefined,
        explicit: isExplicitLabel(a.cl_explicit) ? a.cl_explicit : null,
    };
}

/** `attachment://name` → the drawable picture, or null (and the name is remembered as used). */
function pictureRef(url: unknown, atts: Map<string, Record<string, unknown>>, used: Set<string>): AttachmentImage | null {
    if (typeof url !== 'string' || !url.startsWith('attachment://')) return null;
    const name = url.slice('attachment://'.length);
    const a = atts.get(name);
    if (a) used.add(name);
    return imageOf(a);
}

function embedOf(raw: unknown, atts: Map<string, Record<string, unknown>>, used: Set<string>, budget: { left: number }): RenderEmbed | null {
    const e = rec(raw);
    if (!e) return null;
    const take = (v: unknown, max: number): string | null => {
        const s = str(v, max);
        if (!s || budget.left <= 0) return null;
        const cut = s.slice(0, budget.left);
        budget.left -= cut.length;
        return cut;
    };
    const author = rec(e.author);
    const footer = rec(e.footer);
    const ts = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN;
    const fields: RenderEmbed['fields'] = [];
    if (Array.isArray(e.fields)) {
        for (const f of e.fields.slice(0, EMBED_LIMITS.fields)) {
            const fr = rec(f);
            const name = take(fr?.name, EMBED_LIMITS.fieldName);
            const value = take(fr?.value, EMBED_LIMITS.fieldValue);
            if (name && value) fields.push({ name, value, inline: fr?.inline === true });
        }
    }
    const authorName = author ? take(author.name, EMBED_LIMITS.authorName) : null;
    const footerText = footer ? take(footer.text, EMBED_LIMITS.footerText) : null;
    const out: RenderEmbed = {
        color: colorOf(e.color),
        author: authorName ? { name: authorName, url: httpsUrl(author!.url), icon: pictureRef(author!.icon_url, atts, used) } : null,
        title: take(e.title, EMBED_LIMITS.title),
        url: httpsUrl(e.url),
        description: take(e.description, EMBED_LIMITS.description),
        fields,
        image: pictureRef(rec(e.image)?.url, atts, used),
        thumbnail: pictureRef(rec(e.thumbnail)?.url, atts, used),
        footer: footerText ? { text: footerText, icon: pictureRef(footer!.icon_url, atts, used) } : null,
        timestamp: Number.isFinite(ts) ? ts : null,
    };
    const empty = !out.title && !out.description && !out.fields.length && !out.image && !out.thumbnail && !out.author && !out.footer;
    return empty ? null : out;
}

function emojiOf(v: unknown): string | null {
    const r = rec(v);
    // Unicode emoji only: a custom emoji would need a fetch the bot chose.
    const name = str(r?.name, 32);
    return name && !r?.id ? name : null;
}

interface Ctx { atts: Map<string, Record<string, unknown>>; used: Set<string>; count: number; dropped: number; customIds: Set<string> }

function customIdOf(v: unknown, ctx: Ctx): string | null {
    const s = typeof v === 'string' && v.length >= 1 && v.length <= 100 ? v : null;
    if (s) ctx.customIds.add(s);
    return s;
}

function buttonOf(c: Record<string, unknown>, ctx: Ctx): RenderButton | null {
    const style = int(c.style);
    if (style === null || style < 1 || style > 5) { ctx.dropped++; return null; }
    const label = str(c.label, 80);
    const emoji = emojiOf(c.emoji);
    if (!label && !emoji) { ctx.dropped++; return null; }
    if (style === 5) {
        const url = httpsUrl(c.url);
        if (!url) { ctx.dropped++; return null; }
        return { kind: 'button', style: 5, label: label ?? '', emoji, customId: null, url, disabled: c.disabled === true };
    }
    const customId = customIdOf(c.custom_id, ctx);
    if (!customId) { ctx.dropped++; return null; }
    return { kind: 'button', style: style as 1 | 2 | 3 | 4, label: label ?? '', emoji, customId, url: null, disabled: c.disabled === true };
}

function selectOf(c: Record<string, unknown>, type: 3 | 5 | 6 | 7 | 8, ctx: Ctx): RenderSelect | null {
    const customId = customIdOf(c.custom_id, ctx);
    if (!customId) { ctx.dropped++; return null; }
    const options: RenderSelectOption[] = [];
    if (type === 3) {
        if (!Array.isArray(c.options)) { ctx.dropped++; return null; }
        const seen = new Set<string>();
        for (const o of c.options.slice(0, MAX_SELECT_OPTIONS)) {
            const r = rec(o);
            const label = str(r?.label, 100);
            const value = str(r?.value, 100);
            if (!label || !value || seen.has(value)) continue;
            seen.add(value);
            options.push({ label, value, description: str(r?.description, 100), emoji: emojiOf(r?.emoji), isDefault: r?.default === true });
        }
        if (!options.length) { ctx.dropped++; return null; }
    }
    const cap = type === 3 ? options.length : 25;
    const min = Math.min(Math.max(int(c.min_values) ?? 1, 0), cap);
    const max = Math.min(Math.max(int(c.max_values) ?? 1, Math.max(min, 1)), cap);
    // ── Auto-populated selects (contract 9.5.d): channel_types and default_values, re-validated like everything else ──
    let channelTypes: number[] | null = null;
    if (type === 8 && Array.isArray(c.channel_types)) {
        const ts = [...new Set(c.channel_types.slice(0, 16).map(int).filter((n): n is number => n !== null && n >= 0 && n <= 1000))];
        channelTypes = ts.length ? ts : null;
    }
    const allowed: SelectDefault['type'][] = type === 5 ? ['user'] : type === 6 ? ['role'] : type === 7 ? ['user', 'role'] : type === 8 ? ['channel'] : [];
    const defaults: SelectDefault[] = [];
    if (allowed.length && Array.isArray(c.default_values)) {
        for (const d of c.default_values.slice(0, 25)) {
            const r = rec(d);
            const id = typeof r?.id === 'string' && UUIDISH.test(r.id) ? r.id.toLowerCase() : null;
            const t = r?.type as SelectDefault['type'];
            if (id && allowed.includes(t) && !defaults.some((x) => x.id === id) && defaults.length < max) defaults.push({ id, type: t });
        }
    }
    return { kind: 'select', selectType: type, customId, placeholder: str(c.placeholder, 150), min, max, options, disabled: c.disabled === true, channelTypes, defaults };
}

/** One select component on its own (a select inside a bot's form Label), validated with the message rules. */
export function parseSelectComponent(raw: unknown): RenderSelect | null {
    const c = rec(raw);
    const t = int(c?.type);
    if (!c || t === null || !SELECT_TYPES.has(t)) return null;
    return selectOf(c, t as 3 | 5 | 6 | 7 | 8, { atts: new Map(), used: new Set(), count: 0, dropped: 0, customIds: new Set() });
}

const SELECT_TYPES = new Set([3, 5, 6, 7, 8]);

function componentOf(raw: unknown, ctx: Ctx, v2: boolean, depth: number): RenderComponent | null {
    const c = rec(raw);
    if (!c || ctx.count >= MAX_COMPONENTS) { if (c) ctx.dropped++; return null; }
    ctx.count++;
    const type = int(c.type);
    switch (type) {
        case 1: {
            if (depth > 1 || !Array.isArray(c.components)) { ctx.dropped++; return null; }
            const children: (RenderButton | RenderSelect)[] = [];
            for (const k of c.components) {
                const kr = rec(k);
                const kt = int(kr?.type);
                if (!kr) continue;
                // A row holds up to 5 buttons OR exactly one select.
                if (kt === 2 && children.every((x) => x.kind === 'button') && children.length < MAX_ROW_BUTTONS) {
                    ctx.count++;
                    const b = buttonOf(kr, ctx);
                    if (b) children.push(b);
                } else if (kt !== null && SELECT_TYPES.has(kt) && children.length === 0) {
                    ctx.count++;
                    const s = selectOf(kr, kt as 3 | 5 | 6 | 7 | 8, ctx);
                    if (s) children.push(s);
                } else {
                    ctx.dropped++;
                }
            }
            return children.length ? { kind: 'row', children } : null;
        }
        case 10: {
            if (!v2) { ctx.dropped++; return null; }
            const content = str(c.content, 4000);
            return content ? { kind: 'text', content } : null;
        }
        case 9: {
            if (!v2 || !Array.isArray(c.components)) { ctx.dropped++; return null; }
            const texts = c.components.slice(0, 3).map((t) => (int(rec(t)?.type) === 10 ? str(rec(t)?.content, 4000) : null)).filter((t): t is string => !!t);
            ctx.count += texts.length;
            const acc = rec(c.accessory);
            let accessory: Extract<RenderComponent, { kind: 'section' }>['accessory'] = null;
            if (acc && int(acc.type) === 2) accessory = buttonOf(acc, ctx);
            else if (acc && int(acc.type) === 11) accessory = { kind: 'thumbnail', image: pictureRef(rec(acc.media)?.url, ctx.atts, ctx.used), description: str(acc.description, 1024) };
            if (acc) ctx.count++;
            return texts.length ? { kind: 'section', texts, accessory } : null;
        }
        case 11:
            if (!v2) { ctx.dropped++; return null; }
            return { kind: 'thumbnail', image: pictureRef(rec(c.media)?.url, ctx.atts, ctx.used), description: str(c.description, 1024) };
        case 12: {
            if (!v2 || !Array.isArray(c.items)) { ctx.dropped++; return null; }
            const items = c.items.slice(0, 10).map((it) => {
                const r = rec(it);
                return { image: pictureRef(rec(r?.media)?.url, ctx.atts, ctx.used), description: str(r?.description, 1024), spoiler: r?.spoiler === true };
            });
            return items.length ? { kind: 'gallery', items } : null;
        }
        case 13: {
            if (!v2) { ctx.dropped++; return null; }
            const url = rec(c.file)?.url;
            const name = typeof url === 'string' && url.startsWith('attachment://') ? url.slice(13) : null;
            const a = name ? ctx.atts.get(name) : undefined;
            if (name && a) ctx.used.add(name);
            return { kind: 'file', file: a ? fileOf(a) : null, spoiler: c.spoiler === true };
        }
        case 14:
            if (!v2) { ctx.dropped++; return null; }
            return { kind: 'separator', divider: c.divider !== false, spacing: int(c.spacing) === 2 ? 2 : 1 };
        case 17: {
            if (!v2 || depth > 0 || !Array.isArray(c.components)) { ctx.dropped++; return null; }
            const children = c.components.map((k) => componentOf(k, ctx, v2, depth + 1)).filter((k): k is RenderComponent => !!k);
            return children.length ? { kind: 'container', accent: colorOf(c.accent_color), spoiler: c.spoiler === true, children } : null;
        }
        default:
            // Unknown, modal-only (4, 18, 19, 21-23) or loose buttons/selects outside a row: skipped, never guessed.
            ctx.dropped++;
            return null;
    }
}

/** The body after a successful open, or null when it is not an object at all. */
export function buildRenderBody(raw: unknown, opts: { renderCardStyle: boolean }): RenderBody | null {
    const b = rec(raw);
    if (!b) return null;
    const flags = int(b.flags) ?? 0;
    const v2 = (flags & MessageFlags.IsComponentsV2) !== 0;
    const atts = attachmentIndex(b.attachments);
    const used = new Set<string>();
    const ctx: Ctx = { atts, used, count: 0, dropped: 0, customIds: new Set() };
    const budget = { left: EMBED_LIMITS.totalChars };
    const embeds: RenderEmbed[] = [];
    if (!v2 && Array.isArray(b.embeds)) {
        for (const e of b.embeds.slice(0, EMBED_LIMITS.perMessage)) {
            const r = embedOf(e, atts, used, budget);
            if (r) embeds.push(r); else ctx.dropped++;
        }
    }
    const components: RenderComponent[] = [];
    if (Array.isArray(b.components)) {
        for (const c of b.components) {
            const r = componentOf(c, ctx, v2, 0);
            if (r) components.push(r);
        }
    }
    const loose = [...atts.entries()].filter(([name]) => !used.has(name)).map(([, a]) => a);
    const images: AttachmentImage[] = [];
    const files: AttachmentFile[] = [];
    for (const a of loose) {
        const img = imageOf(a);
        if (img) images.push(img); else files.push(fileOf(a));
    }
    return {
        content: v2 ? '' : (str(b.content, MAX_CONTENT) ?? ''),
        embeds,
        components,
        v2,
        ephemeral: (flags & MessageFlags.Ephemeral) !== 0,
        suppressEmbeds: (flags & MessageFlags.SuppressEmbeds) !== 0,
        cardStyle: opts.renderCardStyle && b.cl_card_style != null ? b.cl_card_style : null,
        authorName: str(b.cl_author_name, 80)?.trim() || null,
        images,
        files,
        dropped: ctx.dropped,
        customIds: ctx.customIds,
    };
}

/** True when the message has nothing visible at all (an empty body is shown as a quiet note, not a blank row). */
export function isEmptyBody(b: RenderBody): boolean {
    return !b.content.trim() && !b.embeds.length && !b.components.length && !b.files.length;
}

/**
 * I10: an app or webhook name may never pass as Cipherline itself or a staff/system row. Such names are shown with a
 * neutral replacement; the APP / WEBHOOK tag is always drawn anyway.
 */
/**
 * Every word a member can read on a bot / webhook post, for the server's word rules (server rules are end-to-end
 * encrypted, so each member's app checks bot posts itself and hides a match, like a member's message).
 */
export function ruleTextOfBody(b: RenderBody): string {
    const out: (string | null | undefined)[] = [b.content, b.authorName];
    const image = (i: { description?: string | null; filename?: string } | null | undefined) => out.push(i?.description, i?.filename);
    for (const e of b.embeds) {
        out.push(e.author?.name, e.author?.url, e.title, e.url, e.description, ...e.fields.flatMap((f) => [f.name, f.value]), e.footer?.text);
        image(e.image); image(e.thumbnail);
    }
    const walk = (c: RenderComponent): void => {
        switch (c.kind) {
            case 'row': c.children.forEach(walk); break;
            case 'button': out.push(c.label, c.url); break;
            case 'select': out.push(c.placeholder, ...c.options.flatMap((o) => [o.label, o.description])); break;
            case 'text': out.push(c.content); break;
            case 'section': out.push(...c.texts); if (c.accessory?.kind === 'button') walk(c.accessory); else if (c.accessory) out.push(c.accessory.description); break;
            case 'thumbnail': out.push(c.description); image(c.image); break;
            case 'gallery': for (const i of c.items) { out.push(i.description); image(i.image); } break;
            case 'file': out.push(c.file?.filename); break;
            case 'container': c.children.forEach(walk); break;
        }
    };
    b.components.forEach(walk);
    b.images.forEach(image);
    out.push(...b.files.map((f) => f.filename));
    return out.filter(Boolean).join('\n');
}

export function safeAppName(name: unknown, fallback: string): string {
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    const s = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').trim().slice(0, 80) : '';
    if (!s) return fallback;
    const folded = s.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (/^(cipherline|cipherlinestaff|cipherlinesystem|system|staff|admin|moderator|clyde)/.test(folded)) return fallback;
    return s;
}
