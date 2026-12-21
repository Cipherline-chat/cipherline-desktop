import React from 'react';
import { Lock, ShieldAlert } from 'lucide-react';
import { usePingHistory, summarizePing, pingScaleMax, pingGraphPaths, PING_GRAPH_W as W, PING_GRAPH_H as H, PING_GRAPH_PAD_R as PAD_R, PING_HISTORY_MAX } from '../../utils/callPingHistory';
import { t } from '../../i18n';
import { formatClock } from '../../utils/a11y/timeFormat';

/**
 * The dock ping's hover / focus card (owner 2026-12-13): your ping over the last few minutes as a small graph, the
 * call server, average and last ping, packet loss, and whether the call is end-to-end encrypted. Owner: no
 * explanatory paragraph and no buttons, "just the graph and the few stat lines".
 *
 * Data: utils/callPingHistory.ts, filled by useCallStats' existing 3 s poll. Nothing here leaves the device.
 */
export type CallEncryptionState = 'encrypted' | 'degraded' | 'mixed';

const clock = (ms: number) => formatClock(ms);

const pingTone = (ms: number | null) => ms === null ? 'var(--cl-faint)' : ms < 80 ? 'var(--cl-ok)' : ms < 200 ? 'var(--cl-glow)' : 'var(--cl-flash)';

export const PingInsights: React.FC<{
    serverName: string | null;
    city: string | null;
    encryption?: CallEncryptionState;
}> = ({ serverName, city, encryption }) => {
    const h = usePingHistory();
    const sum = summarizePing(h);
    const scaleMax = pingScaleMax(sum.maxMs);
    // The graph spans the window the store holds (5 min at the 3 s poll), ending at the newest sample.
    const spanMs = PING_HISTORY_MAX * 3000;
    const now = h.length ? h[h.length - 1].t : 0;
    const paths = h.length ? pingGraphPaths(h, now, scaleMax, spanMs) : [];
    const plotW = W - PAD_R;
    const ms = (v: number | null) => v === null ? t('—') : t('{ms} ms', { ms: String(v) });

    return (
        <div className="cl-ping-card" data-testid="ping-insights">
            <div className="cl-ping-card-title">{t('Connection')}</div>
            <svg className="cl-ping-graph" width={W} height={H + 14} viewBox={`0 0 ${W} ${H + 14}`} role="img"
                aria-label={t('Ping over the last few minutes')}>
                {[0, 0.5, 1].map(f => (
                    <g key={f}>
                        <line x1={0} x2={plotW} y1={H - 2 - f * (H - 6)} y2={H - 2 - f * (H - 6)} className="cl-ping-grid" />
                        <text x={plotW + 4} y={H - 2 - f * (H - 6) + 3} className="cl-ping-axis">{Math.round(scaleMax * f)}</text>
                    </g>
                ))}
                {paths.map((p, i) => (
                    p.includes(' ')
                        ? <polyline key={i} points={p} className="cl-ping-line" style={{ stroke: pingTone(sum.lastMs) }} />
                        : <circle key={i} cx={p.split(',')[0]} cy={p.split(',')[1]} r={1.6} style={{ fill: pingTone(sum.lastMs) }} />
                ))}
                {h.length > 0 && (
                    <>
                        <text x={0} y={H + 12} className="cl-ping-axis">{clock(now - spanMs)}</text>
                        <text x={plotW} y={H + 12} className="cl-ping-axis" textAnchor="end">{clock(now)}</text>
                    </>
                )}
                {h.length === 0 && <text x={plotW / 2} y={H / 2 + 3} className="cl-ping-axis" textAnchor="middle">{t('Measuring…')}</text>}
            </svg>
            {serverName && (
                <div className="cl-ping-card-server">
                    <span className="font-mono">{serverName}</span>
                    {city && <span className="cl-ping-card-city">{city}</span>}
                </div>
            )}
            <dl className="cl-ping-stats">
                <dt>{t('Average ping')}</dt><dd>{ms(sum.avgMs)}</dd>
                <dt>{t('Last ping')}</dt><dd style={{ color: pingTone(sum.lastMs) }}>{ms(sum.lastMs)}</dd>
                <dt>{t('Packet loss')}</dt><dd>{sum.lossPercent === null ? t('—') : t('{pct}%', { pct: sum.lossPercent.toFixed(1) })}</dd>
            </dl>
            {encryption === 'encrypted' && (
                <div className="cl-ping-e2ee" data-state="ok"><Lock aria-hidden="true" />{t('End-to-end encrypted')}</div>
            )}
            {encryption === 'degraded' && (
                <div className="cl-ping-e2ee" data-state="warn"><ShieldAlert aria-hidden="true" />{t('Encrypted, key changes paused')}</div>
            )}
            {encryption === 'mixed' && (
                <div className="cl-ping-e2ee" data-state="warn"><ShieldAlert aria-hidden="true" />{t('Not everyone here is encrypted')}</div>
            )}
        </div>
    );
};
