/**
 * Mentions in app text (contract §9.6). An app that holds the `mentions` capability may put channel and member
 * mentions inside any text it stores (a Calendar event's location, say). The text carries only ids, as tokens:
 *
 *   <#CHANNEL_ID>   a channel of this server  (CHANNEL_ID is the channel's uuid)
 *   <@APP_USER_ID>  a member, by the per-app id the app already sees (`members.get`)
 *
 * The HOST turns tokens into names on the viewer's own device (`mentions.resolve`), and only for what that viewer may
 * see: a channel they cannot view, a deleted one, or a person who cannot view the app channel all come back as the
 * same neutral "unavailable" answer. The app never receives a channel list or the roster; it gets ids the member
 * picked in a host-drawn dialog (`mentions.pick`) and labels for ids it already holds.
 */
import { APP_USER_ID_RE } from './ids';

const CHANNEL_ID = '[0-9a-fA-F-]{36}';
const USER_ID = '[a-z2-7]{26}';
/** One whole token. */
export const MENTION_TOKEN_EXACT_RE = new RegExp(`^(?:<#${CHANNEL_ID}>|<@${USER_ID}>)$`);
/** Every token inside a longer text (global; build with `new RegExp(source, 'g')` per use, or use `splitMentions`). */
export const MENTION_TOKEN_SOURCE = `<#${CHANNEL_ID}>|<@${USER_ID}>`;
/** The most tokens one text may carry through the host (longer runs are shown as plain text). */
export const MAX_MENTIONS_PER_TEXT = 20;

export type MentionKind = 'channel' | 'member';

export const channelToken = (channelId: string): string => `<#${channelId.toLowerCase()}>`;
export const memberToken = (appUserId: string): string => `<@${appUserId}>`;

export function mentionKindOf(token: string): MentionKind | null {
    if (!MENTION_TOKEN_EXACT_RE.test(token)) return null;
    return token[1] === '#' ? 'channel' : 'member';
}
/** The id inside a well-formed token, or null. */
export function mentionIdOf(token: string): string | null {
    const kind = mentionKindOf(token);
    if (!kind) return null;
    const id = token.slice(2, -1);
    return kind === 'member' && !APP_USER_ID_RE.test(id) ? null : kind === 'channel' ? id.toLowerCase() : id;
}

export type MentionSegment = { text: string } | { token: string; kind: MentionKind; id: string };

/** Splits `text` into plain runs and tokens, left to right. Tokens past MAX_MENTIONS_PER_TEXT stay plain text. */
export function splitMentions(text: string): MentionSegment[] {
    const out: MentionSegment[] = [];
    if (typeof text !== 'string' || !text) return out;
    const re = new RegExp(MENTION_TOKEN_SOURCE, 'g');
    let last = 0;
    let n = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
        if (n >= MAX_MENTIONS_PER_TEXT) break;
        const id = mentionIdOf(m[0]);
        if (!id) continue;
        if (m.index > last) out.push({ text: text.slice(last, m.index) });
        out.push({ token: m[0], kind: mentionKindOf(m[0]) as MentionKind, id });
        last = m.index + m[0].length;
        n++;
    }
    if (last < text.length) out.push({ text: text.slice(last) });
    return out;
}

/** The distinct tokens in `text`, in order of first appearance. */
export function mentionTokensIn(text: string): string[] {
    const seen = new Set<string>();
    for (const seg of splitMentions(text)) if ('token' in seg) seen.add(seg.token);
    return [...seen];
}

/** `text` with every token replaced by `label(token)` (for plain-text surfaces such as a toast). */
export function mentionsToPlain(text: string, label: (token: string) => string): string {
    return splitMentions(text).map((seg) => ('token' in seg ? label(seg.token) : seg.text)).join('');
}
