/**
 * The message builder's pure logic (SPEC 5.14 "Messages"): saved card drafts (local only), the plain-text editor that is the same card as the visual
 * one, starters, who can be posted to, and the words for what can go wrong. No React, no I/O: unit-tested in messagesModel.test.ts.
 *
 * A card is an ordinary end-to-end encrypted message posted by the person who clicks "Post now" (channelSeal.ts); the server only ever sees ciphertext.
 * Saved drafts live on THIS device (secureLocalStore) and travel only in the encrypted backup.
 */
import { INFO_CARD_LIMITS, normalizeCardStyle } from '@cipherline/shared';
import { blankCard, cardColor, type CardDraft, type DraftButton } from '../../../messageCard/infoCardModel';
import { cleanPicture } from '../../../messageCard/cardPicture';
import { base64ToBytes, sniffImageMime } from '../../../../utils/linkEmbeds/thumb';
import { mapAutomationError, type AutoError, type ChannelLite } from '../automationsModel';
import { msg, t } from '../../../../i18n';

export const DRAFTS_KEY_PREFIX = 'cipherline_card_drafts_';
export const draftsKey = (userId: string): string => `${DRAFTS_KEY_PREFIX}${userId}`;
export const MAX_SAVED_CARDS = 30;
export const SAVED_NAME_MAX = 60;

export interface SavedCard { id: string; name: string; draft: CardDraft; updated_at: number }

const HEX = /^#[0-9a-fA-F]{6}$/;
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** One stored draft, made safe: every field coerced to its limit, only link buttons kept. Null when it is not a draft at all. */
export function cleanDraft(x: unknown): CardDraft | null {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
    const o = x as Record<string, unknown>;
    const buttons: DraftButton[] = [];
    if (Array.isArray(o.buttons)) {
        for (const b of o.buttons.slice(0, INFO_CARD_LIMITS.buttons)) {
            if (!b || typeof b !== 'object') continue;
            const r = b as Record<string, unknown>;
            buttons.push({ id: str(r.id, 16) || `b${buttons.length + 1}`, kind: 'link', label: str(r.label, INFO_CARD_LIMITS.buttonLabel), url: str(r.url, 2048), menu_id: '' });
        }
    }
    const picture = cleanPicture(o.picture, sniffImageMime, base64ToBytes);
    const style = normalizeCardStyle(o.style ?? null);
    return { title: str(o.title, INFO_CARD_LIMITS.title), body: str(o.body, INFO_CARD_LIMITS.body), color: typeof o.color === 'string' && HEX.test(o.color) ? o.color : '', buttons, ...(picture ? { picture } : {}), ...(style ? { style } : {}) };
}

/** The stored list, tolerant of anything: garbage in, empty list out; at most `MAX_SAVED_CARDS`, newest first. */
export function parseSaved(raw: string | null | undefined): SavedCard[] {
    if (!raw) return [];
    let v: unknown;
    try { v = JSON.parse(raw); } catch { return []; }
    if (!Array.isArray(v)) return [];
    const out: SavedCard[] = [];
    const seen = new Set<string>();
    for (const e of v) {
        if (!e || typeof e !== 'object') continue;
        const r = e as Record<string, unknown>;
        const draft = cleanDraft(r.draft);
        const id = str(r.id, 64);
        if (!draft || !id || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, name: str(r.name, SAVED_NAME_MAX).trim() || draft.title.trim().slice(0, SAVED_NAME_MAX) || t('Untitled card'), draft, updated_at: Number.isFinite(r.updated_at) ? Number(r.updated_at) : 0 });
    }
    return out.sort((a, b) => b.updated_at - a.updated_at).slice(0, MAX_SAVED_CARDS);
}

export const serializeSaved = (list: readonly SavedCard[]): string => JSON.stringify(list.slice(0, MAX_SAVED_CARDS));

/** Save (or replace by id). A NEW card past the cap is refused with `full`; replacing one is always fine. */
export function upsertSaved(list: readonly SavedCard[], card: SavedCard): { list: SavedCard[]; full: boolean } {
    const exists = list.some(c => c.id === card.id);
    if (!exists && list.length >= MAX_SAVED_CARDS) return { list: [...list], full: true };
    return { list: [card, ...list.filter(c => c.id !== card.id)], full: false };
}
export const removeSaved = (list: readonly SavedCard[], id: string): SavedCard[] => list.filter(c => c.id !== id);

export const savedNameFor = (d: CardDraft): string => d.title.trim().slice(0, SAVED_NAME_MAX) || 'Untitled card';
export const isBlankDraft = (d: CardDraft): boolean => !d.title.trim() && !d.body.trim() && !d.buttons.length && !d.image && !d.picture;

// ── The text editor: the same card, written as plain lines ──────────────────────────────────────────

const BTN_LINE = /^\[([^\]\n]*)\]\((.*)\)\s*$/;

