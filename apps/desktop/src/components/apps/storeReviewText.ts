/** Words for store reviews (no React here, so the component file exports components only). */
import { StoreReviews } from '@cipherline/shared';
import { AppsApiError } from '../../utils/apps/appsApi';
import { t } from '../../i18n';

type Sort = StoreReviews.StoreReviewSort;
type List = StoreReviews.StoreReviewList;

export const SORT_LABELS: Record<Sort, () => string> = {
    newest: () => t('Newest'),
    helpful: () => t('Most helpful'),
    lowest: () => t('Lowest rated'),
    highest: () => t('Highest rated'),
};

export const REVIEW_REPORT_LABELS: Record<StoreReviews.StoreReviewReportReason, () => string> = {
    spam: () => t('Spam or an ad'),
    abuse: () => t('Hateful, harassing or abusive'),
    off_topic: () => t('Not about this bot or app'),
    personal_info: () => t('Shares someone’s personal details'),
    fake: () => t('Fake or paid review'),
    other: () => t('Something else'),
};

export function reviewErrText(e: unknown): string {
    if (e instanceof AppsApiError) {
        if (e.code === 'REVIEW_TEXT_NOT_ALLOWED') return t('Some words in your text are not allowed in public. Please change them.');
        if (e.code === 'REVIEW_BUSY') return t('Lots of people are reviewing this right now. Try again in a while.');
        if (e.code === 'REVIEW_NOT_ALLOWED') return t('You can’t review this yet.');
        if (e.code === 'RATE_LIMITED') return t('Slow down a little, then try again.');
        if (e.code === 'NOT_FOUND') return t('This is not in the store any more.');
        if (e.code === 'OFFLINE') return t('You are offline. Check your connection.');
        if (e.code === 'MIGRATION_PENDING' || e.code === 'UNAVAILABLE') return t('Reviews are not available yet.');
    }
    return t('That did not work. Try again.');
}

/** Why you can't write a review, as one sentence (null = you can). */
export function blockedText(c: List['can_review'], name: string, now = Date.now()): string | null {
    if (c.ok) return null;
    switch (c.reason) {
        case 'own_listing': return t('You made {name}, so you can’t review it.', { name });
        case 'not_installed': return t('You can review {name} after it has been in one of your servers for a day.', { name });
        case 'too_soon': {
            const at = c.ready_at ? new Date(c.ready_at).getTime() : now;
            const hours = Math.max(1, Math.ceil((at - now) / 3_600_000));
            return t('You can review {name} in {hours, plural, one {# hour} other {# hours}}.', { name, hours });
        }
        case 'busy': return t('Lots of people are reviewing this right now. Try again in a while.');
        default: return null;
    }
}
