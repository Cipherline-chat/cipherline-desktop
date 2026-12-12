import React, { useMemo } from 'react';
import { pingColor } from '../../hooks/useCallStats';
import type { CallStats } from '../../hooks/useCallStats';
import { SignalBars, signalQuality } from './CallStatsPill';
import { useClTooltip } from '../cl/useClTooltip';
import { describeCallServer } from '../../utils/callServers';
import { t } from '../../i18n';

/**
 * The local user's signal bars + ping, with a hover / keyboard-focus tooltip naming the call server they are
 * connected to ("CL-East-01 · New York"). One component for every place the ping shows (call sidebar row,
 * server Calls panel, floating huddle card, joining placeholder) so they cannot drift apart.
 *
 * `stats` null = not connected yet (the instant-join placeholder): the readout shows "—" and the tooltip says it
 * is still connecting.
 */
export const PingReadout: React.FC<{ stats: CallStats | null | undefined; className?: string }> = ({ stats, className = '' }) => {
    const pingMs = stats?.pingMs ?? null;
    const packetLossPercent = stats?.packetLossPercent ?? null;
    const serverUrl = stats?.serverUrl ?? null;
    const { bars, color } = signalQuality(pingMs, packetLossPercent);
    const server = describeCallServer(serverUrl);

    // Memoised on the values it shows: useClTooltip re-measures when the node identity changes.
    const tip = useMemo(() => (
        <div className="flex flex-col gap-0.5" data-testid="ping-server-tooltip">
            <span className="text-[10px] uppercase tracking-wide opacity-60 font-semibold">{t('Call server')}</span>
            {server ? (
                <>
                    <span className="font-mono text-[12.5px] font-bold">{server.name}</span>
                    {server.city && <span className="opacity-75">{server.city}</span>}
                </>
            ) : (
                <span className="opacity-75">{t('Connecting…')}</span>
            )}
            {pingMs !== null && (
                <span className="opacity-60 font-mono text-[10.5px] tabular-nums">
                    {(packetLossPercent !== null ? t('{pingMs} ms ping · {packetLossPercent}% loss', { pingMs, packetLossPercent }) : t('{pingMs} ms ping', { pingMs }))}
                </span>
            )}
        </div>
    ), [server?.name, server?.city, pingMs, packetLossPercent]); // eslint-disable-line react-hooks/exhaustive-deps -- keyed on the shown values, not the per-render `server` object

    const { anchorProps, tooltip, describedBy } = useClTooltip(tip, { wide: true });
    const label = server
        ? (server.city ? (pingMs !== null ? t('Call server {serverName}, {city}, {pingMs} milliseconds ping', { serverName: server.name, city: server.city, pingMs }) : t('Call server {serverName}, {city}', { serverName: server.name, city: server.city })) : (pingMs !== null ? t('Call server {serverName}, {pingMs} milliseconds ping', { serverName: server.name, pingMs }) : t('Call server {serverName}', { serverName: server.name })))
        : t('Call server: connecting');

    return (
        <>
            <div
                {...anchorProps}
                tabIndex={0}
                role="note"
                aria-label={label}
                aria-describedby={describedBy}
                className={`flex items-center gap-1 shrink-0 cursor-default rounded outline-none focus-visible:ring-1 focus-visible:ring-pure-white/40 ${className}`}
                data-testid="ping-readout"
            >
                <SignalBars bars={bars} color={color} />
                <span className={`text-[10px] font-mono tabular-nums ${pingColor(pingMs)}`}>
                    {(pingMs !== null ? t('{pingMs}ms', { pingMs }) : t('—'))}
                </span>
            </div>
            {tooltip}
        </>
    );
};

/**
 * DM / group calls have no participant row with a ping on it, so the call view carries the readout in its own
 * top-right corner (owner, 2026-12-09: the old line centred above the call buttons, "20ms CL-Central-01 · Central US",
 * looked bad there; he marked the top right of the call). Only the bars + ping show; the server's name and city
 * are in PingReadout's hover / focus tooltip.
 *
 * Absolutely placed inside the call view's root (`relative`) and sized to sit wholly inside the tile area's top
 * padding (SidebarConference / JoiningCallView `pt-5`), so it never overlaps a tile or a video's corner chrome.
 * Rendered from the first frame of the joining view with `stats` null ("—") so nothing moves at the hand-over.
 */
export const CallPingCorner: React.FC<{ stats: CallStats | null | undefined }> = ({ stats }) => (
    <div className="absolute top-[3px] right-3 z-20 flex items-center" data-testid="call-ping-corner">
        <PingReadout stats={stats} className="px-1 py-px" />
    </div>
);
