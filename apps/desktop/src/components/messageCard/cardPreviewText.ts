import { planCard } from './infoCardModel';

/**
 * One plain line for a `card` message in a notification, a reaction preview or a pinned list: the title and the start of the text when the card is
 * valid, its `fallback_text` when it is not (never the raw object). Whitespace collapsed, at most `max` characters.
 */
export function cardPreviewText(content: unknown, max = 200): string {
    const plan = planCard(content);
    const raw = plan.kind === 'card' ? (plan.card.body.trim() ? `${plan.card.title}: ${plan.card.body}` : plan.card.title) : plan.text;
    const flat = raw.replace(/\s+/g, ' ').trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
