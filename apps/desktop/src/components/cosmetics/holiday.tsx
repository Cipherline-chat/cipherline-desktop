import React from 'react';
import { HOLIDAY_LIGHT_SETS, SANTA_HAT_COLOURS } from '../../utils/profileCosmetics';
import { hexToHsl, shade, type HSL } from './colour';
import { f1, gappedRing, inGap, polar, rng } from './geometry';
import type { DecorationArt, Draw } from './decorations';

/**
 * The Christmas avatar decorations (season `winter-2026`). Same rules as
 * decorations.tsx: a 100x100 box that is the avatar, nothing bottom-right
 * (the status dot), motion only as opacity / transform.
 */

const hsl = (hex: string): HSL => hexToHsl(hex)!;
const pick = <T,>(list: readonly T[], i: number | undefined): T => list[Math.max(0, Math.min(list.length - 1, i ?? 0))];

/** A felt Santa hat sitting on the top left, its tip flopped over with a pom-pom. */
const santaHat: Draw = ({ o }) => {
    const felt = hsl(pick(SANTA_HAT_COLOURS, o.c)[1]);
    return (
        <g>
            {/* Cone: from the brim up to a tip that flops to the left. */}
            <path d="M15 22 C16 5 30 -9 45 -8 C55 -7 61 -2 64 5 C50 3 40 6 31 14 Z" fill={shade(felt, 0)} />
            <path d="M31 14 C40 6 50 3 64 5 C61 -2 55 -7 45 -8 C50 -3 44 4 31 14 Z" fill={shade(felt, -12)} />
            <path d="M24 2 C16 -3 7 1 5 12 C4 16 4 19 5 22 L11 21 C11 14 15 9 22 9 Z" fill={shade(felt, -5)} />
            <path d="M21 9 C24 1 31 -4 39 -5" fill="none" stroke={shade(felt, 18, 0.8)} strokeWidth="2.2" strokeLinecap="round" />
            {/* Fur brim. */}
            <path d="M13 24 C26 9 46 1 66 5" fill="none" stroke="#D5DEEC" strokeWidth="10.5" strokeLinecap="round" />
            <path d="M13 22.6 C26 8 46 0 66 3.8" fill="none" stroke="#FFFFFF" strokeWidth="8" strokeLinecap="round" />
            {/* Pom-pom. */}
            <circle cx="7.5" cy="24.5" r="6.4" fill="#D5DEEC" />
            <circle cx="6.6" cy="23.4" r="5.2" fill="#FFFFFF" />
        </g>
    );
};

/** A string of lights wound round the avatar, the bulbs glowing in turn. */
const holidayLights: Draw = ({ u, o }) => {
    const set = pick(HOLIDAY_LIGHT_SETS, o.c);
    const R = 54.5;
    const wire = gappedRing(R, 5.4, 1);
    const bulbs: React.ReactNode[] = [];
    for (let i = 0, deg = 6; deg < 360; i++, deg += 24) {
        if (inGap(deg, R + 3, 7)) continue;
        const colour = set[1][i % set[1].length];
        const [x, y] = polar(R + 1.5, deg);
        const [gx, gy] = polar(R + 5.6, deg);
        bulbs.push(
            <g key={deg}>
                <circle data-glow="bulb" className="pc-twinkle" style={{ animationDelay: `${-(i % 3) * 1.2}s`, transformBox: 'fill-box', transformOrigin: 'center' }} cx={f1(gx)} cy={f1(gy)} r="8" fill={`url(#${u}-g${i % set[1].length})`} />
                <g transform={`translate(${f1(x)} ${f1(y)}) rotate(${f1(deg)})`}>
                    <rect x="-2" y="-2.4" width="4" height="3" rx="0.8" fill="#2F4A3A" />
                    <path d="M0 -10.5 C3.6 -8 4 -3.6 2.2 -2 L-2.2 -2 C-4 -3.6 -3.6 -8 0 -10.5 Z" fill={colour} />
                    <path d="M-1.4 -7.6 C-2.3 -6 -2.3 -4.6 -1.6 -3.6" fill="none" stroke="#fff" strokeWidth="1" strokeLinecap="round" opacity=".75" />
                </g>
            </g>,
        );
    }
    return (
        <>
            <defs>
                {set[1].map((c, i) => (
                    <radialGradient key={i} id={`${u}-g${i}`}>
                        <stop offset="0" stopColor={c} stopOpacity=".75" />
                        <stop offset="1" stopColor={c} stopOpacity="0" />
                    </radialGradient>
                ))}
            </defs>
            <path d={wire.d} fill="none" stroke="#2F4A3A" strokeWidth="2" strokeLinecap="round" />
            {bulbs}
        </>
    );
};