/**
 * First line = title. Then the text. Then, one per line, `[Button label](https://link)`.
 * `parseTextCard(formatTextCard(d), d)` gives back `d` for any draft whose text has no line that looks like a button.
 */
export function formatTextCard(d: CardDraft): string {
    const parts: string[] = [d.title];
    if (d.body.trim()) parts.push('', d.body);
    const links = d.buttons.filter(b => b.kind === 'link');
    if (links.length) parts.push('', ...links.map(b => `[${b.label}](${b.url})`));
    return parts.join('\n');
}

export function parseTextCard(text: string, prev: CardDraft): CardDraft {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const title = (lines.shift() ?? '').trim();
    const body: string[] = [];
    const found: Array<{ label: string; url: string }> = [];
    for (const line of lines) {
        const m = BTN_LINE.exec(line);
        if (m) found.push({ label: m[1], url: m[2] });
        else body.push(line);
    }
    const buttons: DraftButton[] = found.slice(0, INFO_CARD_LIMITS.buttons).map((b, i) => ({
        id: prev.buttons[i]?.id ?? `b${i + 1}`, kind: 'link', label: b.label, url: b.url, menu_id: '',
    }));
    return { ...prev, title, body: body.join('\n').replace(/^\n+/, '').replace(/\s+$/, ''), buttons };
}

/** Buttons the text editor dropped because the limit was hit, so it can say so. */
export const textButtonOverflow = (text: string): number => Math.max(0, text.split(/\r?\n/).slice(1).filter(l => BTN_LINE.test(l)).length - INFO_CARD_LIMITS.buttons);

// ── Starters ────────────────────────────────────────────────────────────────────────────────────────

export interface CardStarter { id: 'rules' | 'welcome' | 'announce'; title: string; blurb: string; draft: () => CardDraft }
export const CARD_STARTERS: readonly CardStarter[] = [
    { id: 'rules', get title() { return t('Server rules'); }, get blurb() { return t('A short list people can pin in a rules channel.'); }, draft: () => ({ ...blankCard(), title: t('Server rules'), body: t('1. Be kind.\n2. No spam or ads.\n3. Keep things in the right channel.\n4. Listen to the moderators.'), color: cardColor('Amber') }) },
    { id: 'welcome', get title() { return t('Welcome'); }, get blurb() { return t('A friendly hello for new members.'); }, draft: () => ({ ...blankCard(), title: t('Welcome!'), body: t('Glad you are here. Say hi in the chat and check the rules before you post.'), color: cardColor('Green') }) },
    { id: 'announce', get title() { return t('Announcement'); }, get blurb() { return t('Something the whole server should see.'); }, draft: () => ({ ...blankCard(), title: t('Announcement'), body: '', color: cardColor('Blue') }) },
];

// ── Where it can go ─────────────────────────────────────────────────────────────────────────────────

export const postableChannels = (channels: readonly ChannelLite[]): ChannelLite[] => channels.filter(c => c.kind === 'text');
export const POSITIONS: ReadonlyArray<{ value: 'top' | 'bottom'; label: string }> = [{ value: 'top', get label() { return t('Top of the channel'); } }, { value: 'bottom', get label() { return t('Bottom of the channel'); } }];

export const POSTS_AS_YOU = msg('Posts as you, encrypted on your device. The server only sees the encrypted message.');

// ── Errors ──────────────────────────────────────────────────────────────────────────────────────────

const httpOf = (e: unknown): { status?: number; code?: string } => { const r = (e as { response?: { status?: number; data?: { code?: string } } })?.response; return { status: r?.status, code: r?.data?.code }; };

/** Words for a failed Post now / Pin. A thrown Error with no HTTP answer is a local sealing problem (no key, not the desktop app), said as it is. */
export function mapPostError(e: unknown): AutoError {
    const { status, code } = httpOf(e);
    if (status === undefined && e instanceof Error && e.message) return { kind: 'other', code: 'SEAL', message: t('Could not encrypt the message on this device. {message}', { message: e.message }) };
    if (status === 403) return { kind: 'forbidden', code: code ?? 'FORBIDDEN', message: t('You cannot post in that channel.') };
    if (status === 404) return { kind: 'not_found', code: 'NOT_FOUND', message: t('That channel is gone. Pick another one.') };
    if (status === 429) return { kind: 'rate', code: 'RATE', message: t('You are posting too fast. Wait a few seconds and try again.') };
    if (status === 503 && code === 'MIGRATION_PENDING') return { kind: 'pending', code, message: t('Pinned cards aren\'t switched on for this server yet. Nothing was saved.') };
    return mapAutomationError(e, t('That did not work. Check your connection and try again.'));
}

export const PIN_PARTIAL = msg('The card was posted, but pinning it failed. It is in the channel; pin it from the message menu or try again.');
