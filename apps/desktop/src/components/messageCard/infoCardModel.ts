/**
 * The rich "card" message (packages/shared/info-card.ts, moderation plan 12.4): the builder's draft, the content it produces, and the safe
 * way to read one that arrived. Pure (no React, no I/O), unit-tested in infoCardModel.test.ts.
 *
 * A card is an ordinary end-to-end encrypted channel message (`ClientContent` type 'card'). The server sees ciphertext only. Everything in a
 * RECEIVED card is sender-controlled, so a reader runs `infoCardProblem` and renders nothing it rejects (it falls back to the plain text).
 * Cards render plain text only: no markdown, no auto-linked URLs, no remote image. A link is a button that goes through the shared leaving-
 * Cipherline gate (utils/openExternalLink.ts); a role-menu button opens a menu of THIS server by id.
 */
import { INFO_CARD_LIMITS, infoCardProblem, normalizeCardStyle, type CardStyle, type EmbedImage, type InfoCard, type InfoCardButton } from '@cipherline/shared';
import type { DraftPicture } from './cardPicture';
import * as i18n from '../../i18n';

export const CARD_COLORS: ReadonlyArray<{ value: string; label: string }> = [
    { value: '', get label() { return i18n.t('Brand'); } }, { value: '#4f8cff', get label() { return i18n.t('Blue'); } }, { value: '#3ecf8e', get label() { return i18n.t('Green'); } }, { value: '#f5a524', get label() { return i18n.t('Amber'); } }, { value: '#ef5b5b', get label() { return i18n.t('Red'); } }, { value: '#a78bfa', get label() { return i18n.t('Violet'); } },
];

/** An accent colour from the palette by its label (so other files never repeat a hex). */
export const cardColor = (label: string): string => CARD_COLORS.find(c => c.label === label)?.value ?? '';

export interface DraftButton { id: string; kind: 'link' | 'role_menu'; label: string; url: string; menu_id: string }
/**
 * `image` is the card's picture as it goes into the message (an encrypted attachment reference, see InfoCard.image). `picture` is a picture the
 * builder chose that is NOT uploaded yet (cardPicture.ts): it lives only in the draft and is turned into `image` when the card is used.
 * `cardFromDraft` never reads `picture`, so a draft can never post its raw bytes.
 */
export interface CardDraft {
    title: string; body: string; color: string; buttons: DraftButton[]; image?: EmbedImage; picture?: DraftPicture;
    /** The card's look (packages/shared/card-style.ts), from the builder's visual editor or its "Edit as CSS" box. Absent = the plain card. */
    style?: CardStyle | null;
}

export const blankCard = (): CardDraft => ({ title: '', body: '', color: '', buttons: [] });
const nextId = (b: readonly { id: string }[]): string => { for (let i = 1; i <= 12; i++) if (!b.some(x => x.id === `b${i}`)) return `b${i}`; return `b${Date.now()}`; };
export const addButton = (d: CardDraft, kind: DraftButton['kind']): CardDraft =>
    (d.buttons.length >= INFO_CARD_LIMITS.buttons ? d : { ...d, buttons: [...d.buttons, { id: nextId(d.buttons), kind, label: '', url: '', menu_id: '' }] });
export const patchButton = (d: CardDraft, id: string, patch: Partial<DraftButton>): CardDraft => ({ ...d, buttons: d.buttons.map(b => (b.id === id ? { ...b, ...patch } : b)) });
export const removeButton = (d: CardDraft, id: string): CardDraft => ({ ...d, buttons: d.buttons.filter(b => b.id !== id) });

/** A pasted link: trim, add https:// to a bare domain, refuse anything that is not plain https. */
export function normaliseLink(raw: string): string | null {
    const t = raw.trim();
    if (!t) return null;
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
    try {
        const u = new URL(withScheme);
        if (u.protocol !== 'https:' || u.username || u.password || !u.hostname.includes('.')) return null;
        return u.href;
    } catch { return null; }
}

