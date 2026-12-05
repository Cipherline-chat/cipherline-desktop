/**
 * The Server guide page's two choices, pure (no React, no I/O), unit-tested in serverGuideModel.test.ts:
 *   - WHICH pinned card is the server's welcome card, and
 *   - WHERE TO START: the channels the welcome card itself names ("Read #rules ... say hi in #introductions"), so the list is in the
 *     moderators' own words and never invented. With no names in the card, the channel new members land in (the server's system
 *     channel) stands in; with neither, the section is left out.
 */
import { planCard } from '../../messageCard/infoCardModel';
import type { InfoCardRef } from '../../../utils/infoCards';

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

/** The "Where to start" channels: those the welcome card names, matched to real text channels this member can see; else the system channel. */
export function startChannels(cardContent: unknown, channels: readonly GuideChannel[], systemChannelId: string | null | undefined): GuideChannel[] {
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
