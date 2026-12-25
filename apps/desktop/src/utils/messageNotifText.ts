/**
 * Which direct and group messages count as unread and notify, and the one line said for a card.
 *
 * An app card (`miniapp_card`) is how somebody is invited to a game or a watch party, so it has to reach people like
 * any other message. It was missing here once: an invite in a DM arrived without a badge and without a sound.
 */
import { cardPreviewText } from '../components/messageCard/cardPreviewText';

export const DM_NOTIFY_TYPES: ReadonlySet<string> = new Set([
    'text', 'attachment', 'server_invite', 'safety_number', 'klipy_gif', 'pro_gift', 'card', 'miniapp_card',
]);

const MAX = 200;

/** "Chess with alicia: One seat is free" for an app's card, the title and first words for a bot's card, null for the rest. */
export function cardNotifText(content: unknown): string | null {
    const c = content as { type?: unknown; title?: unknown; body?: unknown } | null | undefined;
    if (c?.type === 'card') return cardPreviewText(content) || null;
    if (c?.type !== 'miniapp_card' || typeof c.title !== 'string') return null;
    const body = typeof c.body === 'string' ? c.body : '';
    const flat = (body.trim() ? `${c.title}: ${body}` : c.title).replace(/\s+/g, ' ').trim();
    return flat.length > MAX ? `${flat.slice(0, MAX - 1)}…` : flat;
}
