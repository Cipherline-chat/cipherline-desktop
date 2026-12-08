/**
 * The app's one translation layer.
 *
 *   t('Mute')                                         → "Stummschalten"
 *   t('{count, plural, one {# member} other {# members}}', { count })
 *   tx('Read our <link>privacy policy</link>', { link: c => <a …>{c}</a> })
 *
 * The English source text IS the message id (gettext / Lingui style): source
 * stays readable, and the catalog for a language maps English → translation
 * (`locales/<code>.json`). A missing or malformed translation falls back to
 * English, never to an error or a blank. Message syntax: ICU (see icu.ts).
 *
 * This module has no Electron, storage or catalog imports on purpose: the
 * website's build imports the `cl/` primitives, which call `t`, and there it
 * simply renders English. Loading and persistence live in `./load.ts`.
 *
 * Live switching: `setActiveCatalog` notifies subscribers; `useLocale()` at the
 * root re-renders the tree top-down (React re-renders every child whose element
 * was re-created), and the few memoised components subscribe themselves.
 * Strings captured into state before the switch keep their old language until
 * they are next set — acceptable for a setting changed once.
 */
import { createElement, Fragment, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { formatIcu, mapText, parseIcu, type IcuNode, type IcuValue } from './icu';

export type Catalog = Readonly<Record<string, string>>;

/** The pseudo-locale (accented, ~40-100% longer, bracketed) used to find layout overflow. */
export const PSEUDO_LOCALE = 'en-XA';

let activeLocale = 'en';
let activeCatalog: Catalog | null = null;
const compiled = new Map<string, IcuNode[]>();
const listeners = new Set<() => void>();
const warned = new Set<string>();

// Dev builds only (dead code in a release): a test driver can open ANY page — a component
// harness, not just the app — in a given language by defining `__CL_I18N__` before the page's
// scripts run (apps/desktop/harness/i18n-sweep.mjs). Saves wiring every harness by hand.
if (import.meta.env?.DEV) {
    const injected = (globalThis as { __CL_I18N__?: { locale: string; catalog: Catalog | null } }).__CL_I18N__;
    if (injected) {
        activeLocale = injected.locale;
        activeCatalog = injected.catalog;
        if (typeof document !== 'undefined') document.documentElement.lang = injected.locale === 'en-XA' ? 'en' : injected.locale;
    }
}

/** The active app language (BCP 47 code from languages.ts, or the pseudo-locale). */
export function getLocale(): string {
    return activeLocale;
}

/** The locale to hand to Intl APIs (the pseudo-locale formats like English). */
export function intlLocale(): string {
    return activeLocale === PSEUDO_LOCALE ? 'en' : activeLocale;
}

/** Install a language. `catalog` null = English source text. */
export function setActiveCatalog(locale: string, catalog: Catalog | null): void {
    if (locale === activeLocale && catalog === activeCatalog) return;
    activeLocale = locale;
    activeCatalog = catalog;
    compiled.clear();
    for (const l of [...listeners]) l();
}

export function subscribeLocale(fn: () => void): () => void {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

/** Subscribe a component to language changes (re-renders it and, top-down, its children). */
export function useLocale(): string {
    return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}

// ── Pseudo-localization ──────────────────────────────────────────────────────

const ACCENTS: Record<string, string> = {
    a: 'á', b: 'ƀ', c: 'ç', d: 'ď', e: 'é', f: 'ƒ', g: 'ğ', h: 'ĥ', i: 'í', j: 'ĵ', k: 'ķ', l: 'ľ', m: 'ḿ',
    n: 'ñ', o: 'ö', p: 'þ', q: 'ʠ', r: 'ř', s: 'š', t: 'ŧ', u: 'ü', v: 'ṽ', w: 'ŵ', x: 'ẋ', y: 'ý', z: 'ž',
    A: 'Å', B: 'Ɓ', C: 'Ç', D: 'Ď', E: 'É', F: 'Ƒ', G: 'Ğ', H: 'Ĥ', I: 'Î', J: 'Ĵ', K: 'Ķ', L: 'Ľ', M: 'Ṁ',
    N: 'Ñ', O: 'Ö', P: 'Þ', Q: 'Ǫ', R: 'Ř', S: 'Š', T: 'Ŧ', U: 'Ü', V: 'Ṽ', W: 'Ŵ', X: 'Ẍ', Y: 'Ý', Z: 'Ž',
};

/**
 * Accent every letter and stretch the text: short labels grow the most, as in
 * real translations ("Mute" → "Stummschalten"). The growth goes INSIDE words
 * (doubled vowels), so it also behaves like a long German/Finnish compound for
 * line breaking — a padded suffix after a space would wrap too easily.
 */
export function pseudoText(s: string, totalLen: number): string {
    const rate = totalLen <= 10 ? 0.8 : totalLen <= 20 ? 0.6 : 0.4;
    const letters = s.replace(/[^A-Za-z]/g, '').length;
    let extra = Math.ceil(letters * rate);
    let out = '';
    for (const ch of s) {
        out += ACCENTS[ch] ?? ch;
        if (extra > 0 && /[aeiouyAEIOUY]/.test(ch)) {
            const n = Math.min(extra, 2);
            out += (ACCENTS[ch] ?? ch).repeat(n);
            extra -= n;
        }
    }
    if (extra > 0 && letters > 0) out += '~'.repeat(extra);
    return out;
}

function pseudoNodes(nodes: IcuNode[], source: string): IcuNode[] {
    const len = source.length;
    return ['[', ...mapText(nodes, s => pseudoText(s, len)), ']'];
}

// ── Formatting ───────────────────────────────────────────────────────────────

function compile(source: string): IcuNode[] {
    let nodes = compiled.get(source);
    if (nodes) return nodes;
    const translated = activeCatalog?.[source];
    try {
        nodes = parseIcu(translated ?? source);
    } catch (e) {
        // A malformed translation must never break the UI: English it is.
        if (import.meta.env?.DEV && !warned.has(`syntax:${source}`)) {
            warned.add(`syntax:${source}`);
            console.warn('[i18n] bad message, using English:', e);
        }
        try { nodes = parseIcu(source); } catch { nodes = [source]; }
    }
    if (activeLocale === PSEUDO_LOCALE) nodes = pseudoNodes(nodes, source);
    compiled.set(source, nodes);
    return nodes;
}

function onMissing(source: string) {
    return (name: string) => {
        if (!import.meta.env?.DEV) return;
        const k = `missing:${source}:${name}`;
        if (warned.has(k)) return;
        warned.add(k);
        console.warn(`[i18n] no value for {${name}} in`, JSON.stringify(source));
    };
}

export type TValues = Record<string, IcuValue>;

/**
 * Translate a message to a plain string. The first argument must be a string
 * LITERAL (the extractor reads it from the source); use `tDynamic` for the rare
 * id that is computed. Rich tags (`<b>`) render as their text here.
 */
export function t(source: string, values?: TValues): string {
    const parts = formatIcu<never>(compile(source), { locale: intlLocale(), values, onMissing: onMissing(source) });
    return parts.length === 1 ? parts[0] : parts.join('');
}

/** `t` for a message id that is not a literal at the call site (it must still be extracted elsewhere). */
export function tDynamic(source: string, values?: TValues): string {
    return t(source, values);
}

/**
 * Mark a string for extraction without translating it yet (module-level
 * tables); translate it later with `tDynamic(value)`.
 */
export function msg(source: string): string {
    return source;
}

export type TagFn = (chunks: ReactNode) => ReactNode;
export type TxValues = Record<string, IcuValue | ReactNode>;

/**
 * Translate a message that contains markup or React values:
 *   tx('Signed in as <b>{name}</b>', { name }, { b: chunks => <strong>{chunks}</strong> })
 * `values` fill placeholders (strings, numbers, dates or React nodes); `tags`
 * render the message's tags. A tag without a handler renders its text.
 */
export function tx(source: string, values?: TxValues, tags?: Record<string, TagFn>): ReactElement | string {
    const handlers: Record<string, (children: Array<string | ReactNode>) => ReactNode> = {};
    if (tags) {
        for (const [k, fn] of Object.entries(tags)) {
            handlers[k] = (children) => fn(children.length === 0 ? null : children.length === 1 ? children[0] : createElement(Fragment, null, ...children));
        }
    }
    const parts = formatIcu<ReactNode>(compile(source), { locale: intlLocale(), values: values as Record<string, unknown>, tags: handlers, onMissing: onMissing(source) });
    if (parts.length === 1 && typeof parts[0] === 'string') return parts[0];
    if (parts.length === 0) return '';
    return createElement(Fragment, null, ...parts);
}
