import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { ClButton, ClNote, ClSegment, ClSelect } from '../../cl';
import { apiUrl } from '../../../utils/apiPath';
import {
    DAY_LONG, DAY_SHORT, HEATMAP_DAY_OPTIONS, LEVEL_WORDS,
    allLow, axisHourText, cellWords, levelsFor, localTimeZone, moveFocus, peakText, peakWindow, prefersHour12, quietStretch, quietText, timeZoneName,
    type HeatGrid, type HeatMetric, type HeatmapDays,
} from './heatmapModel';
import { useActivityHeatmap } from './useActivityHeatmap';
import '../../../styles/insights-heatmap.css';
import * as i18n from '../../../i18n';

/**
 * Server Settings -> Insights: when is this community active? A 7 x 24 grid in the viewer's own time zone, shaded
 * relative to the server's own busiest hours, with a busiest / quietest summary. Built from counts the server
 * already holds (message timestamps, join times): no names, no message text, hours under 10 shown only as "quiet"
 * (owner decision D14). Gate: owner, ADMINISTRATOR or VIEW_AUDIT_LOG (the API enforces it; this page only mirrors).
 */
export interface ActivityHeatmapTabProps {
    server: { server_id: string; name?: string };
    token: string | null;
    /** Test seam: the zone and clock format the page renders in. */
    timeZone?: string;
    hour12?: boolean;
}

interface ChannelLite { channel_id: string; name: string; kind: string }
const ALL = '__all__';

export const ActivityHeatmapTab: React.FC<ActivityHeatmapTabProps> = ({ server, token, timeZone, hour12: hour12Prop }) => {
    const tz = useMemo(() => timeZone ?? localTimeZone(), [timeZone]);
    const hour12 = useMemo(() => hour12Prop ?? prefersHour12(), [hour12Prop]);
    const [days, setDays] = useState<HeatmapDays>(28);
    const [channel, setChannel] = useState<string>(ALL);
    const [metric, setMetric] = useState<HeatMetric>('messages');
    const channelId = channel === ALL ? null : channel;
    const { state, usedTz, tzFallback, reload } = useActivityHeatmap(server.server_id, token, days, tz, channelId);

    // The channel filter lists the text channels the server already shows this member (GET channels is VIEW-filtered).
    const [channels, setChannels] = useState<ChannelLite[] | null>(null);
    useEffect(() => {
        if (!token) return;
        let live = true;
        axios.get(apiUrl`/servers/${server.server_id}/channels`, { headers: { Authorization: `Bearer ${token}` } })
            .then(res => { if (live) setChannels((Array.isArray(res.data) ? res.data : []).filter((c: ChannelLite) => c?.kind === 'text')); })
            .catch(() => { if (live) setChannels([]); });
        return () => { live = false; };
    }, [server.server_id, token]);

    // Joins are server-wide: a channel filter shows messages only.
    const shownMetric: HeatMetric = channelId ? 'messages' : metric;
    const data = state.phase === 'ready' ? state.data : null;
    const grid: HeatGrid | null = data ? (shownMetric === 'joins' ? data.joins : data.messages) : null;

    const channelOptions = useMemo(() => [
        { value: ALL, label: i18n.t('All channels you can see') },
        ...(channels ?? []).map(c => ({ value: c.channel_id, label: `# ${c.name}` })),
    ], [channels]);

    const zoneName = useMemo(() => timeZoneName(usedTz), [usedTz]);

    return (
        <div className="ihm" data-testid="insights-heatmap">
            <p className="ihm-lede">
                {i18n.t('When this community is active, in your time zone ({zoneName}). Counts only: no names and no message text. Hours with fewer than 10 show as quiet, without a number.', { zoneName })}</p>

            <div className="ihm-controls">
                <div role="group" aria-label={i18n.t('Range')} className="ihm-ctl">
                    <ClSegment<string>
                        options={HEATMAP_DAY_OPTIONS.map(d => ({ value: String(d), label: i18n.t('{d} days', { d }) }))}
                        value={String(days)}
                        onChange={v => setDays(Number(v) as HeatmapDays)}
                    />
                </div>
                {!channelId && (
                    <div role="group" aria-label={i18n.t('What to count')} className="ihm-ctl">
                        <ClSegment<HeatMetric>
                            options={[{ value: 'messages', label: i18n.t('Messages') }, { value: 'joins', label: i18n.t('New members') }]}
                            value={metric}
                            onChange={setMetric}
                        />
                    </div>
                )}
                <div className="ihm-ctl ihm-channel">
                    <ClSelect<string>
                        ariaLabel={i18n.t('Channel')}
                        options={channelOptions}
                        value={channel}
                        onChange={setChannel}
                        disabled={channels === null}
                        search={channelOptions.length > 8 ? { filter: (opts, query) => opts.filter(o => String(o.label).toLowerCase().includes(query.toLowerCase())), emptyText: () => i18n.t('No channel matches.'), placeholder: i18n.t('Find a channel'), ariaLabel: i18n.t('Find a channel') } : undefined}
                    />
                </div>
            </div>

            {tzFallback && (
                <ClNote tone="warn" data-testid="ihm-tz-fallback">{i18n.t('The server does not know your time zone ({tz}), so this chart is in UTC.', { tz })}</ClNote>
            )}

            <section className="ihm-card" aria-label={i18n.t('Activity by weekday and hour')} aria-busy={state.phase === 'loading'}>
                {state.phase === 'error' ? (
                    <div className="ihm-error" data-testid="ihm-error">
                        <ClNote tone="warn" action={<ClButton size="sm" variant="ghost" onClick={() => void reload()}>{i18n.t('Retry')}</ClButton>}>
                            <span role="alert">{state.message}</span>
                        </ClNote>
                    </div>
                ) : (
                    <>
                        <Summary grid={grid} metric={shownMetric} hour12={hour12} loading={state.phase === 'loading'} />
                        {state.phase === 'loading' || !grid
                            ? <SkeletonGrid hour12={hour12} />
                            : <HeatGridView grid={grid} metric={shownMetric} hour12={hour12} minCell={data?.min_cell ?? 10} />}
                        <Legend />
                    </>
                )}
            </section>

            {grid && state.phase === 'ready' && <QuietHint grid={grid} metric={shownMetric} hour12={hour12} />}

            <p className="ihm-foot" data-testid="ihm-foot">
                {(shownMetric === 'messages' ? (data ? i18n.t('{channels_counted, plural, one {Counted from messages the server still holds (up to 30 days). Reactions, edits, deletions, imported history and the moderation log are left out, and only channels you can see are included (# channel).} other {Counted from messages the server still holds (up to 30 days). Reactions, edits, deletions, imported history and the moderation log are left out, and only channels you can see are included (# channels).}}', { channels_counted: data.channels_counted }) : i18n.t('Counted from messages the server still holds (up to 30 days). Reactions, edits, deletions, imported history and the moderation log are left out, and only channels you can see are included.')) : i18n.t('Counted from when members joined. Someone who left and came back counts once, at their latest join.'))}
            </p>
        </div>
    );
};

