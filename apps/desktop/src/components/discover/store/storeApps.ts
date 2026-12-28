/**
 * The Apps tab of Discover (docs/plans/apps-store.md 2.2, renders 01-02): pure helpers, so the rules are tested
 * without a DOM. The data is `GET /v1/miniapps/catalog` (only reviewed listings: v1 = Cipherline's own apps), plus
 * the store fields the API adds (slug, category, trust, ...). An older API without those fields still works: the
 * defaults below put every app under "More apps", made by Cipherline.
 */
import type { CatalogApp, CatalogEntry } from '../../../miniapps/api';
import type { Capability } from '../../../miniapps/contract';
import { capabilityRows } from '../../../miniapps/ui/consent';
import { t } from '../../../i18n';
import { toPicture, toScreenshots, type StorePicture, type StoreScreenshot } from './storePictures';

export const STORE_APP_CATEGORIES = ['games', 'watch', 'plan', 'voice', 'other'] as const;
export type StoreAppCategory = (typeof STORE_APP_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<StoreAppCategory, () => string> = {
    games: () => t('Games'),
    watch: () => t('Watch together'),
    plan: () => t('Plan and organize'),
    voice: () => t('Voice and calls'),
    other: () => t('More apps'),
};

export interface StoreApp {
    app_id: string;
    name: string;
    description: string;
    slug: string;
    category: StoreAppCategory;
    featured_rank: number | null;
    trust: 'by_cipherline' | 'reviewed';
    developer_name: string;
    age_rating: '0+' | '13+' | '18+';
    kind: 'on_device' | 'connected';
    shape: 'text' | 'full' | 'panel';
    domains: string[];
    platforms: string[];
    capabilities: Capability[];
    version: string;
    server_count_band: string;
    rating: { average: number; count: number } | null;
    entry: CatalogApp;
    banner: StorePicture | null;
    screenshots: StoreScreenshot[];
}

const isCategory = (v: unknown): v is StoreAppCategory => typeof v === 'string' && (STORE_APP_CATEGORIES as readonly string[]).includes(v);

/** A rating from the API, or null: only a real average (1 to 5) over at least one review counts. */
export function toRating(v: unknown): { average: number; count: number } | null {
    const r = v as { average?: unknown; count?: unknown } | null | undefined;
    if (!r || typeof r.average !== 'number' || typeof r.count !== 'number') return null;
    if (!Number.isFinite(r.average) || r.average < 1 || r.average > 5 || !Number.isInteger(r.count) || r.count < 1) return null;
    return { average: r.average, count: r.count };
}

/** One catalog entry → what the store shows. Defensive: unknown values become safe defaults. */
export function toStoreApp(a: CatalogApp): StoreApp {
    const e: CatalogEntry = a;
    return {
        app_id: a.app_id,
        name: a.manifest?.name || a.name,
        description: (e.description || a.manifest?.description || '').slice(0, 2000),
        slug: e.slug || a.app_id,
        category: isCategory(e.category) ? e.category : 'other',
        featured_rank: e.featured && typeof e.featured_rank === 'number' ? e.featured_rank : null,
        trust: e.trust === 'reviewed' ? 'reviewed' : 'by_cipherline',
        developer_name: e.developer_name || 'Cipherline',
        age_rating: e.age_rating === '0+' || e.age_rating === '18+' ? e.age_rating : (a.manifest?.age_rating ?? '13+'),
        kind: e.kind === 'connected' || a.manifest?.kind === 'connected' ? 'connected' : 'on_device',
        shape: e.shape === 'full' || e.shape === 'panel' || e.shape === 'text' ? e.shape : (a.manifest?.layouts?.[0] === 'right_panel' ? 'panel' : 'text'),
        domains: Array.isArray(e.domains) ? e.domains : (a.manifest?.domains ?? []),
        platforms: a.platforms ?? a.manifest?.platforms ?? [],
        capabilities: a.manifest?.capabilities ?? a.capabilities ?? [],
        version: a.version,
        server_count_band: e.server_count_band ?? '0',
        rating: toRating(e.rating),
        entry: a,
        banner: toPicture(e.banner),
        screenshots: toScreenshots(e.screenshots),
    };
}

/**
 * Which apps this person may see. 18+ apps are for adults only (bot rule reused, plan 2.2); an account that never
 * declared its age counts as under 18 until it does (under-18 flag contract). UX only: the API refuses the install.
 */
export function visibleApps(apps: StoreApp[], ageStatus: string | null | undefined): StoreApp[] {
    const adult = ageStatus === 'adult';
    return apps.filter((a) => adult || a.age_rating !== '18+');
}

/** Words that find an app although its name and description need not hold them (its former name, what it plays). */
const SEARCH_TERMS: Record<string, string> = { 'cl.boardnight': 'table flip, board night, board games, card games, chess, checkers', 'cl.partynight': 'party box, party night, party games, draw and guess, quiz, odd one out, who missed the word, speed quiz, vote and argue, funniest answer, fake headlines, title the doodle, funniest postcard, survival quiz, spot the fake actor', 'cl.wordnight': 'word noodle, word night, word games, word of the day, daily word, sudoku, letter rush' };

/** Search (name and description, any case), then category; featured first, then by name. */
export function filterStoreApps(apps: StoreApp[], q: string, category: StoreAppCategory | 'featured' | 'cipherline' | null): StoreApp[] {
    const needle = q.trim().toLocaleLowerCase();
    return apps
        .filter((a) => !needle || a.name.toLocaleLowerCase().includes(needle) || a.description.toLocaleLowerCase().includes(needle) || (SEARCH_TERMS[a.app_id] ?? '').includes(needle))
        .filter((a) => category === null || category === 'featured' ? true
            : category === 'cipherline' ? a.trust === 'by_cipherline'
            : a.category === category)
        .sort((x, y) => (x.featured_rank ?? 999) - (y.featured_rank ?? 999) || x.name.localeCompare(y.name));
}

/** The app in the Featured hero: the lowest featured rank, else nothing. */
export function heroApp(apps: StoreApp[]): StoreApp | null {
    return apps.filter((a) => a.featured_rank !== null).sort((x, y) => (x.featured_rank ?? 0) - (y.featured_rank ?? 0))[0] ?? null;
}

/** A card's line: the description's first paragraph (the app page shows the whole of it). */
export function summaryOf(description: string): string {
    return (description.split(/\n\s*\n/)[0] ?? '').replace(/\s+/g, ' ').trim();
}

/** Categories that hold at least one app, in the fixed order. */
export function usedCategories(apps: StoreApp[]): StoreAppCategory[] {
    const have = new Set(apps.map((a) => a.category));
    return STORE_APP_CATEGORIES.filter((c) => have.has(c));
}

/** "It can" rows on the app page (render 02): its own channel or panel first, the manifest's capabilities, its data. */
export function canRows(a: StoreApp): string[] {
    const rows = [a.shape === 'panel' ? t('Open as a panel next to the chat') : t('Draw its screen in its own channel')];
    for (const r of capabilityRows(a.capabilities, a.name)) rows.push(r.label);
    rows.push(t('Keep its data, sealed with the channel’s key'));
    return rows;
}

/** "It can never" rows. An on-device app also can never reach the internet; a connected app names its domains elsewhere. */
export function neverRows(a: StoreApp): string[] {
    const rows = [t('Read messages or calls'), t('See your keys or your account'), t('Know who you are in other servers')];
    if (a.kind === 'on_device') rows.push(t('Reach the internet'));
    return rows;
}

export const SHAPE_LABELS: Record<StoreApp['shape'], () => string> = {
    text: () => t('Its own channel'),
    full: () => t('Full screen with chat'),
    panel: () => t('A side panel'),
};

/** Same words as the bot store and the website: a band, never a raw count. Null for "0". */
export function bandText(band: string): string | null {
    switch (band) {
        case '1-10': return t('In a few servers');
        case '11-100': return t('In 10+ servers');
        case '101-1000': return t('In 100+ servers');
        case '1000+': return t('In 1,000+ servers');
        default: return null;
    }
}
