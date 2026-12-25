/**
 * Cipherline's own picture for each game on a looking-for-players card or a room invite (contract §30). Drawn here,
 * so an app only names a game and nothing is loaded. Flat shapes on the game's own color, the same in both themes.
 */
import React from 'react';
import type { Miniapps } from '@cipherline/shared';

type Art = Miniapps.CardArt;
const INK = '#F7F3EA', DARK = '#151B1F', A = '#FF6B57', B = '#FFC93C', C = '#25C9B0';
const xs = (n: number) => Array.from({ length: n }, (_, i) => i);

const squares = (x: number, fill: string) => xs(12).map(i => <rect key={i} x={x + (i % 4) * 22 + (Math.floor(i / 4) % 2) * 11} y={11 + Math.floor(i / 4) * 22} width="11" height="22" fill={fill} />);
const tile = (x: number, y: number, fill: string, ch?: string) => (
    <g key={`${x}-${y}`}><rect x={x} y={y} width="34" height="34" rx="6" fill={fill} />{ch && <text x={x + 17} y={y + 24} textAnchor="middle" fontSize="20" fontWeight="800" fill={DARK}>{ch}</text>}</g>
);
const disc = (x: number, y: number, fill: string, r = 15) => <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill={fill} />;

const DRAWINGS: Record<Art, { bg: string; body: React.ReactNode }> = {
    chess: { bg: '#2F4858', body: <>{squares(24, '#3D5A6C')}<g fill={INK}><path d="M150 68h44v8h-44zM157 66l5-26h20l5 26zM160 38h24l-4-12-5 6-3-10-3 10-5-6z" /></g><g fill={B}><path d="M214 68h34v8h-34zM220 66c0-14 1-24 14-32 8 6 8 18 8 32zM228 36l-6 8-6-4 10-14 8 4z" /></g></> },
    checkers: { bg: '#7A2E2E', body: <>{squares(24, '#8F3A38')}{[disc(160, 52, INK, 20), disc(204, 40, DARK, 20), disc(248, 52, INK, 20)]}<g fill="none" stroke={B} strokeWidth="3"><circle cx="160" cy="52" r="12" /><circle cx="248" cy="52" r="12" /></g></> },
    four: { bg: '#1F4E8C', body: <>{xs(27).map(i => disc(64 + (i % 9) * 29, 20 + Math.floor(i / 9) * 28, [18, 19, 11, 3].includes(i) ? B : [20, 21, 12].includes(i) ? A : '#163A68', 11))}</> },
    reversi: { bg: '#1E6B4A', body: <>{xs(8).map(i => <path key={i} d={`M${62 + i * 28} 0v88`} stroke="#2A855E" strokeWidth="2" />)}{[disc(104, 44, INK, 12), disc(132, 44, DARK, 12), disc(160, 44, INK, 12), disc(188, 44, INK, 12), disc(216, 44, DARK, 12)]}</> },
    ludo: { bg: '#5B3F8C', body: <><rect x="96" y="22" width="44" height="44" rx="10" fill={INK} />{[disc(108, 34, DARK, 4), disc(128, 54, DARK, 4), disc(118, 44, DARK, 4)]}{[[180, A], [214, B], [248, C]].map(([x, f]) => <g key={x} fill={f as string}><circle cx={x as number} cy="34" r="11" /><path d={`M${(x as number) - 14} 70l8-28h12l8 28z`} /></g>)}</> },
    eights: { bg: '#245C5A', body: <>{[[-14, A, '8'], [0, DARK, '8'], [14, A, '8']].map(([r, f, ch], i) => <g key={i} transform={`rotate(${r} 170 110)`}><rect x="148" y="18" width="44" height="62" rx="6" fill={INK} stroke="#245C5A" strokeWidth="2" /><text x="170" y="58" textAnchor="middle" fontSize="28" fontWeight="800" fill={f as string}>{ch}</text></g>)}</> },
    fog: { bg: '#274C6B', body: <><path d="M0 58q20-10 40 0t40 0 40 0 40 0 40 0 40 0 40 0 40 0 40 0v30H0z" fill="#1B3952" /><path d="M112 58l12 16h80l20-16zM140 56V42h40v14zM156 40V24h8v16z" fill={INK} />{[disc(268, 30, A, 9), disc(66, 34, INK, 6)]}<path d="M255 30h26M268 17v26" stroke={A} strokeWidth="3" /></> },
    draw: { bg: '#B84A62', body: <><rect x="84" y="12" width="150" height="66" rx="8" fill={INK} /><path d="M104 60c14-36 30-36 36-14s22 18 30-4 26-24 40 4" fill="none" stroke={DARK} strokeWidth="5" strokeLinecap="round" /><path d="M238 62l30-44 14 10-30 44-18 8z" fill={B} /></> },
    odd: { bg: '#356B46', body: <>{[92, 134, 218, 260].map(x => <g key={x}><circle cx={x} cy="44" r="17" fill={INK} />{[disc(x - 5, 41, DARK, 2.5), disc(x + 5, 41, DARK, 2.5)]}</g>)}<circle cx="176" cy="44" r="21" fill={B} /><path d="M166 40h8M180 40h8M168 54q8-6 16 0" stroke={DARK} strokeWidth="3" fill="none" strokeLinecap="round" /></> },
    quiz: { bg: '#4A3A8C', body: <>{[[96, A], [144, B], [192, C], [240, INK]].map(([x, f]) => <rect key={x} x={x as number} y="52" width="40" height="22" rx="6" fill={f as string} />)}<text x="180" y="40" textAnchor="middle" fontSize="34" fontWeight="800" fill={INK}>?</text></> },
    votes: { bg: '#8A5A24', body: <>{[[108, 26], [156, 46], [204, 36]].map(([x, h], i) => <rect key={x} x={x} y={76 - h} width="36" height={h} rx="5" fill={[C, INK, A][i]} />)}<path d="M162 17l6 7 12-13" stroke={INK} strokeWidth="4" fill="none" strokeLinecap="round" /></> },
    race: { bg: '#1D6F6A', body: <>{['F', 'I', 'V', 'E', 'S'].map((ch, i) => tile(78 + i * 41, 27, [B, INK, C, INK, B][i], ch))}</> },
    crack: { bg: '#4D4A78', body: <><path d="M106 40v-8a18 18 0 0 1 36 0v8h6v36h-48V40zm10 0h16v-8a8 8 0 0 0-16 0z" fill={INK} />{[tile(170, 27, B, '?'), tile(211, 27, INK, '?'), tile(252, 27, C, '?')]}</> },
    sudoku: { bg: '#2B5A7A', body: <><rect x="142" y="6" width="76" height="76" rx="6" fill={INK} /><path d="M167 6v76M193 6v76M142 31h76M142 57h76" stroke={DARK} strokeWidth="2" />{[[154, 25, '5'], [206, 51, '3'], [180, 76, '9']].map(([x, y, ch]) => <text key={ch} x={x} y={y} textAnchor="middle" fontSize="18" fontWeight="800" fill={DARK}>{ch}</text>)}</> },
    ask: { bg: '#6B3F6E', body: <><rect x="92" y="22" width="78" height="44" rx="12" fill={C} /><rect x="190" y="22" width="78" height="44" rx="12" fill={A} /><path d="M115 44l10 10 20-20M217 32l24 24M241 32l-24 24" stroke={INK} strokeWidth="6" fill="none" strokeLinecap="round" /></> },
    rush: { bg: '#A4472F', body: <>{[tile(104, 16, INK, 'A'), tile(150, 38, B, 'B'), tile(196, 20, INK, 'C')]}<path d="M246 30h34M252 46h28M246 62h34M66 36h24M72 54h18" stroke={INK} strokeWidth="4" strokeLinecap="round" /></> },
    twocents: { bg: '#7A5A1E', body: <><path d="M106 24h120l8 16H98z" fill={INK} />{[98, 132, 166, 200].map((x, i) => <path key={x} d={`M${x} 40h34a17 9 0 0 1-34 0z`} fill={i % 2 ? INK : A} />)}<path d="M108 48v32M224 48v32" stroke={INK} strokeWidth="5" /><rect x="100" y="66" width="132" height="14" rx="3" fill={DARK} />{[disc(254, 68, B, 12), disc(272, 58, B, 12), disc(292, 72, B, 9)]}</> },
    likely: { bg: '#2F5873', body: <><g transform="rotate(-4 180 46)"><rect x="112" y="8" width="136" height="72" rx="4" fill={INK} /><rect x="122" y="16" width="116" height="10" fill={DARK} /><path d="M122 34h116" stroke={DARK} strokeWidth="2" /><path d="M122 44h50M122 54h50M122 64h38M186 64h52" stroke={DARK} strokeWidth="4" strokeLinecap="round" /><rect x="186" y="40" width="52" height="18" fill={C} /></g><g transform="rotate(12 262 56)"><rect x="244" y="44" width="42" height="22" rx="4" fill="none" stroke={A} strokeWidth="4" /><path d="M252 55h26" stroke={A} strokeWidth="4" /></g></> },
    duck: { bg: '#4D6B2F', body: <><rect x="124" y="6" width="112" height="62" rx="3" fill={B} /><rect x="132" y="13" width="96" height="48" fill={INK} /><path d="M148 48c6-22 22-6 28-18s22-12 20 2 14 4 16 16-44 14-64 0z" fill="none" stroke={DARK} strokeWidth="3" strokeLinejoin="round" /><rect x="152" y="74" width="56" height="10" rx="2" fill={INK} />{[disc(96, 22, INK, 4), disc(264, 22, INK, 4)]}</> },
    postcards: { bg: '#8C3F63', body: <><rect x="112" y="4" width="136" height="84" rx="10" fill={INK} /><path d="M112 34h136" stroke="#8C3F63" strokeWidth="3" /><path d="M122 12v14M122 42v26" stroke={DARK} strokeWidth="5" strokeLinecap="round" /><g transform="rotate(-7 180 58)"><rect x="142" y="42" width="72" height="34" rx="2" fill={C} /><path d="M148 68l16-14 12 9 14-12 18 17z" fill={DARK} /></g>{[disc(178, 42, A, 7), disc(224, 20, B, 8)]}</> },
    standing: { bg: '#1F2440', body: <><path d="M118 40l62-30 62 30v44H118z" fill="#343B63" />{[134, 204].map(x => <rect key={x} x={x} y="46" width="22" height="22" rx="2" fill={DARK} />)}<circle cx="180" cy="60" r="30" fill={B} opacity=".25" /><path d="M170 44h20M180 38v6" stroke={INK} strokeWidth="3" /><rect x="168" y="46" width="24" height="30" rx="6" fill={B} /><path d="M166 78h28" stroke={INK} strokeWidth="4" strokeLinecap="round" /></> },
    natural: { bg: '#8A4B22', body: <><path d="M180 0l-42 74h84z" fill={INK} opacity=".22" /><path d="M0 74h360v14H0z" fill={DARK} /><path d="M60 0q34 20 14 74H48V0zM300 0q-34 20-14 74h26V0z" fill={A} />{[[136, C], [180, B], [224, INK]].map(([x, f]) => <g key={x as number} fill={f as string}><circle cx={x as number} cy="42" r="11" /><path d={`M${(x as number) - 13} 74q0-22 13-22t13 22z`} /></g>)}</> },
    table: { bg: '#3A525A', body: <><ellipse cx="180" cy="50" rx="62" ry="24" fill={INK} />{[disc(92, 50, C, 13), disc(268, 50, A, 13), disc(180, 16, B, 10)]}</> },
};

export const GameArt: React.FC<{ art: Art }> = ({ art }) => (
    <svg className="inv-art" data-art={art} viewBox="0 0 360 88" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
        <rect width="360" height="88" fill={DRAWINGS[art].bg} />
        {DRAWINGS[art].body}
    </svg>
);