const Summary: React.FC<{ grid: HeatGrid | null; metric: HeatMetric; hour12: boolean; loading: boolean }> = ({ grid, metric, hour12, loading }) => {
    if (loading || !grid) return <p className="ihm-summary is-loading" aria-live="polite">{i18n.t('Counting…')}</p>;
    if (allLow(grid)) {
        return (
            <p className="ihm-summary is-empty" aria-live="polite" data-testid="ihm-empty">
                {(metric === 'messages' ? i18n.t('Not enough messages in this range to show a pattern yet: every hour had fewer than 10.') : i18n.t('Not enough new members in this range to show a pattern yet: every hour had fewer than 10.'))}</p>
        );
    }
    const peak = peakWindow(grid);
    return (
        <p className="ihm-summary" aria-live="polite" data-testid="ihm-summary">
            <span className="ihm-summary-k">{i18n.t('Busiest')}</span> <b>{peak ? peakText(peak, hour12) : '–'}</b>
        </p>
    );
};

const QuietHint: React.FC<{ grid: HeatGrid; metric: HeatMetric; hour12: boolean }> = ({ grid, metric, hour12 }) => {
    const q = metric === 'messages' ? quietStretch(grid) : null;
    if (!q) return null;
    return (
        <ClNote data-testid="ihm-quiet">
            {i18n.tx('<b>Quietest: {quietText}</b> most days. If no moderators are usually around then, it is a good stretch to cover with slowmode or a lockdown plan.', { quietText: quietText(q, hour12) }, { b: (chunks) => <b>{chunks}</b> })}</ClNote>
    );
};

const Legend: React.FC = () => (
    <div className="ihm-legend" aria-hidden="true">
        <span className="ihm-legend-k">{i18n.t('Quiet')}</span>
        {[0, 1, 2, 3, 4].map(l => <span key={l} className="ihm-legend-sw" data-level={l} title={LEVEL_WORDS[l]} />)}
        <span className="ihm-legend-k">{i18n.t('Busiest')}</span>
        <span className="ihm-legend-note">{i18n.t('Shaded against this server\'s own busiest hours. Quiet = fewer than 10.')}</span>
    </div>
);

