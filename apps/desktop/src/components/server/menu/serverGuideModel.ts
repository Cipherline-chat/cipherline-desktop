/**
 * The Server guide page's two choices, pure (no React, no I/O), unit-tested in serverGuideModel.test.ts:
 *   - WHICH pinned card is the server's welcome card, and
 *   - WHERE TO START: the channels the welcome card itself names ("Read #rules ... say hi in #introductions"), so the list is in the
 *     moderators' own words and never invented. With no names in the card, the channel new members land in (the server's system
 *     channel) stands in; with neither, the section is left out.
 */
import { INFO_CARD_LIMITS, infoCardProblem, type InfoCard } from '@cipherline/shared';
import { fallbackText, planCard } from '../../messageCard/infoCardModel';
import type { InfoCardRef } from '../../../utils/infoCards';
import { t } from '../../../i18n';

export interface GuideChannel { channel_id: string; name: string; kind: string; position?: number }

/** The welcome card: the one pinned in the system channel (where joins are announced), else the first by channel order, else none. */
export function pickWelcomeCard(cards: readonly InfoCardRef[], systemChannelId: string | null | undefined, channels: readonly GuideChannel[]): InfoCardRef | null {
    if (cards.length === 0) return null;
    if (systemChannelId) {
        const sys = cards.find(c => c.channel_id.toLowerCase() === systemChannelId.toLowerCase());
        if (sys) return sys;
    }
    const order = new Map(channels.map((c, i) => [c.channel_id.toLowerCase(), c.position ?? i]));
    const ranked = [...cards].sort((a, b) => (order.get(a.channel_id.toLowerCase()) ?? Infinity) - (order.get(b.channel_id.toLowerCase()) ?? Infinity));
    return ranked[0] ?? null;
}

