/** Party Box's own tile glyph (cl.partynight): Blip popping out of a box. Filled, so it holds at 16 px; the eyes are holes. */
import React from 'react';

export const PartyBoxGlyph: React.FC<{ size?: number; 'aria-hidden'?: boolean }> = ({ size = 24, ...rest }) => (
    <svg width={size} height={size} viewBox="-8 -8 116 116" fill="currentColor" {...rest}>
        <path d="M50 -4l15 26q-15 7-30 0Z" />
        <path fillRule="evenodd" d="M50 20C70 20 80 38 80 56V66H20V56C20 38 30 20 50 20ZM32 44a7 7 0 1 0 14 0a7 7 0 1 0-14 0ZM54 44a7 7 0 1 0 14 0a7 7 0 1 0-14 0Z" />
        <path d="M12 68H88V94Q88 102 80 102H20Q12 102 12 94Z" />
        <path d="M12 68L-2 52M88 68L102 52" stroke="currentColor" strokeWidth="10" strokeLinecap="round" />
    </svg>
);
