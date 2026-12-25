/**
 * How each kind of card data looks (contract §30): what stands where the app's picture would, the strip on top, and
 * the lines under the title. The data was checked by `readCardData`; names and places in it are shown as plain text.
 */
import { formatDateTime } from '../../utils/a11y/timeFormat';
import React from 'react';
import { Clock3, FileText, Lock, MapPin, MessageCircle, ShieldCheck } from 'lucide-react';
import type { Miniapps } from '@cipherline/shared';
import { GameArt } from './GameArt';
import { EmojiText } from '../emoji/EmojiText';
import { BoardPicture } from './BoardPicture';
import { DrawingPicture } from './DrawingPicture';
import { t } from '../../i18n';
import { withoutReplyCount } from './postWords';

export interface DataLook {
    /** In place of the app's picture. */
    icon?: React.ReactNode;
    banner?: React.ReactNode;
    /** Under the "via" line. */
    lines?: React.ReactNode;
    /** The card's words would only repeat the picture. */
    noBody?: boolean;
    /** The card's words without what the drawn lines already say. */
    words?: (body: string) => string;
    /** What the card is, for styling. */
    cls: string;
}

type Shown = Exclude<Miniapps.CardData, Miniapps.FiveCardData | Miniapps.DrawingCardData>;

const fmt = (d: number | Date, o: Intl.DateTimeFormatOptions) => formatDateTime(d, 'en-US', o);
const tile = (cls: string, mark: React.ReactNode) => <span className={`inv-mark ${cls}`} aria-hidden="true">{mark}</span>;
const initial = (name: string) => [...name.trim()][0]?.toUpperCase() ?? '?';

function eventLook(d: Miniapps.EventCardData, serverId: string | null): DataLook {
    // A whole day is the same date everywhere; a time is shown where the reader is.
    const start = d.date ? new Date(`${d.date}T12:00:00`) : new Date(d.start!);
    const time = (at: number | Date) => fmt(at, { hour: 'numeric', minute: '2-digit' });
    const sameDay = d.end !== undefined && new Date(d.end).toDateString() === start.toDateString();
    const when = d.date ? t('All day {day}', { day: fmt(start, { weekday: 'long' }) })
        : [fmt(start, { weekday: 'short' }), d.end !== undefined && sameDay ? `${time(start)} – ${time(d.end)}` : time(start), fmt(start, { timeZoneName: 'short' }).split(', ').pop()].join(' ');
    return {
        cls: 'inv-event',
        icon: (
            <time className="inv-date" dateTime={d.date ?? start.toISOString()}>
                <span className="sr-only">{fmt(start, { month: 'long', day: 'numeric', year: 'numeric' })}</span>
                <span className="inv-date-month" aria-hidden="true">{fmt(start, { month: 'short' })}</span>
                <span className="inv-date-day" aria-hidden="true">{start.getDate()}</span>
            </time>
        ),
        lines: (
            <>
                <div className="inv-fact"><Clock3 size={13} aria-hidden="true" /><span>{when}</span></div>
                {d.where && <div className="inv-fact"><MapPin size={13} aria-hidden="true" /><span dir="auto"><EmojiText text={d.where} serverId={serverId} /></span></div>}
            </>
        ),
        noBody: true,
    };
}

function resultLook(d: Miniapps.ResultCardData): DataLook {
    if (d.board) return { cls: 'inv-score', icon: <BoardPicture board={d.board} label={t('The last board')} /> };
    const players = [...(d.players ?? [])].sort((a, b) => b.points - a.points);
    if (!players.length) return { cls: 'inv-score', banner: <GameArt art={d.art} /> };
    return {
        cls: 'inv-score',
        banner: <GameArt art={d.art} />,
        lines: (
            <ol className="inv-podium">
                {players.slice(0, 3).map((p, i) => (
                    // The place counts ties: two people with the same points share it.
                    <li key={i} data-first={p.points === players[0].points || undefined}>
                        <span className="inv-place">{1 + players.filter(q => q.points > p.points).length}</span>
                        <span className="inv-avatar" aria-hidden="true">{initial(p.name)}</span>
                        <span className="inv-name" dir="auto">{p.name}</span>
                        <span className="inv-points">{p.points}</span>
                    </li>
                ))}
            </ol>
        ),
        noBody: true,
    };
}

