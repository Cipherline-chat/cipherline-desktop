/* eslint-disable -- harness, not shipped */
import React from 'react';
/** Stand-in profile pictures for the design mockups: small drawn portraits, one per person, no network and no real people. */
export const AVATAR_LOAD_AHEAD = '0px';
const h = (s: string) => { let x = 2166136261; for (const c of s) x = Math.imul(x ^ c.charCodeAt(0), 16777619); return x >>> 0; };
const BG = ['#5B6EE1', '#2FA69A', '#E08A4B', '#C65D8A', '#6E9F4A', '#8A66C9', '#3E8FC4', '#C9A13B', '#A8505A', '#4C6A8C'];
const SKIN = ['#F2C9A5', '#E0A878', '#B97A4E', '#8A5636', '#F6D7BD', '#6B4029'];
const HAIR = ['#2A1D17', '#5A3A22', '#C98B3C', '#1B1F2E', '#8E3B2E', '#D8D3CB', '#6B4FA0', '#2F6F73'];
const SHIRT = ['#1F2A44', '#E9E4D8', '#D9534F', '#2B7A78', '#F0B429', '#4A4E69', '#7FB069'];
export const Portrait: React.FC<{ id: string }> = ({ id }) => {
    const n = h('p' + id), pick = <T,>(a: T[], s: number) => a[(n >>> s) % a.length];
    const bg = pick(BG, 1), skin = pick(SKIN, 5), hair = pick(HAIR, 9), shirt = pick(SHIRT, 13), style = (n >>> 17) % 6, glasses = (n >>> 21) % 4 === 0;
    if ((n >>> 23) % 6 === 0) return ( // a pet picture
        <svg viewBox="0 0 40 40" width="100%" height="100%" aria-hidden="true"><rect width="40" height="40" fill={bg} />
            <path d="M9 9l8 6h6l8-6v15a11 11 0 0 1-22 0z" fill={hair === '#1B1F2E' ? '#E9E4D8' : hair} /><circle cx="15.5" cy="22" r="2" fill="#fff" /><circle cx="24.5" cy="22" r="2" fill="#fff" /><circle cx="15.5" cy="22" r="1.1" fill="#111" /><circle cx="24.5" cy="22" r="1.1" fill="#111" /><path d="M18.5 26h3l-1.5 2z" fill="#F29CA3" /></svg>
    );
    return (
        <svg viewBox="0 0 40 40" width="100%" height="100%" aria-hidden="true"><rect width="40" height="40" fill={bg} />
            {style === 1 && <path d="M9 19a11 12 0 0 1 22 0v14H9z" fill={hair} />}
            {style === 4 && <circle cx="20" cy="8" r="4.6" fill={hair} />}
            <path d="M5 42c0-9 7-13 15-13s15 4 15 13z" fill={shirt} /><rect x="16.5" y="24" width="7" height="8" rx="3" fill={skin} />
            <ellipse cx="20" cy="19" rx="8.2" ry="9.4" fill={skin} />
            {style === 0 && <path d="M11 18c-1-9 5-12 9.500-12S30 9 29 18c-2-4-4-6-9-6s-7 2-9 6z" fill={hair} />}
            {style === 1 && <path d="M11 19c0-9 4-12 9-12s9 3 9 12c-3-5-7-7-9-7-3 0-6 2-9 7z" fill={hair} />}
            {style === 2 && <path d="M10.500 16C11 8 15 6 21 6c6 0 9 4 8.500 10-3-3-8-2-11-5-2 3-5 3-8 5z" fill={hair} />}
            {style === 3 && <><path d="M11.500 15C12 9 15 7 20 7s8 2 8.500 8c-5-2-12-2-17 0z" fill={hair} /><path d="M12 22c1 7 4 8.500 8 8.500s7-1.500 8-8.500c-3 3-5 2.500-8 2.500S15 25 12 22z" fill={hair} /></>}
            {style === 4 && <path d="M11 18c0-8 4-11 9-11s9 3 9 11c-2-4-5-6-9-6s-7 2-9 6z" fill={hair} />}
            {style === 5 && <path d="M9 15h22c0-6-5-9-11-9S9 9 9 15zM9 15h26v2.200H9z" fill={shirt === '#E9E4D8' ? '#D9534F' : shirt} />}
            <circle cx="16.700" cy="19.500" r="1" fill="#1b1b1b" /><circle cx="23.300" cy="19.500" r="1" fill="#1b1b1b" /><path d="M17.500 23.600q2.500 1.800 5 0" stroke="#7a3b2e" strokeWidth="1" fill="none" strokeLinecap="round" />
            {glasses && <g stroke="#1b1b1b" strokeWidth=".9" fill="none"><circle cx="16.600" cy="19.500" r="2.900" /><circle cx="23.400" cy="19.500" r="2.900" /><path d="M19.500 19.500h1" /></g>}
        </svg>
    );
};
export const EncryptedAvatar: React.FC<any> = ({ userId, className }) => (
    <div className={className} style={{ overflow: 'hidden', borderRadius: '9999px' }}><Portrait id={String(userId ?? '')} /></div>
);
