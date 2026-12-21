/**
 * Bot directory (docs/plans/bot-directory.md): labels and the plain-text description model. Pure, unit-tested.
 * The description is shown as text only: paragraphs and "- " bullet lines, never markdown, never clickable links.
 */
import { Bots } from '@cipherline/shared';
import { t } from '../../i18n';

export const CATEGORY_LABELS: Record<Bots.BotDirectoryCategory, () => string> = {
    moderation: () => t('Moderation'),
    utility: () => t('Utility'),
    fun: () => t('Fun'),
    games: () => t('Games'),
    music: () => t('Music'),
    social: () => t('Social'),
    productivity: () => t('Productivity'),
    community: () => t('Community'),
    developer: () => t('Developer tools'),
    education: () => t('Education'),
    art: () => t('Art & creativity'),
    news: () => t('News & feeds'),
};

export const categoryLabel = (c: string): string => (CATEGORY_LABELS as Record<string, (() => string) | undefined>)[c]?.() ?? c;

export const REPORT_REASON_LABELS: Record<Bots.BotDirectoryReportReason, () => string> = {
    scam: () => t('Scam or phishing'),
    spam: () => t('Spam'),
    unmarked_adult: () => t('Adult content not marked 18+'),
    harmful: () => t('Harmful or illegal'),
    impersonation: () => t('Pretends to be someone else'),
    broken: () => t('Does not work'),
    other: () => t('Something else'),
};

export const SORT_LABELS: Record<Bots.BotDirectorySort, () => string> = {
    popular: () => t('Popular'),
    new: () => t('New'),
    name: () => t('A-Z'),
};

/** "100+" → "In 100+ servers"; the band never says more than the server sent. */
export const bandLabel = (band: string): string => t('In {band} servers', { band });

export type DescriptionBlock = { kind: 'p'; text: string } | { kind: 'ul'; items: string[] };

/** Splits a plain-text description into paragraphs and bullet lists ("- " or "• " lines). */
export function describeBlocks(text: string): DescriptionBlock[] {
    const out: DescriptionBlock[] = [];
    let para: string[] = [];
    let list: string[] | null = null;
    const flushPara = () => { if (para.length) { out.push({ kind: 'p', text: para.join('\n') }); para = []; } };
    const flushList = () => { if (list?.length) out.push({ kind: 'ul', items: list }); list = null; };
    for (const raw of text.replace(/\r\n?/g, '\n').slice(0, Bots.BOT_DIRECTORY_LIMITS.descriptionMax).split('\n')) {
        const line = raw.trimEnd();
        const bullet = /^\s*[-•*]\s+(.+)$/.exec(line);
        if (bullet) { flushPara(); (list ??= []).push(bullet[1].trim()); continue; }
        if (!line.trim()) { flushPara(); flushList(); continue; }
        flushList();
        para.push(line.trim());
    }
    flushPara(); flushList();
    return out;
}

/** Language code → its name in the viewer's language, falling back to the code. */
export function languageName(code: string, locale?: string): string {
    try {
        const dn = new Intl.DisplayNames(locale ? [locale] : undefined, { type: 'language' });
        return dn.of(code) ?? code;
    } catch {
        return code;
    }
}