/** Lines of a party's card: plain text only, each on its own row. */
const fact = (text: React.ReactNode, cls = '') => <div className={`inv-fact ${cls}`}><span dir="auto">{text}</span></div>;

export function dataLook(d: Shown, serverId: string | null = null): DataLook {
    switch (d.kind) {
        case 'table': return { cls: 'inv-game', banner: <GameArt art={d.art} /> };
        case 'result': return resultLook(d);
        case 'event': return eventLook(d, serverId);
        case 'stall': return {
            cls: 'inv-score inv-stall',
            banner: <GameArt art="twocents" />,
            lines: <>{fact(d.sign, 'inv-over')}{fact(d.line, 'inv-big')}{fact(`${d.seller} · ${t('{n, plural, one {# coin} other {# coins}}', { n: d.coins })}`)}</>,
            noBody: true,
        };
        case 'frontpage': return {
            cls: 'inv-score inv-front',
            banner: <GameArt art="likely" />,
            lines: <>{fact(d.headline, 'inv-big inv-headline')}{fact(t('Written by {name}', { name: d.by }))}</>,
            noBody: true,
        };
        case 'museum': return {
            cls: 'inv-score inv-museum',
            banner: <div className="inv-frame"><DrawingPicture ops={d.ops} label={t('Drawing of {word} by {name}', { word: d.title, name: d.by })} /></div>,
            lines: <>{fact(d.title, 'inv-big')}{fact(t('Drawn by {name}', { name: d.by }))}</>,
            noBody: true,
        };
        case 'postcard': return {
            cls: 'inv-score inv-postcard',
            banner: d.ops ? <div className="inv-frame"><DrawingPicture ops={d.ops} label={t('Postcard from {place}', { place: d.place })} /></div> : <GameArt art="postcards" />,
            lines: <>{fact(d.place, 'inv-over')}{fact(d.line, 'inv-big')}{fact(t('Written by {name}', { name: d.by }))}</>,
            noBody: true,
        };
        case 'house': return {
            cls: 'inv-score inv-house',
            banner: <GameArt art="standing" />,
            lines: (
                <ul className="inv-lights">
                    {d.people.map((p, i) => (
                        <li key={i}>
                            <span className="inv-name" dir="auto">{p.name}</span>
                            <span className="inv-bars" role="img" aria-label={t('{n} of 6 light', { n: p.light })}>{Array.from({ length: 6 }, (_, k) => <i key={k} data-on={k < p.light || undefined} />)}</span>
                        </li>
                    ))}
                </ul>
            ),
        };
        case 'stage': return {
            cls: 'inv-score inv-stage',
            banner: <GameArt art="natural" />,
            lines: <>{fact(d.line, 'inv-big')}{fact(t('{name} had no script', { name: d.lost }))}</>,
        };
        case 'door': return { cls: 'inv-door', icon: tile('inv-mark--door', <ShieldCheck size={28} />) };
        case 'post': return {
            cls: 'inv-post',
            words: body => withoutReplyCount(body, d.replies),
            icon: tile('inv-mark--post', d.by ? initial(d.by) : <MessageCircle size={24} />),
            lines: (
                <div className="inv-fact">
                    <MessageCircle size={13} aria-hidden="true" />
                    <span>{[d.by, d.replies ? t('{n, plural, one {# reply} other {# replies}}', { n: d.replies }) : t('No replies yet')].filter(Boolean).join(' · ')}</span>
                </div>
            ),
        };
        case 'form': return d.limited
            ? { cls: 'inv-form', icon: tile('inv-mark--locked', <Lock size={24} />) }
            : {
                cls: 'inv-form',
                icon: tile('inv-mark--form', <FileText size={26} />),
                lines: (
                    <div className="inv-fact">
                        <Clock3 size={13} aria-hidden="true" />
                        <span>{[
                            t('{n, plural, one {# question} other {# questions}}', { n: d.questions! }),
                            t('about {m} min', { m: Math.max(1, Math.ceil(d.questions! / 4)) }),
                            d.closes === undefined ? '' : d.closes < Date.now() ? t('Closed') : t('Closes {date}', { date: fmt(d.closes, { month: 'short', day: 'numeric' }) }),
                        ].filter(Boolean).join(' · ')}</span>
                    </div>
                ),
            };
    }
}
