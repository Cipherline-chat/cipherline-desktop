/**
 * Theme, safe areas and language. The colors are the computer's own theme data (src/theme/themes.ts) set as variables on <html>
 * (CSSOM, so the CSP needs no inline styles), with the phone's own tokens on top.
 */
import { DARK_THEME, LIGHT_THEME, themeCssVariables } from '../../src/theme/themes';
import { setActiveCatalog, type Catalog } from '../../src/i18n/core';
import { detectSystemLanguage } from '../../src/i18n/languages';
import type { StartPayload } from './startPayload';

/** "#25E0C8" → "37 224 200", for the `--x-rgb` twin the styles use with an alpha. */
export function rgbChannels(hex: string): string | null {
    const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}

let applied: string[] = [];

export function applyLook(p: Pick<StartPayload, 'theme' | 'tokens' | 'insets'>, root: HTMLElement = document.documentElement): void {
    const theme = p.theme === 'light' ? LIGHT_THEME : DARK_THEME;
    for (const key of applied) root.style.removeProperty(key);
    const vars: Record<string, string> = { ...themeCssVariables(theme) };
    for (const [k, v] of Object.entries(p.tokens)) {
        vars[k] = v;
        const rgb = rgbChannels(v);
        if (rgb) vars[`${k}-rgb`] = rgb;
    }
    for (const side of ['top', 'right', 'bottom', 'left'] as const) vars[`--ph-inset-${side}`] = `${p.insets[side]}px`;
    applied = Object.keys(vars);
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
    root.style.colorScheme = theme.scheme;
    root.setAttribute('data-theme', theme.id);
    root.setAttribute('data-scheme', theme.scheme);
}

declare global {
    interface Window { __clCatalog?: Catalog }
}

/** One `locales/<code>.js` next to the page (a classic script: the CSP has no network, and file pages cannot fetch). */
export async function loadLocale(tag: string): Promise<void> {
    const code = detectSystemLanguage([tag]);
    document.documentElement.lang = code;
    if (code === 'en') { setActiveCatalog('en', null); return; }
    const catalog = await new Promise<Catalog | null>(resolve => {
        const script = document.createElement('script');
        const done = (c: Catalog | null) => { clearTimeout(timer); script.remove(); resolve(c); };
        const timer = setTimeout(() => done(null), 3000);
        delete window.__clCatalog;
        script.onload = () => done(window.__clCatalog ?? null);
        script.onerror = () => done(null);
        script.src = `./locales/${code}.js`;
        document.head.appendChild(script);
    });
    setActiveCatalog(catalog ? code : 'en', catalog);
}
