/**
 * App cards in chat (contract §9.5): an ordinary encrypted channel message FROM THE MEMBER, content type
 * `miniapp_card`. Its author is the member who clicked; the APP tag and "via <App>" say an app drew it. A card can
 * only open its app at a session and hand the app a small payload: it carries no links, no HTML and no pictures
 * from outside (an `image` is a shelf file id the app's own install serves, drawn only inside the app view).
 */
import { Miniapps, sanitizeEmbedImage } from '@cipherline/shared';
import { APP_ID_RE, LIMITS, type MiniappCardContent } from '../contract';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const isStr = (v: unknown, max: number, min = 0): v is string => typeof v === 'string' && v.length >= min && v.length <= max;

function liveOf(v: unknown): { helper?: string; name: string } | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const l = v as { helper?: unknown; name?: unknown };
    if (typeof l.name !== 'string' || !Miniapps.HELPER_NAME_RE.test(l.name)) return null;
    if (l.helper !== undefined && (typeof l.helper !== 'string' || !ID_RE.test(l.helper))) return null;
    return { name: l.name, ...(typeof l.helper === 'string' ? { helper: l.helper } : {}) };
}

/** Why `c` is not a well-formed app card, or null. Used at the content boundary (utils/contentValidation.ts). */
export function miniappCardProblem(c: Record<string, unknown>): string | null {
    // Other top-level keys are IGNORED, not refused (like pro_gift): the send pipeline seals transport fields into
    // every payload (franking's `_fk`, lifted on receipt). `parseMiniappCard` projects the known fields only.
    if (!isStr(c.install_id, 64, 1) || !ID_RE.test(c.install_id)) return 'miniapp_card.install_id must be an id';
    if (!isStr(c.app_id, 64, 1) || !APP_ID_RE.test(c.app_id)) return 'miniapp_card.app_id must be an app id';
    if (c.session_id !== undefined && (!isStr(c.session_id, 64, 1) || !ID_RE.test(c.session_id))) return 'miniapp_card.session_id must be an id';
    if (!isStr(c.title, 80, 1)) return 'miniapp_card.title must be 1-80 characters';
    if (!isStr(c.body, 500)) return 'miniapp_card.body must be at most 500 characters';
    if (c.image !== undefined && (!isStr(c.image, 64, 1) || !ID_RE.test(c.image))) return 'miniapp_card.image must be a file id';
    if (c.server_id !== undefined && (!isStr(c.server_id, 64, 1) || !ID_RE.test(c.server_id))) return 'miniapp_card.server_id must be an id';
    if (c.invite !== undefined && (!isStr(c.invite, 64, 1) || !ID_RE.test(c.invite))) return 'miniapp_card.invite must be an invite code';
    const b = c.button as Record<string, unknown> | undefined;
    if (!b || typeof b !== 'object' || Array.isArray(b)) return 'miniapp_card.button must be an object';
    if (Object.keys(b).some(k => k !== 'label' && k !== 'payload')) return 'miniapp_card.button has extra fields';
    if (!isStr(b.label, 32, 1)) return 'miniapp_card.button.label must be 1-32 characters';
    if (!isStr(b.payload, LIMITS.cardPayloadBytes)) return 'miniapp_card.button.payload is too long';
    try { JSON.parse(b.payload); } catch { return 'miniapp_card.button.payload must be JSON text'; }
    return null;
}

export function parseMiniappCard(c: unknown): MiniappCardContent | null {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
    const rec = c as Record<string, unknown>;
    if (rec.type !== 'miniapp_card') return null;
    if (miniappCardProblem(rec)) return null;
    const b = rec.button as { label: string; payload: string };
    const out: MiniappCardContent = {
        type: 'miniapp_card', install_id: rec.install_id as string, app_id: rec.app_id as string,
        title: rec.title as string, body: rec.body as string, button: { label: b.label, payload: b.payload },
    };
    // §21: only the same words with pictures in them, so a card can never say one thing drawn and another read out.
    // Cut where it is drawn: the picture form may not say more than the 80 characters the card is allowed.
    if (isStr(rec.rich_title, 500) && Miniapps.plainEmojiText(rec.rich_title).slice(0, 80) === out.title) out.rich_title = Miniapps.cutShownEmojiText(rec.rich_title, 80);
    if (isStr(rec.rich_body, 500) && Miniapps.plainEmojiText(rec.rich_body).slice(0, 500) === out.body) out.rich_body = rec.rich_body;
    if (typeof rec.session_id === 'string') out.session_id = rec.session_id;
    if (typeof rec.image === 'string') out.image = rec.image;
    // §42, additive: a value that changes. A bad one is left out.
    const live = liveOf(rec.live);
    if (live) out.live = live;
    // §27, additive: a bad value is left out, never a reason to drop the card. Only an uploaded attachment may be the picture.
    if (typeof rec.site === 'string' && !Miniapps.webHostError(rec.site)) {
        out.site = rec.site;
        const picture = sanitizeEmbedImage(rec.picture);
        if (picture?.attachment_id) out.picture = picture;
    }
    if (typeof rec.server_id === 'string') out.server_id = rec.server_id;
    if (typeof rec.invite === 'string') out.invite = rec.invite;
    // Data that is not exactly right is dropped, not a reason to lose the card: its title and body still say it.
    const data = Miniapps.readCardData(rec.data);
    if (data) out.data = data;
    return out;
}

/** What a reply preview, a notification or a search result says for a card: plain text, never the payload. */
export function cardPreviewText(c: MiniappCardContent, appName: string): string {
    return `${appName}: ${c.title}`;
}

/** The card the host builds from an app's `chat.postCard` / `session.invite` request. */
export function buildCardContent(args: {
    clientMsgId: string; installId: string; appId: string; sessionId?: string;
    title: string; body: string; button: { label: string; payload: string }; image?: string; data?: Miniapps.CardData;
    live?: { helper?: string; name: string };
}): MiniappCardContent & { client_msg_id: string } {
    const out: MiniappCardContent & { client_msg_id: string } = {
        type: 'miniapp_card', client_msg_id: args.clientMsgId, install_id: args.installId, app_id: args.appId,
        title: Miniapps.plainEmojiText(args.title).slice(0, 80), body: Miniapps.plainEmojiText(args.body).slice(0, 500), button: { label: args.button.label.slice(0, 32), payload: args.button.payload },
    };
    if (Miniapps.hasServerEmoji(args.title)) out.rich_title = Miniapps.clipEmojiText(Miniapps.cutShownEmojiText(args.title, 80), 500);
    if (Miniapps.hasServerEmoji(args.body)) out.rich_body = Miniapps.clipEmojiText(args.body, 500);
    if (args.sessionId) out.session_id = args.sessionId;
    if (args.image) out.image = args.image;
    const live = liveOf(args.live);
    if (live) out.live = live;
    if (args.data) out.data = args.data;
    return out;
}
