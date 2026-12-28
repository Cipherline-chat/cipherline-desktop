/** The big cut gem of the Ultra celebration: nine facets in Ultra's violet, pink and cyan. */
import React from 'react';

const FACETS: ReadonlyArray<readonly [string, string, string]> = [
    // crown, left to right
    ['10,70 60,20 58,70', '#A78BFA', '#7C3AED'],
    ['60,20 100,20 58,70', '#F5D0FE', '#C084FC'],
    ['58,70 100,20 142,70', '#FFFFFF', '#E9D5FF'],
    ['100,20 140,20 142,70', '#FBCFE8', '#EC4899'],
    ['140,20 190,70 142,70', '#F472B6', '#BE185D'],
    // pavilion
    ['10,70 58,70 100,172', '#7C3AED', '#4C1D95'],
    ['58,70 100,70 100,172', '#C4B5FD', '#8B5CF6'],
    ['100,70 142,70 100,172', '#67E8F9', '#0891B2'],
    ['142,70 190,70 100,172', '#DB2777', '#701A75'],
];

export const UltraGem: React.FC<{ className?: string }> = ({ className }) => (
    <svg viewBox="0 0 200 184" className={className} aria-hidden="true" focusable="false">
        {FACETS.map(([points, from, to], i) => (
            <React.Fragment key={points}>
                <linearGradient id={`ultra-facet-${i}`} x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor={from} />
                    <stop offset="1" stopColor={to} />
                </linearGradient>
                <polygon points={points} fill={`url(#ultra-facet-${i})`} stroke="#FFFFFF" strokeOpacity={0.55} strokeWidth={1} strokeLinejoin="round" />
            </React.Fragment>
        ))}
        <path className="ucel-glint" d="M72 34 76 46 88 50 76 54 72 66 68 54 56 50 68 46Z" fill="#FFFFFF" />
    </svg>
);