const LEAF = 'M0 -9 C2 -7 1.6 -5.6 4.6 -5 C2.8 -3 3 -1.6 5 0 C2.8 1.4 2.8 3.2 3.8 5 C1.6 4.8 1 6.4 0 9 C-1 6.4 -1.6 4.8 -3.8 5 C-2.8 3.2 -2.8 1.4 -5 0 C-3 -1.6 -2.8 -3 -4.6 -5 C-1.6 -5.6 -2 -7 0 -9 Z';

/** A holly wreath with berries, tied with a red bow at the top. */
const hollyWreath: Draw = ({ o }) => {
    const R = 54;
    const step = [17, 14, 11.5][Math.max(0, Math.min(2, (o.n ?? 2) - 1))];
    const rand = rng(2512);
    const leaves: React.ReactNode[] = [];
    const berries: React.ReactNode[] = [];
    for (let i = 0, deg = 0; deg < 360; i++, deg += step) {
        if (inGap(deg, R, 10)) continue;
        const [x, y] = polar(R + (i % 2 ? 2.6 : -1.4), deg);
        const turn = deg + 90 + (i % 2 ? 26 : -26) + (rand() - 0.5) * 14;
        const green = i % 3 === 0 ? '#1F7A45' : i % 3 === 1 ? '#2E9957' : '#176238';
        leaves.push(
            <g key={deg} transform={`translate(${f1(x)} ${f1(y)}) rotate(${f1(turn)})`}>
                <path d={LEAF} fill={green} />
                <path d="M0 -7 L0 7" stroke="#8FD3A4" strokeWidth=".6" opacity=".7" />
            </g>,
        );
        if (i % 4 === 2) {
            for (const [dx, dy] of [[-2.2, -0.6], [1.8, -1.6], [0.4, 2]]) {
                berries.push(<circle key={`${deg}${dx}`} cx={f1(x + dx)} cy={f1(y + dy)} r="2.3" fill="#E5383B" />);
                berries.push(<circle key={`${deg}${dx}h`} cx={f1(x + dx - 0.7)} cy={f1(y + dy - 0.7)} r=".7" fill="#FFD0CC" />);
            }
        }
    }
    return (
        <>
            {leaves}
            {berries}
            <g transform="translate(50 -4)">
                <path d="M-1 1 C-5 6 -8 9 -9 14 L-4.5 12.5 L-2.5 15 C-2 10 0 6 1.5 3 Z" fill="#B3202A" />
                <path d="M1 1 C5 6 8 9 9 14 L4.5 12.5 L2.5 15 C2 10 0 6 -1.5 3 Z" fill="#B3202A" />
                <path d="M0 0 C-5 -8 -15 -8 -13 -1 C-11 5 -4 3 0 0 Z" fill="#E5383B" />
                <path d="M0 0 C5 -8 15 -8 13 -1 C11 5 4 3 0 0 Z" fill="#E5383B" />
                <path d="M-3 -1 C-6 -4 -10 -4 -10 -1 M3 -1 C6 -4 10 -4 10 -1" fill="none" stroke="#FF8A80" strokeWidth=".9" strokeLinecap="round" />
                <rect x="-3.2" y="-3.2" width="6.4" height="6.4" rx="2" fill="#B3202A" />
            </g>
        </>
    );
};

export const HOLIDAY_ART: Readonly<Record<string, DecorationArt>> = {
    'santa-hat': { front: santaHat },
    'holiday-lights': { front: holidayLights },
    'holly-wreath': { front: hollyWreath },
};
