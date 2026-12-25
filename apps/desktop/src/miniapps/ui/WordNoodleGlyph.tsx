/** Word Noodle's own tile glyph (cl.wordnight): a question mark whose dot is a bowl. Heavy shapes, so it holds at 16 px. */
import React from 'react';

export const WordNoodleGlyph: React.FC<{ size?: number; 'aria-hidden'?: boolean }> = ({ size = 24, ...rest }) => (
    <svg width={size} height={size} viewBox="-8 -8 116 116" fill="currentColor" {...rest}>
        <path d="M27 27C27-2 76-2 76 25C76 40 50 36 50 49" fill="none" stroke="currentColor" strokeWidth="17" strokeLinecap="round" />
        <path d="M4 68H96C96 88 76 104 50 104S4 88 4 68Z" />
    </svg>
);
