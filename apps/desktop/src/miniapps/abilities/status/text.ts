/** §38: what an app may write under a member's name. Lengths are the contract's; here: no links, no markup, no hidden characters. */
import { Miniapps, isNameAllowed } from '@cipherline/shared';

const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
// An address with a scheme, "www.", or a bare domain with one of the endings people actually follow.
const LINK = /(?:\b[a-z][a-z0-9+.-]{1,30}:\/\/)|(?:\bwww\.)|(?:\b[a-z0-9-]{1,63}\.(?:com|net|org|gg|io|me|ly|xyz|app|dev|tv|co|uk|de|ru|cn|link|info|shop|online|site)\b)/i;
// Tags, Markdown links, emphasis / code / spoiler runs, and mentions.
const MARKUP = /[<>`]|\]\(|\*\*|__|~~|\|\||(?:^|\s)@(?:everyone|here)\b/i;

/** Null when the line may be shown; otherwise why not, for the app's developer. */
export function lineProblem(text: string): string | null {
    if (!text.trim()) return 'the text is empty';
    if (text.length > Miniapps.StatusLimits.STATUS_TEXT_MAX) return 'the text is too long';
    if (HIDDEN.test(text)) return 'the text has characters that cannot be used';
    if (LINK.test(text)) return 'no links in a status';
    if (MARKUP.test(text)) return 'plain text only in a status';
    if (!isNameAllowed(text)) return 'the text has words Cipherline does not show';
    return null;
}