const AxisRow: React.FC<{ hour12: boolean }> = ({ hour12 }) => (
    <div role="row" className="ihm-row ihm-axis">
        <span role="columnheader" className="ihm-corner" aria-label={i18n.t('Day')} />
        {Array.from({ length: 24 }, (_, h) => (
            <span key={h} role="columnheader" className="ihm-hour" aria-label={axisHourText(h, hour12)}>{h % 3 === 0 ? axisHourText(h, hour12) : ''}</span>
        ))}
    </div>
);

const SkeletonGrid: React.FC<{ hour12: boolean }> = ({ hour12 }) => (
    <div className="ihm-plot" data-testid="ihm-loading">
        <div className="ihm-grid is-skel" aria-hidden="true">
            <AxisRow hour12={hour12} />
            {DAY_SHORT.map(d => (
                <div key={d} className="ihm-row">
                    <span className="ihm-day">{i18n.tDynamic(d)}</span>
                    {Array.from({ length: 24 }, (_, h) => <span key={h} className="ihm-cell is-skel" />)}
                </div>
            ))}
        </div>
    </div>
);

const HeatGridView: React.FC<{ grid: HeatGrid; metric: HeatMetric; hour12: boolean; minCell: number }> = ({ grid, metric, hour12, minCell }) => {
    const levels = useMemo(() => levelsFor(grid), [grid]);
    const [focus, setFocus] = useState(0);
    const [tip, setTip] = useState<{ index: number; left: number; top: number; below: boolean } | null>(null);
    const plotRef = useRef<HTMLDivElement>(null);
    const cellRefs = useRef<Array<HTMLSpanElement | null>>([]);

    const showTip = useCallback((index: number) => {
        const cell = cellRefs.current[index];
        const plot = plotRef.current;
        if (!cell || !plot) return;
        const c = cell.getBoundingClientRect();
        const p = plot.getBoundingClientRect();
        const half = 96;
        const center = c.left - p.left + c.width / 2;
        const left = Math.max(half, Math.min(p.width - half, center));
        const below = Math.floor(index / 24) < 2;
        setTip({ index, left, top: below ? c.bottom - p.top + 6 : c.top - p.top - 6, below });
    }, []);

    const onKeyDown = (e: React.KeyboardEvent) => {
        const next = moveFocus(focus, e.key);
        if (next === null) return;
        e.preventDefault();
        setFocus(next);
        cellRefs.current[next]?.focus();
    };

    const tipWords = tip ? cellWords(Math.floor(tip.index / 24), tip.index % 24, grid[Math.floor(tip.index / 24)][tip.index % 24], levels[Math.floor(tip.index / 24)][tip.index % 24], metric, hour12, minCell) : null;

    return (
        <div className="ihm-plot" ref={plotRef} onPointerLeave={() => setTip(null)}>
            <div role="grid" className="ihm-grid" aria-label={(metric === 'messages' ? i18n.t('Messages by weekday and hour, your time') : i18n.t('New members by weekday and hour, your time'))} aria-rowcount={8} aria-colcount={25}
                onKeyDown={onKeyDown} data-testid="ihm-grid">
                <AxisRow hour12={hour12} />
                {grid.map((row, d) => (
                    <div key={d} role="row" className="ihm-row">
                        <span role="rowheader" className="ihm-day" aria-label={i18n.tDynamic(DAY_LONG[d])}>{i18n.tDynamic(DAY_SHORT[d])}</span>
                        {row.map((v, h) => {
                            const i = d * 24 + h;
                            const words = cellWords(d, h, v, levels[d][h], metric, hour12, minCell);
                            return (
                                <span
                                    key={h}
                                    ref={n => { cellRefs.current[i] = n; }}
                                    role="gridcell"
                                    tabIndex={i === focus ? 0 : -1}
                                    aria-label={words.label}
                                    className="ihm-cell"
                                    data-level={levels[d][h]}
                                    data-testid={`ihm-cell-${d}-${h}`}
                                    onPointerEnter={() => showTip(i)}
                                    onFocus={() => { setFocus(i); showTip(i); }}
                                    onBlur={() => setTip(t => (t?.index === i ? null : t))}
                                />
                            );
                        })}
                    </div>
                ))}
            </div>
            {tip && tipWords && (
                <div className={`ihm-tip${tip.below ? ' is-below' : ''}`} style={{ left: tip.left, top: tip.top }} role="tooltip" data-testid="ihm-tip">
                    <span className="ihm-tip-when">{tipWords.when}</span>
                    <span className="ihm-tip-amount">{tipWords.amount} · {tipWords.word}</span>
                </div>
            )}
        </div>
    );
};

export default ActivityHeatmapTab;
