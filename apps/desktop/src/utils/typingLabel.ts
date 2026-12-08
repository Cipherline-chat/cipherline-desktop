/**
 * The "who is typing" line above the composer. Structural only: it is handed
 * display names and counts, never anything anyone has written.
 *
 *   1 name          "Ada is typing…"
 *   2 names         "Ada and Bo are typing…"
 *   3 names         "Ada, Bo, and Cy are typing…"
 *   4 to 7          "Several people are typing…"
 *   8 or more       "Everyone is typing. Brace yourself."
 *   everyone        the same, when 4 or more are typing and that is every other
 *                   member of a small channel (`othersCount`): a room of five
 *                   with four of them typing really is everyone.
 */

/** This many typing at once, or more, is "everyone" whatever the room size. */
import { msg, t, tDynamic } from '../i18n';
export const EVERYONE_TYPING_AT = 8;
/** Four and over stop being listed by name. */
export const SEVERAL_TYPING_AT = 4;

export const TYPING_SEVERAL = msg('Several people are typing…');
export const TYPING_EVERYONE = msg('Everyone is typing. Brace yourself.');

/**
 * @param names       display names of the people typing, in order
 * @param othersCount how many OTHER members the conversation has, when known
 *                    (viewer excluded); omit when it is not known cheaply
 */
export function typingLabel(names: readonly string[], othersCount?: number): string {
    const n = names.length;
    if (n === 0) return '';
    const everyone = n >= EVERYONE_TYPING_AT
        || (n >= SEVERAL_TYPING_AT && othersCount !== undefined && othersCount > 0 && n >= othersCount);
    if (everyone) return tDynamic(TYPING_EVERYONE);
    if (n >= SEVERAL_TYPING_AT) return tDynamic(TYPING_SEVERAL);
    if (n === 3) return t('{name1}, {name2}, and {name3} are typing…', { name1: names[0], name2: names[1], name3: names[2] });
    if (n === 2) return t('{name1} and {name2} are typing…', { name1: names[0], name2: names[1] });
    return t('{name1} is typing…', { name1: names[0] });
}