export function cardFromDraft(d: CardDraft): InfoCard {
    const buttons: InfoCardButton[] = d.buttons.map((b): InfoCardButton => (b.kind === 'link' ? { kind: 'link', label: b.label.trim(), url: normaliseLink(b.url) ?? b.url.trim() } : { kind: 'role_menu', label: b.label.trim(), menu_id: b.menu_id }));
    const card: InfoCard = { title: d.title.trim(), body: d.body };
    if (d.color) card.color = d.color;
    if (d.image) card.image = d.image;
    if (buttons.length) card.buttons = buttons;
    // Only ever the validated object: whatever the editor held is re-normalised here, so a draft cannot post a style readers would drop.
    const style = normalizeCardStyle(d.style ?? null);
    if (style) card.style = style;
    return card;
}

/** A received card's look, re-validated (the sender is untrusted). Null = draw the plain card. */
export const cardStyleOf = (card: InfoCard): CardStyle | null => normalizeCardStyle(card.style ?? null);

/** What an older client (or a refused card) shows: the words and the links, as plain text. */
export function fallbackText(card: InfoCard): string {
    const lines = [card.title];
    if (card.body.trim()) lines.push(card.body.trim());
    for (const b of card.buttons ?? []) if (b.kind === 'link') lines.push(`${b.label}: ${b.url}`);
    return lines.join('\n').slice(0, INFO_CARD_LIMITS.fallback);
}

/** Plain sentences for what stops posting. Empty = ready. */
export function cardDraftProblems(d: CardDraft): string[] {
    const out: string[] = [];
    if (!d.title.trim()) out.push(i18n.t('Give the card a title.'));
    else if (d.title.trim().length > INFO_CARD_LIMITS.title) out.push(i18n.t('Keep the title under {INFO_CARD_LIMITSTitle} characters.', { INFO_CARD_LIMITSTitle: INFO_CARD_LIMITS.title }));
    if (d.body.length > INFO_CARD_LIMITS.body) out.push(i18n.t('Keep the text under {body} characters.', { body: INFO_CARD_LIMITS.body }));
    d.buttons.forEach((b, i) => {
        const n = i + 1;
        if (!b.label.trim()) out.push(i18n.t('Button {n} needs a label.', { n }));
        else if (b.label.trim().length > INFO_CARD_LIMITS.buttonLabel) out.push(i18n.t('Button {n}\'s label is too long.', { n }));
        if (b.kind === 'link' && !normaliseLink(b.url)) out.push(i18n.t('Button {n} needs a web link starting with https://.', { n }));
        if (b.kind === 'role_menu' && !b.menu_id) out.push(i18n.t('Button {n} needs a role menu.', { n }));
    });
    if (!out.length) { const p = infoCardProblem(cardFromDraft(d), fallbackText(cardFromDraft(d))); if (p) out.push(i18n.t('That card is not valid: {p}.', { p })); }
    return out;
}

export interface CardContent { client_msg_id: string; type: 'card'; card: InfoCard; fallback_text: string }
export function contentFromDraft(d: CardDraft, clientMsgId: string = crypto.randomUUID()): CardContent {
    const card = cardFromDraft(d);
    return { client_msg_id: clientMsgId, type: 'card', card, fallback_text: fallbackText(card) };
}

export type CardPlan = { kind: 'card'; card: InfoCard } | { kind: 'fallback'; text: string };

/** How to draw a received card: the card when it is valid, otherwise its plain text (never the raw object). */
export function planCard(content: unknown): CardPlan {
    const c = (content ?? {}) as { card?: unknown; fallback_text?: unknown };
    const fb = typeof c.fallback_text === 'string' ? c.fallback_text.slice(0, INFO_CARD_LIMITS.fallback) : '';
    if (infoCardProblem(c.card, c.fallback_text) === null) return { kind: 'card', card: c.card as InfoCard };
    return { kind: 'fallback', text: fb || i18n.t('A card that could not be shown.') };
}

/** A role-menu button's target id, or null when it is not an id this server could hold. */
export const isMenuId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

/** `--icard-accent` for a card: only a validated #rrggbb ever reaches a style attribute. */
export const accentOf = (card: InfoCard): string | undefined => (card.color && /^#[0-9a-fA-F]{6}$/.test(card.color) ? card.color : undefined);
