import React from 'react';
import { isChristmas } from '../utils/christmasDay';

const BULBS = ['#FF4D4D', '#FFC94D', '#4ADE80', '#4FB6E8'];
/** One swag of the string is 160px wide; four bulbs hang on it. */
const SWAG: ReadonlyArray<readonly [number, number]> = [[20, 9], [60, 14], [100, 14], [140, 9]];

/**
 * A string of Christmas lights along the top of Home (24 to 26 December).
 * Decorative only: no pointer events, hidden from screen readers, and the
 * twinkle (opacity only) stops with the rest of Home's ambience and under
 * reduced motion (styles/home-deck.css).
 */
export const HolidayLights: React.FC<{ day?: Date }> = ({ day }) => {
    if (!isChristmas(day)) return null;
    return (
        <div className="hd-lights" aria-hidden="true" data-testid="holiday-lights">
            <svg width="100%" height="28">
                <defs>
                    <pattern id="hd-lights-wire" width="160" height="28" patternUnits="userSpaceOnUse">
                        <path d="M0 2 Q80 24 160 2" fill="none" stroke="rgb(var(--cl-faint-rgb) / .7)" strokeWidth="1.5" />
                    </pattern>
                </defs>
                <rect width="100%" height="28" fill="url(#hd-lights-wire)" />
                {Array.from({ length: 24 }, (_, swag) => SWAG.map(([x, y], i) => (
                    <g key={`${swag}-${i}`} transform={`translate(${swag * 160 + x} ${y})`}>
                        <rect x="-2" y="-1" width="4" height="4" rx="1" fill="#2F4A3A" />
                        <ellipse className="hd-bulb" style={{ animationDelay: `${-((swag + i) % 3) * 0.9}s` }} cy="7.5" rx="3.6" ry="5" fill={BULBS[(swag * 4 + i) % BULBS.length]} />
                    </g>
                )))}
            </svg>
        </div>
    );
};

export default HolidayLights;
