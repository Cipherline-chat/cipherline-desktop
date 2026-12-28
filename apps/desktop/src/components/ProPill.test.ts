import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProPill } from './ProPill';
import { readEn } from '../test-support/enSource';

// .ts (not .tsx): vitest here only collects *.test.ts, so no JSX.
const h = React.createElement;
const html = (props: React.ComponentProps<typeof ProPill>) => renderToStaticMarkup(h(ProPill, props));

/** "YYYY-MM" for `n` calendar months before now (UTC, as the server cuts it). */
function monthsAgo(n: number): string {
    const d = new Date();
    const total = d.getUTCFullYear() * 12 + d.getUTCMonth() - n;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

describe('ProPill', () => {
    it('with pro_since: a focusable, named badge carrying the "member since" text', () => {
        const out = html({ proSince: monthsAgo(7) });
        expect(out).toContain('data-testid="pro-pill"');
        expect(out).toContain('tabindex="0"');
        expect(out).toContain('role="img"');
        expect(out).toMatch(/aria-label="Pro member since [A-Z][a-z]+ \d{4} [^"]*7 months"/);
        expect(out).toContain('Pro</span>'); // the visible label is unchanged
    });

    it('a brand-new member reads "less than a month"', () => {
        expect(html({ proSince: monthsAgo(0) })).toContain('less than a month');
    });

    it('a 13-month member reads "1 year, 1 month"', () => {
        expect(html({ proSince: monthsAgo(13) })).toContain('1 year, 1 month');
    });

    it("CONTROL - without pro_since (older server / null / malformed): today's pill, no tab stop, no tooltip wiring", () => {
        for (const proSince of [undefined, null, '', 'nonsense', '2026-03-17']) {
            const out = html({ proSince });
            expect(out).not.toContain('data-testid="pro-pill"');
            expect(out).not.toContain('tabindex');
            expect(out).not.toContain('aria-label');
            expect(out).toContain('rolet gold');
            expect(out).toContain('Pro');
        }
    });

    it('the pill itself is the same gold role chip in both modes', () => {
        expect(html({ proSince: monthsAgo(3) })).toContain('rolet gold');
    });
});

describe('every place the Pro badge renders goes through ProPill', () => {
    const read = (rel: string) => readEn(new URL(rel, import.meta.url));

    it('ProfileCardNameRow (profile card for others, and your own card) passes proSince through', () => {
        const src = read('./ProfileCardParts.tsx');
        expect(src).toMatch(/<ProPill proSince=\{proSince\} \/>/);
        expect(src).not.toMatch(/variant="gold"/); // no second, tip-less Pro pill left behind
    });

    it('ProfileModal feeds the API field to the card, whose Pro medallion carries the same "member since" tip', () => {
        expect(read('./profile/buildProfileCardData.ts')).toMatch(/proSince: profile\.pro_since/);
        expect(read('./ProfileModal.tsx')).toContain('buildProfileCardData(profile');
        expect(read('./profile/ProfilePopoutCard.tsx')).toMatch(/proSince=\{data\.proSince\}/);
        expect(read('./profile/ProfileFullView.tsx')).toMatch(/proSince=\{data\.proSince\}/);
        const badges = read('./ProfileBadgeRow.tsx');
        expect(badges).toMatch(/formatProSinceTooltip\(proSince\)/);
        expect(badges).toContain('testId="pro-badge"');
    });

    it('Settings > Profile no longer puts a Pro pill next to the Username label (owner 2026-11-16), and draws no tip-less gold pill', () => {
        const src = read('./settings/panes/ProfilePane.tsx');
        expect(src).not.toMatch(/<ProPill/);
        expect(src).not.toMatch(/import \{ ProPill \}/);
        expect(src).toContain('label="Username"');
        expect(src).not.toMatch(/variant="gold"/);
        // Your own card preview still gets the Pro state + "member since" date.
        expect(src).toMatch(/isPro, isUltra: subscription\.status\?\.plan_tier === 'plus', proSince: isPro \? proSince : null/);
    });

    it('the public-profile type carries the optional field', () => {
        expect(read('../utils/profileCache.ts')).toMatch(/pro_since\?: string \| null/);
    });
});
