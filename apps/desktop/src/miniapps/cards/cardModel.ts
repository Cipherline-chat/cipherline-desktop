/**
 * App cards in chat (contract §9.5): an ordinary encrypted channel message FROM THE MEMBER, content type
 * `miniapp_card`. Its author is the member who clicked; the APP tag and "via <App>" say an app drew it. A card can
 * only open its app at a session and hand the app a small payload: it carries no links, no HTML and no pictures
 * from outside (an `image` is a shelf file id the app's own install serves, drawn only inside the app view).
 */
import { APP_ID_RE, LIMITS, type MiniappCardContent } from '../contract';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const isStr = (v: unknown, max: number, min = 0): v is string => typeof v === 'string' && v.length >= min && v.length <= max;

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
    if (typeof rec.session_id === 'string') out.session_id = rec.session_id;
    if (typeof rec.image === 'string') out.image = rec.image;
    return out;
}

/** What a reply preview, a notification or a search result says for a card: plain text, never the payload. */
export function cardPreviewText(c: MiniappCardContent, appName: string): string {
    return `${appName}: ${c.title}`;
}

/** The card the host builds from an app's `chat.postCard` / `session.invite` request. */
export function buildCardContent(args: {
    clientMsgId: string; installId: string; appId: string; sessionId?: string;
    title: string; body: string; button: { label: string; payload: string }; image?: string;
}): MiniappCardContent & { client_msg_id: string } {
    const out: MiniappCardContent & { client_msg_id: string } = {
        type: 'miniapp_card', client_msg_id: args.clientMsgId, install_id: args.installId, app_id: args.appId,
        title: args.title.slice(0, 80), body: args.body.slice(0, 500), button: { label: args.button.label.slice(0, 32), payload: args.button.payload },
    };
    if (args.sessionId) out.session_id = args.sessionId;
    if (args.image) out.image = args.image;
    return out;
}
