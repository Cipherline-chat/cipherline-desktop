/**
 * A five-letter puzzle's result in chat (contract §30, owner 2026-12-24: no emoji). Drawn by Cipherline from the
 * rows' colors, never the letters. The colors are the app's own, and each answer also has its own shape (circle: right
 * place, diamond: somewhere else, square: not in the word), as in the app.
 */
import React, { useEffect, useState } from 'react';
import type { Miniapps } from '@cipherline/shared';
type FiveCardData = Miniapps.FiveCardData;
import { InviteCard } from '../../components/invite/InviteCard';
import { ViaLine } from './ViaLine';
import { t } from '../../i18n';

const DAY_MS = 86_400_000;
const localDay = (ms: number): number => Math.floor((ms - new Date(ms).getTimezoneOffset() * 60_000) / DAY_MS);

/** Today on this device, and again when midnight passes. */
function useToday(): number {
    const [day, setDay] = useState(() => localDay(Date.now()));
    useEffect(() => {
        const next = new Date();
        next.setHours(24, 0, 1, 0);
        const timer = setTimeout(() => setDay(localDay(Date.now())), next.getTime() - Date.now());
        return () => clearTimeout(timer);
    }, [day]);
    return day;
}

// A Map, not an object: the language comes from the app's card, and a Map has no inherited names to hit.
const LANG = new Map<string, () => string>(Object.entries({
    en: () => t('English'), de: () => t('German'), fr: () => t('French'), es: () => t('Spanish'), nl: () => t('Dutch'),
} satisfies Record<FiveCardData['lang'], () => string>));

const solved = (rows: readonly string[]): boolean => rows[rows.length - 1] === '22222';

/** The rows as small tiles. */
export const FiveGrid: React.FC<{ rows: readonly string[] }> = ({ rows }) => {
    const say = rows.map((r, i) => t('Row {row}: {right} in the right place, {near} somewhere else', {
        row: i + 1, right: [...r].filter(m => m === '2').length, near: [...r].filter(m => m === '1').length,
    })).join('. ');
    const size = 14, step = 17;
    return (
        <svg className="inv-five" width={5 * step - 3} height={rows.length * step - 3} viewBox={`0 0 ${5 * step - 3} ${rows.length * step - 3}`} role="img" aria-label={say} data-rows={rows.length}>
            {rows.flatMap((row, r) => [...row].map((m, k) => {
                const x = k * step, y = r * step, c = size / 2;
                return (
                    <g key={`${r}:${k}`} data-m={m}>
                        <rect x={x} y={y} width={size} height={size} rx={3.5} className="inv-five-bg" />
                        {m === '2' ? <circle cx={x + c} cy={y + c} r={4} className="inv-five-mark" />
                            : m === '1' ? <rect x={x + c - 3.2} y={y + c - 3.2} width={6.4} height={6.4} rx={1} transform={`rotate(45 ${x + c} ${y + c})`} className="inv-five-mark" />
                                : <rect x={x + c - 3.5} y={y + c - 1} width={7} height={2} rx={1} className="inv-five-mark" />}
                    </g>
                );
            }))}
        </svg>
    );
};

export const FiveResultCard: React.FC<{
    data: FiveCardData;
    appId: string;
    appName: string;
    serverName?: string;
    player?: { name: string; avatar?: React.ReactNode };
    /** This member has played that day (or the card is their own). */
    done: boolean;
    action?: (label: string) => React.ReactNode;
    note?: React.ReactNode;
}> = ({ data, appId, appName, serverName, player, done, action, note }) => {
    const today = useToday();
    const langName = LANG.get(data.lang);
    const date = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(data.day * DAY_MS));
    const head = solved(data.rows) ? t('Solved in {count}', { count: data.rows.length }) : t('Not today');
    const past = data.day < today;
    const when = data.day === today ? t("Today's word") : data.day === today - 1 ? t("Yesterday's word") : past ? t('An earlier word') : t('Word of the day');
    // The button opens today's word once that day is over, so it says so.
    const label = past ? t("Play today's word") : done ? t('See the results') : t("Play today's word");
    return (
        <InviteCard
            className="inv-result" data-app={appId} data-testid="mapp-card-five"
            icon={<FiveGrid rows={data.rows} />}
            title={head} titleText={head}
            action={action?.(label)}
        >
            <div className="inv-line"><span>{t('{when} #{no}', { when, no: data.no })}</span><span>· {date}</span><span>· {typeof langName === 'function' ? langName() : data.lang}</span></div>
            {player && (
                <div className="inv-player">
                    {player.avatar && <span className="inv-face" aria-hidden="true">{player.avatar}</span>}
                    <span className="inv-cut" dir="auto">{player.name}</span>
                    {data.streak >= 2 && <span className="inv-streak">· {t('{count} day streak', { count: data.streak })}</span>}
                </div>
            )}
            <ViaLine app={appName} serverName={serverName} />
            {note}
        </InviteCard>
    );
};
