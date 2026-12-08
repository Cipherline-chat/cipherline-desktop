/**
 * Language loading and the saved preference.
 *
 * The preference is the device-global secureLocalStore key `cipherline_language`
 * ("system" or a language code) — encrypted at rest like every other setting,
 * and device-global (not per account) so the sign-in screen is already in the
 * chosen language. Catalogs are split into one lazy chunk per language; only
 * the active one is ever fetched.
 */
import { secureLocalStore } from '../utils/secureLocalStore';
import { getLocale, PSEUDO_LOCALE, setActiveCatalog, type Catalog } from './core';
import { detectSystemLanguage, findLanguage, SOURCE_LANGUAGE } from './languages';

export const LANGUAGE_PREF_KEY = 'cipherline_language';
export const SYSTEM_LANGUAGE = 'system';

const loaders = import.meta.glob<Catalog>('./locales/*.json', { import: 'default' });

/** Is the layout-test pseudo-locale offered in the picker? Dev builds only. */
export const PSEUDO_AVAILABLE: boolean = Boolean(import.meta.env?.DEV) || import.meta.env?.VITE_I18N_PSEUDO === '1';

export function systemLanguage(): string {
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const prefs = nav?.languages?.length ? nav.languages : nav?.language ? [nav.language] : [];
    return detectSystemLanguage(prefs);
}

/** The stored choice: "system", a language code, or the pseudo-locale. */
export function getLanguagePreference(): string {
    const v = secureLocalStore.getItem(LANGUAGE_PREF_KEY);
    if (!v || v === SYSTEM_LANGUAGE) return SYSTEM_LANGUAGE;
    if (v === PSEUDO_LOCALE) return PSEUDO_AVAILABLE ? v : SYSTEM_LANGUAGE;
    return findLanguage(v) ? findLanguage(v)!.code : SYSTEM_LANGUAGE;
}

export function resolveLanguage(pref: string): string {
    if (pref === PSEUDO_LOCALE && PSEUDO_AVAILABLE) return PSEUDO_LOCALE;
    if (pref === SYSTEM_LANGUAGE) return systemLanguage();
    return findLanguage(pref)?.code ?? SOURCE_LANGUAGE;
}

async function loadCatalog(code: string): Promise<Catalog | null> {
    if (code === SOURCE_LANGUAGE || code === PSEUDO_LOCALE) return null;
    const load = loaders[`./locales/${code}.json`];
    if (!load) return null;
    try {
        // Boot awaits this: a chunk that never arrives must not hold the window blank.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 4000); });
        const cat = await Promise.race([load(), timeout]);
        if (timer) clearTimeout(timer);
        if (!cat) console.error(`[i18n] ${code} did not load in time — English for now`);
        return cat;
    } catch (e) {
        // A chunk that fails to load leaves the app in English rather than broken.
        console.error(`[i18n] could not load ${code}`, e);
        return null;
    }
}

let applying = 0;

/** Load and install a language (no persistence). Last call wins. */
export async function applyLanguage(code: string): Promise<void> {
    const ticket = ++applying;
    const catalog = await loadCatalog(code);
    if (ticket !== applying) return;
    const info = findLanguage(code);
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    if (root) {
        root.lang = code === PSEUDO_LOCALE ? 'en' : code;
        root.dir = info?.dir ?? 'ltr';
        root.dataset.locale = code;
    }
    setActiveCatalog(catalog ? code : code === PSEUDO_LOCALE ? PSEUDO_LOCALE : SOURCE_LANGUAGE, catalog);
    // Cipherline Next: the host's own words (tray menu, native confirm dialogs, toast buttons)
    // follow. Only the code crosses; the host has its own compiled-in text (host_i18n.rs).
    try { void window.electronAPI?.i18nSetLanguage?.(code)?.catch?.(() => {}); } catch { /* not Next */ }
}

/** Save a choice from Settings and switch to it live. */
export async function setLanguagePreference(pref: string): Promise<void> {
    secureLocalStore.setItem(LANGUAGE_PREF_KEY, pref);
    await applyLanguage(resolveLanguage(pref));
}

/**
 * Boot: before the store is hydrated only the system language is known
 * (`early`); after hydration the saved choice applies. Both are awaited by
 * main.tsx before the screens they cover render.
 */
export function bootLanguageEarly(): Promise<void> {
    return applyLanguage(systemLanguage());
}

export async function bootLanguage(): Promise<void> {
    const code = resolveLanguage(getLanguagePreference());
    if (code !== getLocale()) await applyLanguage(code);
}
