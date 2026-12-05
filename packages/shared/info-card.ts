// A rich "card" message (moderation suite plan 12.4, the message builder and the pinned info card): title, body, colour, image and
// buttons. It is posted by its AUTHOR as an ordinary end-to-end encrypted channel message (`ClientContent` type 'card'), so the server
// sees ciphertext like any other message and there is NO card-specific route. Readers MUST run `infoCardProblem` on a received card
// and render nothing they do not accept: the whole payload is sender-controlled and therefore untrusted.
//
// Backward compatibility: an older client does not know `type: 'card'`; `fallback_text` is the plain text it can show. The new
// ClientContent member is additive, a coordinated change for API (nothing), desktop and phones (render + compose).

import { sanitizeEmbedImage, type EmbedImage } from './link-embeds';
import type { CardStyle } from './card-style';

export const INFO_CARD_LIMITS = { title: 100, body: 2000, buttons: 5, buttonLabel: 40, fallback: 2000 } as const;

export type InfoCardButton =
    /** Opens a link. Only absolute https URLs; the client opens them through its validated external-link path, never raw. */
    | { kind: 'link'; label: string; url: string }
    /** Opens a role menu of this server (the menu's own id). */
    | { kind: 'role_menu'; label: string; menu_id: string };

export interface InfoCard {
    title: string;
    body: string;
    /** `#rrggbb`. */
    color?: string;
    /** LEGACY bare reference (an id with no key): validated, never drawn. Use `image`. */
    image_attachment_id?: string;
    /**
     * The card's picture, in the SAME shape as a link embed's thumbnail (`EmbedImage`, link-embeds.ts): an encrypted attachment whose
     * key travels inside this E2EE message (or a tiny inline image). Readers draw it through the ordinary encrypted-attachment path
     * and the on-device explicit-image blur, within `LINK_EMBED_THUMB_MAX_BYTES` and `LINK_EMBED_THUMB_MAX_SIDE`. Additive: an older
     * client ignores it and shows the card without a picture.
     */
    image?: EmbedImage;
    buttons?: InfoCardButton[];
    /**
     * The card's look (2026-11-28 "custom CSS for rules and info cards"): the SAME typed, versioned object a styled message carries
     * (`card-style.ts`), so an author may write CSS but only ever SENDS this object, produced by the strict allow-list parser. Never CSS text,
     * never a class name, never a URL. Every reader runs `normalizeCardStyle` on it (bad or oversized = dropped, the card still shows plainly)
     * and renders only `resolveCardStyle`'s concrete values inside the app's own contained card box, so a style can never leave the card,
     * cover app chrome, load anything or read anything. Additive: an older client ignores it and draws the plain card; `infoCardProblem`
     * deliberately does not reject a card for its style, so a style a reader does not understand never hides the card's words.
     */
    style?: CardStyle;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The first problem with a received/composed card, or null when it is safe to render. */
export function infoCardProblem(card: unknown, fallbackText?: unknown): string | null {
    if (!card || typeof card !== 'object' || Array.isArray(card)) return 'card must be an object';
    const c = card as Record<string, unknown>;
    if (typeof c.title !== 'string' || !c.title.trim() || c.title.length > INFO_CARD_LIMITS.title) return 'title must be 1 to 100 characters';
    if (typeof c.body !== 'string' || c.body.length > INFO_CARD_LIMITS.body) return 'body is too long';
    if (c.color !== undefined && (typeof c.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(c.color))) return 'color must be #rrggbb';
    if (c.image_attachment_id !== undefined && (typeof c.image_attachment_id !== 'string' || !UUID.test(c.image_attachment_id))) return 'image_attachment_id must be an id';
    if (c.image !== undefined && !sanitizeEmbedImage(c.image)) return 'image is invalid or too large';
    if (c.buttons !== undefined) {
        if (!Array.isArray(c.buttons) || c.buttons.length > INFO_CARD_LIMITS.buttons) return 'at most 5 buttons';
        for (const b of c.buttons as unknown[]) {
            if (!b || typeof b !== 'object') return 'bad button';
            const x = b as Record<string, unknown>;
            if (typeof x.label !== 'string' || !x.label.trim() || x.label.length > INFO_CARD_LIMITS.buttonLabel) return 'button label must be 1 to 40 characters';
            if (x.kind === 'link') {
                if (typeof x.url !== 'string' || x.url.length > 2048) return 'button url is invalid';
                let u: URL;
                try { u = new URL(x.url); } catch { return 'button url is invalid'; }
                if (u.protocol !== 'https:' || u.username || u.password) return 'button links must be plain https';
            } else if (x.kind === 'role_menu') {
                if (typeof x.menu_id !== 'string' || !UUID.test(x.menu_id)) return 'menu_id must be an id';
            } else return 'unknown button kind';
        }
    }
    if (fallbackText !== undefined && (typeof fallbackText !== 'string' || fallbackText.length > INFO_CARD_LIMITS.fallback)) return 'fallback_text is too long';
    return null;
}
