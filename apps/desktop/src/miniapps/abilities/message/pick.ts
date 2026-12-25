/** What of one message goes to an app (contract §40), and when nothing may. Pure, so it is tested on its own. */
import { Miniapps } from '@cipherline/shared';
import { t } from '../../../i18n';
import { toPlainText } from '../../../utils/messagePreviewText';

const L = Miniapps.MessageLimits;

/** The row of the chat feed, as far as this reads it. */
export interface ChatRow {
    id?: string;
    timestamp?: string | number;
    sender_user_id?: string | null;
    content?: {
        type?: string; text?: unknown; filename?: unknown; mime?: unknown; byte_size?: unknown; attachment_id?: unknown; title?: unknown;
    } | null;
}

const KINDS = new Set(['text', 'attachment', 'klipy_gif']);
/** Only what somebody wrote or sent. System lines, calls, cards, invites, gifts and undecryptable rows are never offered. */
export const canHandOver = (m: ChatRow): boolean => !!m.id && KINDS.has(m.content?.type ?? '');

export type Refusal = 'gone' | 'blocked' | 'unreadable';

/** `current` is the row as it is in the chat NOW (undefined: deleted), `expiresAt` its deletion time if it has one. */
export function refusalFor(current: ChatRow | undefined, x: { blocked: ReadonlySet<string>; expiresAt: number | null; now: number }): Refusal | null {
    if (!current) return 'gone';
    if (!canHandOver(current)) return 'unreadable';
    if (x.expiresAt !== null && x.expiresAt <= x.now) return 'gone';
    if (current.sender_user_id && x.blocked.has(current.sender_user_id)) return 'blocked';
    return null;
}

export function refusalWords(r: Refusal): string {
    if (r === 'gone') return t('That message is no longer here.');
    if (r === 'blocked') return t('You blocked the person who wrote this message.');
    return t('This device can\'t read that message.');
}

/** A cut that never ends between the halves of a surrogate pair. */
const clip = (s: string, max: number): string => {
    if (s.length <= max) return s;
    const c = s.charCodeAt(max - 1);
    return s.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max);
};

export interface AttachmentMeta { name: string; size: number; mime: string }

export function attachmentsOf(m: ChatRow): AttachmentMeta[] {
    const c = m.content;
    if (c?.type !== 'attachment' || typeof c.attachment_id !== 'string') return [];
    const name = typeof c.filename === 'string' && c.filename ? clip(c.filename, 255) : 'file';
    const size = typeof c.byte_size === 'number' && Number.isSafeInteger(c.byte_size) && c.byte_size >= 0 ? c.byte_size : 0;
    const mime = typeof c.mime === 'string' ? clip(c.mime, 127) : '';
    return [{ name, size, mime }];
}

/** The words as they read: no formatting marks, mentions and custom emoji as names, a spoiler as "[spoiler]". */
export function textOf(m: ChatRow): string {
    const c = m.content;
    if (c?.type === 'klipy_gif') return clip(typeof c.title === 'string' && c.title ? `GIF: ${c.title}` : 'GIF', L.MESSAGE_TEXT_MAX);
    return clip(toPlainText(c?.text, { max: L.MESSAGE_TEXT_MAX }), L.MESSAGE_TEXT_MAX);
}

export const timeOf = (m: ChatRow): number => {
    const ms = typeof m.timestamp === 'number' ? m.timestamp : Date.parse(m.timestamp ?? '');
    return Number.isFinite(ms) && ms >= 0 ? Math.floor(ms) : 0;
};
