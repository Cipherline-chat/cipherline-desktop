/**
 * Text from an app that may hold server emojis, as chat writes them: `<:name:id>` (contract §21). One rule for both
 * sides: whoever can draw pictures splits the text and draws them; whoever can only write text says `:name:`.
 *
 * A host that draws these in the places it draws itself (cards, the title bar, toasts, notices) says `emoji.text` in
 * `features`. Without it an app writes `plainEmojiText(…)` before it hands text to the host.
 */
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const TOKEN = `<:([A-Za-z0-9_+-]{1,64}):(${UUID})>`;

export const EMOJI_TEXT_FEATURE = 'emoji.text';

export type EmojiTextPart = { text: string } | { name: string; id: string; token: string };

/** The text and the server emojis in it, in order. Anything that is not exactly a token stays text. */
export function splitEmojiText(s: string): EmojiTextPart[] {
    const out: EmojiTextPart[] = [];
    let at = 0;
    for (const m of s.matchAll(new RegExp(TOKEN, 'g'))) {
        if (m.index > at) out.push({ text: s.slice(at, m.index) });
        out.push({ name: m[1], id: m[2], token: m[0] });
        at = m.index + m[0].length;
    }
    if (at < s.length) out.push({ text: s.slice(at) });
    return out;
}

export const hasServerEmoji = (s: string): boolean => new RegExp(TOKEN).test(s);

/** For places that cannot hold a picture (notifications, labels read aloud, older apps). */
export const plainEmojiText = (s: string): string => s.replace(new RegExp(TOKEN, 'g'), ':$1:');

/** At most `max` characters, never ending in half a token or half a character. */
export function clipEmojiText(s: string, max: number): string {
    let out = '';
    for (const p of splitEmojiText(s)) {
        if ('token' in p) {
            if (out.length + p.token.length > max) break;
            out += p.token;
            continue;
        }
        for (const ch of p.text) {
            if (out.length + ch.length > max) return out;
            out += ch;
        }
    }
    return out;
}

/** `s` cut so that what it says in plain text is at most `max` long; an emoji is kept whole or left out. */
export function cutShownEmojiText(s: string, max: number): string {
    let out = '';
    let left = max;
    for (const p of splitEmojiText(s)) {
        if ('token' in p) {
            left -= plainEmojiText(p.token).length;
            if (left < 0) break;
            out += p.token;
            continue;
        }
        for (const ch of p.text) {
            left -= ch.length;
            if (left < 0) return out;
            out += ch;
        }
    }
    return out;
}
