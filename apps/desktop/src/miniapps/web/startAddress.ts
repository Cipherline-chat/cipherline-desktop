/**
 * What an address may carry that its owner would not hand to everybody (contract §27). Shown by Cipherline before an app
 * gets an address a manager chose as a new starting page. Guesses, worded as guesses: the whole address is on screen.
 */
export interface Picked {
    url: string;
    /** Somebody pressed a link to get here (or it is where the page was opened). */
    link: boolean;
    /** Something was typed in this view. */
    typed: boolean;
}
export type AddressWarning = 'typed' | 'script' | 'query' | 'code';

/** A long run of mixed letters and digits, as session ids and tokens look. */
const looksLikeCode = (part: string): boolean => part.length >= 20 && /[0-9]/.test(part) && /[A-Za-z]/.test(part) && !/^[a-z]+(?:[-_.][a-z0-9]+)+$/.test(part);

export function addressWarnings(p: Picked): AddressWarning[] {
    const out: AddressWarning[] = [];
    let u: URL;
    try { u = new URL(p.url); } catch { return ['script']; }
    if (p.typed) out.push('typed');
    if (!p.link) out.push('script');
    if (u.search || u.hash) out.push('query');
    if (u.pathname.split(/[/;=]/).some(looksLikeCode)) out.push('code');
    return out;
}

/** The address without what follows `?` or `#`, or null when there is nothing to take off. */
export function withoutExtras(url: string): string | null {
    try { const u = new URL(url); if (!u.search && !u.hash) return null; u.search = ''; u.hash = ''; return u.href; } catch { return null; }
}
