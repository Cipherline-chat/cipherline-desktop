/** Table Flip's own tile glyph (cl.boardnight): a table going over and one die. Filled, not stroked, so it holds at 16 px. */
import React from 'react';

export const TableFlipGlyph: React.FC<{ size?: number; 'aria-hidden'?: boolean }> = ({ size = 24, ...rest }) => (
    <svg width={size} height={size} viewBox="-8 -5 120 120" fill="currentColor" {...rest}>
        <g transform="rotate(-22 50 64)">
            <rect x="0" y="46" width="100" height="21" rx="6" />
            <rect x="10" y="55" width="16" height="46" rx="5" />
            <rect x="74" y="55" width="16" height="46" rx="5" />
        </g>
        <rect x="4" y="-2" width="30" height="30" rx="3" transform="rotate(12 19 13)" />
    </svg>
);
