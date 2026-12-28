/** Ultra's own mark, everywhere Ultra has an icon: a cut gem. Drawn in currentColor so it sits on any surface. */
import React from 'react';

export const UltraIcon: React.FC<{ size?: number; className?: string }> = ({ size = 16, className }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor"
        strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" aria-hidden="true" focusable="false">
        <path d="M6 4h12l4 5.5L12 20 2 9.5Z" />
        <path d="M2 9.5h20M8.5 9.5 12 20l3.5-10.5L13 4M8.5 9.5 11 4" strokeWidth={1.4} />
    </svg>
);
