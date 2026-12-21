// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { StoreReviews } from '@cipherline/shared';
import { REVIEW_REPORT_LABELS, SORT_LABELS, blockedText } from './storeReviewText';

describe('store reviews helpers', () => {
    it('has a label for every sort and every report reason in the shared contract', () => {
        expect(Object.keys(SORT_LABELS).sort()).toEqual([...StoreReviews.STORE_REVIEW_SORTS].sort());
        expect(Object.keys(REVIEW_REPORT_LABELS).sort()).toEqual([...StoreReviews.STORE_REVIEW_REPORT_REASONS].sort());
    });
    it('says why you cannot review, and when you can', () => {
        const now = Date.parse('2026-12-13T12:00:00Z');
        expect(blockedText({ ok: true, reason: null, ready_at: null } as never, 'Ticketbot', now)).toBeNull();
        expect(blockedText({ ok: false, reason: 'own_listing', ready_at: null } as never, 'Ticketbot', now)).toContain('You made Ticketbot');
        expect(blockedText({ ok: false, reason: 'too_soon', ready_at: '2026-12-13T14:30:00Z' } as never, 'Ticketbot', now)).toContain('3 hours');
        expect(blockedText({ ok: false, reason: 'too_soon', ready_at: '2026-12-13T12:10:00Z' } as never, 'Ticketbot', now)).toContain('1 hour');
        expect(blockedText({ ok: false, reason: 'not_installed', ready_at: null } as never, 'Ticketbot', now)).toContain('for a day');
    });
    it('rounds the average to one place and draws half stars', () => {
        expect(StoreReviews.formatAverage(4.26)).toBe('4.3');
        expect(StoreReviews.starShape(3.5)).toEqual({ full: 3, half: true });
        expect(StoreReviews.starShape(4.3)).toEqual({ full: 4, half: false });
    });
});