/** `#name` mentions in a text, in order, lower-cased, without repeats. Channel names are letters, digits, `-` and `_`. */
export function channelMentions(text: string): string[] {
    const out: string[] = [];
    for (const m of text.matchAll(/(^|[^\p{L}\p{N}_&])#([\p{L}\p{N}][\p{L}\p{N}_-]*)/gu)) {
        const name = m[2].replace(/[-_]+$/, '').toLowerCase();
        if (name && !out.includes(name)) out.push(name);
    }
    return out;
}

export const START_MAX = 6;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The "Where to start" list a moderator picked in the guide editor (owner 2026-12-06, "we need to make that editable"). It rides INSIDE the
 * encrypted welcome-card message as `guide.start` (channel ids, in order), beside `card`, so the server never learns it and nothing on the
 * server changes. Older clients ignore the extra key and keep reading `#names` from the card text. Null = the card carries no list (an older
 * card, or one posted from Automations -> Messages): fall back to the names in its text. An empty array is a real choice ("no channels").
 * Never trusted: only ids, at most START_MAX, and every id is matched against channels this member can actually see.
 */
export function guideStartIds(cardContent: unknown): string[] | null {
    const g = (cardContent as { guide?: unknown } | null | undefined)?.guide;
    if (!g || typeof g !== 'object' || Array.isArray(g)) return null;
    const start = (g as { start?: unknown }).start;
    if (!Array.isArray(start)) return null;
    const out: string[] = [];
    for (const id of start) {
        if (typeof id !== 'string' || !UUID.test(id)) continue;
        if (!out.some(x => x.toLowerCase() === id.toLowerCase())) out.push(id);
        if (out.length >= START_MAX) break;
    }
    return out;
}

/** The "Where to start" channels: the moderators' own list when the card carries one, else the channels its text names, else the system channel. */
export function startChannels(cardContent: unknown, channels: readonly GuideChannel[], systemChannelId: string | null | undefined): GuideChannel[] {
    const picked = guideStartIds(cardContent);
    if (picked) {
        const byId = new Map(channels.filter(c => c.kind === 'text').map(c => [c.channel_id.toLowerCase(), c]));
        return picked.map(id => byId.get(id.toLowerCase())).filter((c): c is GuideChannel => !!c);
    }
    const text = (() => {
        const p = planCard(cardContent);
        return p.kind === 'card' ? `${p.card.title}\n${p.card.body ?? ''}` : '';
    })();
    const textChannels = channels.filter(c => c.kind === 'text');
    const byName = new Map<string, GuideChannel>();
    for (const c of textChannels) if (!byName.has(c.name.toLowerCase())) byName.set(c.name.toLowerCase(), c);
    const named = channelMentions(text).map(n => byName.get(n)).filter((c): c is GuideChannel => !!c).slice(0, START_MAX);
    if (named.length > 0) return named;
    const sys = systemChannelId ? textChannels.find(c => c.channel_id.toLowerCase() === systemChannelId.toLowerCase()) : undefined;
    return sys ? [sys] : [];
}

// ── Editing the guide ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface GuideEdit { title: string; body: string; start: string[] }

/** What the editor opens with: the welcome card's own words and the list members see now, else a starter from the server's name and description. */
export function guideEditFrom(cardContent: unknown, shownStart: readonly GuideChannel[], server: { name: string; description?: string | null }): GuideEdit {
    const p = cardContent ? planCard(cardContent) : null;
    const start = shownStart.map(c => c.channel_id).slice(0, START_MAX);
    if (p?.kind === 'card') return { title: p.card.title, body: p.card.body ?? '', start };
    return { title: `Welcome to ${server.name}`.slice(0, INFO_CARD_LIMITS.title), body: (server.description ?? '').trim().slice(0, INFO_CARD_LIMITS.body), start };
}

/** Plain sentences for what stops saving. Empty = ready. */
export function guideEditProblems(e: GuideEdit, hasChannel: boolean): string[] {
    const out: string[] = [];
    if (!e.title.trim()) out.push(t('Give the welcome a title.'));
    else if (e.title.trim().length > INFO_CARD_LIMITS.title) out.push(t('Keep the title under {INFO_CARD_LIMITSTitle} characters.', { INFO_CARD_LIMITSTitle: INFO_CARD_LIMITS.title }));
    if (e.body.length > INFO_CARD_LIMITS.body) out.push(t('Keep the welcome text under {body} characters.', { body: INFO_CARD_LIMITS.body }));
    if (e.start.length > START_MAX) out.push(t('Pick at most {START_MAX} channels.', { START_MAX }));
    if (!hasChannel) out.push(t('This server needs a text channel to hold the welcome card.'));
    return out;
}

/** True when saving would change nothing members see. */
export function guideEditUnchanged(a: GuideEdit, b: GuideEdit): boolean {
    return a.title.trim() === b.title.trim() && a.body === b.body && a.start.length === b.start.length && a.start.every((id, i) => id.toLowerCase() === b.start[i]?.toLowerCase());
}

export interface GuideCardContent { client_msg_id: string; type: 'card'; card: InfoCard; fallback_text: string; guide: { start: string[] } }

/**
 * The new welcome-card message. Everything the old card had that the guide editor does not show (accent colour, picture, buttons, look) is
 * carried over untouched, so editing the words never drops a role-menu button or a picture. Only the title, text and start list change.
 */
export function guideCardContent(prevContent: unknown, e: GuideEdit, clientMsgId: string = crypto.randomUUID()): GuideCardContent {
    const prev = prevContent ? planCard(prevContent) : null;
    const base: InfoCard = prev?.kind === 'card' ? { ...prev.card } : { title: '', body: '' };
    const card: InfoCard = { ...base, title: e.title.trim(), body: e.body };
    const problem = infoCardProblem(card, fallbackText(card));
    if (problem) throw new Error(`That welcome card is not valid: ${problem}.`);
    return { client_msg_id: clientMsgId, type: 'card', card, fallback_text: fallbackText(card), guide: { start: e.start.filter(id => UUID.test(id)).slice(0, START_MAX) } };
}

/** The new card keeps the old picture: its attachment is listed when pinning so the server saves it with the new message. */
export const guideCardAttachmentIds = (c: GuideCardContent): string[] => (c.card.image?.attachment_id ? [c.card.image.attachment_id] : []);

// ------------------------------------------------------------------ on / off (owner 2026-12-06, "server guide should be optional")

/** Is the guide on for this server? Only an explicit `false` turns it off: an older API sends nothing, which means on. */
export const guideIsOn = (server: { guide_enabled?: boolean | null }): boolean => server.guide_enabled !== false;

/**
 * Should the server menu offer "Server guide" to this person? Everyone while it is on; while it is off only people who can edit it
 * (Manage Server / Administrator), so they can reach the switch to turn it back on. UX only: an off guide is not a secret (the rules
 * gate still opens it at the rules), it is just not advertised.
 */
export const guideInMenu = (server: { guide_enabled?: boolean | null }, canEdit: boolean): boolean => guideIsOn(server) || canEdit;
