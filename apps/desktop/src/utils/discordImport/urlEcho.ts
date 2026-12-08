/**
 * Imported Discord messages: a link preview with nothing but its URL (2026-12-05).
 *
 * Discord sends a Tenor / Giphy GIF as a `gifv` embed with no title, no
 * description, only `url`. The importer's link-preview pass takes link /
 * article / video only, so the gifv fell through to the quoted-text fallback,
 * which writes a bare URL as `> https://tenor.com/view/...`. The message then
 * read "link, then the same link quoted", and since it was no longer one bare
 * link, ChatPane never hid the text under the GIF it drew
 * (formatting/bareMediaLink.ts). Owner: "should just show the image".
 *
 * - `isUrlOnlyEchoEmbed`: the importer skips such an embed when the link is
 *   already in the message's words (the reader draws the link itself).
 * - `stripImportUrlEcho`: rows imported BEFORE that fix carry the quote inside
 *   their encrypted text, so the reader drops it at display time. A quote run
 *   is removed only when EVERY line of it is a bare URL that is also in the
 *   words; a real preview (title, description, fields) is never touched.
 * Pure.
 */
import { embedUrlsOf } from '../formatting/plainText';
import { matchTextUrl } from './history/linkEmbeds';

const QUOTED_URL_RE = /^>\s?(https?:\/\/\S+)\s*$/;

interface EchoEmbed { title: string | null; description: string | null; url: string | null; fields: ReadonlyArray<unknown>; author: string | null; footer: string | null }

/** An embed that would be quoted as nothing but its URL, a URL already in `words`. */
export function isUrlOnlyEchoEmbed(e: EchoEmbed, words: string): boolean {
    if (!e.url || e.title || e.description || e.author || e.footer || e.fields.length) return false;
    return matchTextUrl(e.url, embedUrlsOf(words)) !== null;
}

/** The text without quote runs that only repeat links already in the words. */
export function stripImportUrlEcho(text: string): string {
    if (typeof text !== 'string' || !text.includes('\n>')) return text;
    const lines = text.split('\n');
    const words = lines.filter((l) => !l.startsWith('>')).join('\n');
    const wordUrls = embedUrlsOf(words);
    if (wordUrls.length === 0) return text;
    const keep: string[] = [];
    let i = 0;
    while (i < lines.length) {
        if (!lines[i].startsWith('>')) { keep.push(lines[i]); i++; continue; }
        let j = i;
        while (j < lines.length && lines[j].startsWith('>')) j++;
        const run = lines.slice(i, j);
        const echo = run.every((l) => {
            const m = QUOTED_URL_RE.exec(l);
            return !!m && matchTextUrl(m[1], wordUrls) !== null;
        });
        if (!echo) keep.push(...run);
        i = j;
    }
    const out = keep.join('\n').replace(/\n+$/, '');
    return out.trim() === '' ? text : out;
}
