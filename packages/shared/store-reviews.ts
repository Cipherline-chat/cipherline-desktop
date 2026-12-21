/**
 * Cipherline Store reviews for bots and apps (docs/plans/apps-store.md section 5.3; API contract
 * docs/specs/store-reviews-api.md). One review per account per listing: 1-5 stars plus optional text.
 *
 * Reviews are PUBLIC content (the write screen says so): not end-to-end encrypted. A review shows the reviewer's
 * username, never which server they used the bot or app in. Review text is never sent to an AI service.
 */

/** What a review is about. `bot` = a bot directory listing (application id), `app` = a miniapp (app id). */
export const STORE_REVIEW_KINDS = ['bot', 'app'] as const;
export type StoreReviewKind = (typeof STORE_REVIEW_KINDS)[number];

export const STORE_REVIEW_SORTS = ['newest', 'helpful', 'lowest', 'highest'] as const;
export type StoreReviewSort = (typeof STORE_REVIEW_SORTS)[number];

export const STORE_REVIEW_REPORT_REASONS = ['spam', 'abuse', 'off_topic', 'personal_info', 'fake', 'other'] as const;
export type StoreReviewReportReason = (typeof STORE_REVIEW_REPORT_REASONS)[number];

export const STORE_REVIEW_LIMITS = {
    bodyMax: 1000,
    replyMax: 1000,
    reportNoteMax: 300,
    pageSize: 20,
    maxPages: 25,
    /** The bot or app must have been in one of your servers this long before you can review it. */
    installAgeHours: 24,
    /** New reviews one listing accepts per hour (brigade brake; edits do not count). */
    perListingPerHour: 60,
} as const;

/** Why the viewer can't write a review, or null when they can (`StoreReviewList.can_review`). */
export type StoreReviewBlock =
    /** Not in any server where it is installed. */
    | 'not_installed'
    /** Installed in your server for less than 24 hours. `ready_at` says when. */
    | 'too_soon'
    /** You (or your developer team) made it. */
    | 'own_listing'
    /** The listing is getting too many new reviews right now. */
    | 'busy';

export interface StoreReviewAuthor {
    user_id: string;
    username: string;
    /** The encrypted avatar attachment id (same field as everywhere else), or null. */
    avatar_url: string | null;
}

export interface StoreReviewReply {
    body: string;
    created_at: string;
    edited: boolean;
    /** The listing's public developer name (never the replying person's account). */
    developer_name: string;
}

export interface StoreReview {
    id: string;
    stars: 1 | 2 | 3 | 4 | 5;
    body: string | null;
    created_at: string;
    /** Set when the text or stars changed after posting. */
    edited_at: string | null;
    author: StoreReviewAuthor;
    helpful_count: number;
    /** The viewer marked it helpful. */
    helpful_by_me: boolean;
    mine: boolean;
    reply: StoreReviewReply | null;
}

export interface StoreReviewSummary {
    /** Mean of visible reviews, one decimal; null when there are none. */
    average: number | null;
    count: number;
    /** Counts for 1..5 stars, index 0 = one star. */
    histogram: [number, number, number, number, number];
}

/** `GET /v1/store-reviews/:kind/:id`. */
export interface StoreReviewList {
    /** false = the review tables are not set up yet (nothing to show, writes answer 503). */
    available: boolean;
    summary: StoreReviewSummary;
    items: StoreReview[];
    next_cursor: string | null;
    /** The viewer's own review (also inside `items` when it is on this page), or null. */
    mine: StoreReview | null;
    can_review: { ok: boolean; reason: StoreReviewBlock | null; ready_at: string | null };
    /** The viewer may post the developer reply on these reviews (owner or team admin/developer). */
    can_reply: boolean;
}

/** `PUT /v1/store-reviews/:kind/:id/mine`. */
export interface StoreReviewWrite {
    stars: number;
    body?: string | null;
}

export const STORE_REVIEW_ERROR_CODES = {
    NOT_ALLOWED: 'REVIEW_NOT_ALLOWED',
    TEXT_NOT_ALLOWED: 'REVIEW_TEXT_NOT_ALLOWED',
    ALREADY_REPORTED: 'REVIEW_ALREADY_REPORTED',
    NOT_DEVELOPER: 'REVIEW_NOT_DEVELOPER',
    OWN_REVIEW: 'REVIEW_OWN',
} as const;

/** Rating summary on a store card (`BotDirectoryCard.rating`). Omitted when there are no reviews. */
export interface StoreRatingBadge {
    average: number;
    count: number;
}

/** "4.3" with one decimal, or "No reviews". Shared so the website and the app write it the same way. */
export function formatAverage(avg: number | null | undefined): string {
    return typeof avg === 'number' && Number.isFinite(avg) ? avg.toFixed(1) : '';
}

/** Round half-stars down for drawing (4.3 -> 4 full, 4.5 -> 4 full + half). Returns full and half counts. */
export function starShape(avg: number): { full: number; half: boolean } {
    const clamped = Math.max(0, Math.min(5, avg));
    const full = Math.floor(clamped);
    return { full, half: clamped - full >= 0.5 };
}

/**
 * Normalise review text the same way on both sides: NFC, Windows line ends to \n, no control characters except
 * newline, at most two blank lines in a row, trimmed. Empty -> null. Never longer than `max` (the API refuses
 * longer input instead of cutting it).
 */
export function cleanReviewText(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null;
    const s = raw
        .normalize('NFC')
        .replace(/\r\n?/g, '\n')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0009\u000B-\u001F\u007F​-‏‪-‮⁠-⁤﻿]/g, '')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return s.length ? s : null;
}
