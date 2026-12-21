/**
 * The app's own page, before the browser reads it (contract §4.2, security-review M4). The browser parses this text while the prelude is
 * still loading, so what NET_GUARD_JS refuses later is taken out here: frames, every `<link>` that asks for an early connection or is not
 * written plainly enough to be sure, and every `href` that is not a plain address inside the app. They become names that do nothing.
 *
 * Twin of apps/desktop-host/src/miniapps/frame.rs (`tame_html`) and the phones' frame.rs; all three read
 * packages/shared/miniapps/vectors/frame-html-v1.json in their tests.
 */
const WS = /[ \t\n\f\r]/;
const ALPHA = /[A-Za-z]/;
const run = (s: string, i: number, re: RegExp): number => { let n = i; while (n < s.length && re.test(s[n])) n++; return n; };

/** `i` = just after `<link`. Only names, `=` and simply quoted values up to the first `>`: a browser reads such a tag exactly as written. */
function plainLink(s: string, i: number): boolean {
    const from = i;
    for (;;) {
        const at = run(s, i, /[ \n\r\t]/);
        const spaced = at > i;
        i = at;
        if (s[i] === '>' || (s[i] === '/' && s[i + 1] === '>')) break;
        if (!spaced || i >= s.length || !ALPHA.test(s[i])) return false;
        i = run(s, i, /[A-Za-z0-9-]/);
        if (s[i] !== '=') continue;
        const q = s[++i];
        if (q !== '"' && q !== "'") return false;
        // eslint-disable-next-line no-control-regex
        i = run(s, i + 1, q === '"' ? /[^"&<>\x00-\x1f\x7f]/ : /[^'&<>\x00-\x1f\x7f]/);
        if (s[i] !== q) return false;
        i++;
    }
    const tag = s.slice(from, i).toLowerCase();
    return !tag.includes('dns-prefetch') && !tag.includes('preconnect');
}

/** `i` = just after `href`. */
function plainHref(s: string, i: number): boolean {
    i = run(s, i, WS);
    if (s[i] !== '=') return false;
    i = run(s, i + 1, WS);
    const q = s[i] === '"' || s[i] === "'" ? s[i] : '';
    if (q) i++;
    const end = run(s, i, /[A-Za-z0-9_\-./?=#%]/);
    if (s.startsWith('//', i)) return false;
    return q ? s[end] === q : end > i && end < s.length && (WS.test(s[end]) || s[end] === '>');
}

function tameHrefs(html: string): string {
    const re = /href/gi;
    let out = '', from = 0;
    for (let m = re.exec(html); m; m = re.exec(html)) {
        const at = m.index;
        if (at === 0 || !/[ \t\n\f\r"'/:]/.test(html[at - 1]) || plainHref(html, at + 4)) continue;
        out += html.slice(from, at) + 'data-';
        from = at;
    }
    return out + html.slice(from);
}

export function tameHtml(html: string): string {
    let out = '', from = 0;
    for (let lt = html.indexOf('<'); lt >= 0; lt = html.indexOf('<', lt + 1)) {
        const at = lt + 1, end = run(html, at, ALPHA);
        if (end >= html.length || !/[ \t\n\f\r/>]/.test(html[end])) continue;
        const tag = html.slice(at, end).toLowerCase();
        if (tag !== 'iframe' && tag !== 'frame' && tag !== 'fencedframe' && !(tag === 'link' && !plainLink(html, end))) continue;
        out += html.slice(from, at) + 'x-';
        from = at;
    }
    return tameHrefs(out + html.slice(from));
}
