/**
 * The app's languages. Decision record: docs/i18n.md ("Which languages").
 *
 * The list is the most-spoken languages among desktop chat users (Discord /
 * Steam language surveys and Windows display-language share), limited to
 * left-to-right scripts for now: Arabic, Hebrew and Persian need the whole
 * layout mirrored, which is its own project (docs/i18n.md, "Right-to-left").
 *
 * `native` is how the language names itself — that is what the picker shows,
 * so someone who cannot read the current language can still find their own.
 */
export interface LanguageInfo {
    /** BCP 47 tag; also the catalog file name (`locales/<code>.json`). */
    code: string;
    /** The language's own name for itself. */
    native: string;
    /** English name (search + the report). */
    english: string;
    dir: 'ltr' | 'rtl';
}

export const SOURCE_LANGUAGE = 'en';

export const LANGUAGES: readonly LanguageInfo[] = [
    { code: 'en', native: 'English', english: 'English', dir: 'ltr' },
    { code: 'es', native: 'Español', english: 'Spanish', dir: 'ltr' },
    { code: 'pt-BR', native: 'Português (Brasil)', english: 'Portuguese (Brazil)', dir: 'ltr' },
    { code: 'fr', native: 'Français', english: 'French', dir: 'ltr' },
    { code: 'de', native: 'Deutsch', english: 'German', dir: 'ltr' },
    { code: 'it', native: 'Italiano', english: 'Italian', dir: 'ltr' },
    { code: 'nl', native: 'Nederlands', english: 'Dutch', dir: 'ltr' },
    { code: 'pl', native: 'Polski', english: 'Polish', dir: 'ltr' },
    { code: 'tr', native: 'Türkçe', english: 'Turkish', dir: 'ltr' },
    { code: 'id', native: 'Bahasa Indonesia', english: 'Indonesian', dir: 'ltr' },
    { code: 'vi', native: 'Tiếng Việt', english: 'Vietnamese', dir: 'ltr' },
    { code: 'ru', native: 'Русский', english: 'Russian', dir: 'ltr' },
    { code: 'uk', native: 'Українська', english: 'Ukrainian', dir: 'ltr' },
    { code: 'hi', native: 'हिन्दी', english: 'Hindi', dir: 'ltr' },
    { code: 'ja', native: '日本語', english: 'Japanese', dir: 'ltr' },
    { code: 'ko', native: '한국어', english: 'Korean', dir: 'ltr' },
    { code: 'zh-CN', native: '简体中文', english: 'Chinese (Simplified)', dir: 'ltr' },
    { code: 'zh-TW', native: '繁體中文', english: 'Chinese (Traditional)', dir: 'ltr' },
];

const BY_CODE = new Map(LANGUAGES.map(l => [l.code.toLowerCase(), l]));

export function findLanguage(code: string | null | undefined): LanguageInfo | undefined {
    return code ? BY_CODE.get(code.toLowerCase()) : undefined;
}

/**
 * Best supported language for one BCP 47 tag, or undefined.
 * Chinese goes by script, not region: Hong Kong, Macau and Taiwan read
 * Traditional; everywhere else (incl. Singapore) Simplified.
 */
export function matchLanguage(tag: string): LanguageInfo | undefined {
    const lower = tag.trim().replace(/_/g, '-').toLowerCase();
    if (!lower) return undefined;
    const exact = BY_CODE.get(lower);
    if (exact) return exact;
    const [lang, ...rest] = lower.split('-');
    if (lang === 'zh') {
        const traditional = rest.includes('hant') || rest.some(p => p === 'tw' || p === 'hk' || p === 'mo');
        return BY_CODE.get(traditional ? 'zh-tw' : 'zh-cn');
    }
    if (lang === 'pt') return BY_CODE.get('pt-br');
    // Norwegian/Danish/… have no entry; a base match only.
    return BY_CODE.get(lang);
}

/** First of the OS's preferred languages that the app has, else English. */
export function detectSystemLanguage(preferred: readonly string[]): string {
    for (const tag of preferred) {
        const hit = matchLanguage(tag);
        if (hit) return hit.code;
    }
    return SOURCE_LANGUAGE;
}
