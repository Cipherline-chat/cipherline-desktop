/** The last board of a finished game, from the game's own string (contract §30, carddata.ts has the shapes). */
import React from 'react';
import type { Miniapps } from '@cipherline/shared';

const SIZE: Record<Miniapps.CardBoard['style'], [number, number]> = { chess: [8, 8], checkers: [8, 8], four: [7, 6], reversi: [8, 8] };
const LIGHT = '#E9DFC8', A = '#F7F3EA', B = '#151B1F';
/** The text form of each piece, never the emoji one. */
const CHESS: Record<string, string> = { k: '\u265A', q: '\u265B', r: '\u265C', b: '\u265D', n: '\u265E', p: '\u265F' };

export const BoardPicture: React.FC<{ board: Miniapps.CardBoard; label: string }> = ({ board: { style, cells }, label }) => {
    const [w, h] = SIZE[style];
    const nodes: React.ReactNode[] = [];
    for (let i = 0; i < w * h; i++) {
        const x = i % w, y = Math.floor(i / w), dark = (x + y) % 2 === 1;
        // Checkers keeps the dark squares only, four to a row.
        const c = style === 'checkers' ? (dark ? cells[y * 4 + Math.floor(x / 2)] : '.') : cells[i];
        const key = `${x}-${y}`;
        if (style === 'chess' || style === 'checkers') nodes.push(<rect key={`s${key}`} x={x} y={y} width="1" height="1" fill={dark ? (style === 'chess' ? '#8C6A4E' : '#7A2E2E') : LIGHT} />);
        if (style === 'four') nodes.push(<circle key={key} data-c={c} cx={x + .5} cy={y + .5} r=".38" fill={c === 'a' ? '#FFC93C' : c === 'b' ? '#FF6B57' : '#123158'} />);
        else if (c === '.') continue;
        else if (style === 'chess') {
            const white = c === c.toUpperCase();
            nodes.push(<text key={key} data-c={c} x={x + .5} y={y + .83} textAnchor="middle" fontSize=".92" fill={white ? A : B} stroke={white ? B : A} strokeWidth=".04" paintOrder="stroke">{`${CHESS[c.toLowerCase()]}\uFE0E`}</text>);
        } else {
            const first = c.toLowerCase() === 'a';
            // In reversi the first seat plays the dark discs.
            const fill = (style === 'reversi') === first ? B : A;
            nodes.push(<circle key={key} data-c={c} cx={x + .5} cy={y + .5} r=".38" fill={fill} stroke={fill === B ? A : B} strokeWidth=".05" />);
            if (style === 'checkers' && c !== c.toLowerCase()) nodes.push(<circle key={`k${key}`} cx={x + .5} cy={y + .5} r=".18" fill="#FFC93C" />);
        }
    }
    return (
        <svg className="inv-board" viewBox={`0 0 ${w} ${h}`} width="112" height={112 * h / w} role="img" aria-label={label}>
            {style === 'four' && <rect width={w} height={h} fill="#1F4E8C" />}
            {style === 'reversi' && <><rect width={w} height={h} fill="#1E6B4A" /><path d={Array.from({ length: 7 }, (_, i) => `M${i + 1} 0v8M0 ${i + 1}h8`).join('')} stroke="#2A855E" strokeWidth=".05" /></>}
            {nodes}
        </svg>
    );
};
