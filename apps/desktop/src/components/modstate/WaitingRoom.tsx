/**
 * Two member-side pieces for servers you are NOT (or no longer) inside (SPEC 9.3 rail rows):
 *   RailGhostTiles   a DASHED tile for each join request a moderator has not decided yet, a GREYED tile for a server that just removed you
 *                    (only if it was on screen; until you dismiss it, leave its page, or a day passes), and a GREYED tile for a request a moderator turned down (stays until
 *                    "Got it", for the day the API keeps it). Same initials as the member tile (serverAbbreviation: "NC" for Northwind
 *                    Community, never "NO"), owner 2026-12-02
 *   WaitingRoomPage  what opening the dashed tile shows: where you stand, what moderators can see, and a way to withdraw; for a
 *                    turned-down request, that they didn't accept it this time, what that means, and when you can ask again
 * Wait / closed tones, never red; the server decides everything, this only explains.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Check, DoorClosed, Hourglass, Home as HomeIcon, Undo2, X } from 'lucide-react';
import { memberStateStore, removedTiles, REMOVED_TILE_MS } from '../../utils/modState/memberStateStore';
import { isDenied, type WaitingEntry } from '../../utils/modState/waitingStore';
import { useWaitingEntries } from '../../hooks/useWaiting';
import * as copy from '../../utils/modState/copy';
import { formatDayTime } from '../../utils/modState/formatUntil';
import { serverAbbreviation } from '../../utils/serverAbbreviation';
import { ModStateButton, ModStateFacts, ModStatePage } from './ModState';
import { t } from '../../i18n';


const TILE: React.CSSProperties = { width: 44, height: 44, borderRadius: 12, display: 'grid', placeItems: 'center', fontFamily: 'var(--cl-font-display)', fontWeight: 600, fontSize: 14, cursor: 'pointer', position: 'relative', flex: 'none', padding: 0 };

export function RailGhostTiles({ memberServerIds, activeServerId, onOpen, onDismissRemoved, now: nowProp }: {
    /** Servers already in the rail: a removed or waiting server that is also here is not drawn twice. */
    memberServerIds: ReadonlySet<string>;
    activeServerId: string | null;
    onOpen: (serverId: string, serverName: string) => void;
    onDismissRemoved: (serverId: string) => void;
    now?: number;
}) {
    const removed = useSyncExternalStore(memberStateStore.subscribe, () => memberStateStore.get().removed, () => memberStateStore.get().removed);
    const waiting = useWaitingEntries();
    // Re-render when the oldest removed tile runs out of its day.
    const [tick, setTick] = useState(() => Date.now());
    const now = nowProp ?? Math.max(tick, ...Object.values(removed).map((r) => r.at));
    const gone = removedTiles(removed, memberServerIds, now);
    const next = gone.length ? Math.min(...gone.map((r) => r.at)) + REMOVED_TILE_MS : null;
    useEffect(() => {
        if (next === null) return;
        const id = setTimeout(() => setTick(Date.now()), Math.max(0, next - Date.now()) + 50);
        return () => clearTimeout(id);
    }, [next]);
    const wait = waiting.filter((w) => !memberServerIds.has(w.serverId) && !isDenied(w));
    const denied = waiting.filter((w) => !memberServerIds.has(w.serverId) && isDenied(w) && !w.seen);
    if (!gone.length && !wait.length && !denied.length) return null;
    return (
        <>
            {gone.map((r) => (
                <div key={`gone-${r.serverId}`} className="group" style={{ position: 'relative', flex: 'none' }}>
                    <button type="button" onClick={() => onOpen(r.serverId, r.serverName)} data-testid="rail-removed-tile"
                        aria-label={t('{serverName}: you were removed. Open the explanation', { serverName: r.serverName })} title={t('{serverName}: you were removed. Only you see this.', { serverName: r.serverName })}
                        aria-current={activeServerId === r.serverId ? 'true' : undefined}
                        style={{ ...TILE, background: 'var(--cl-surface)', color: 'var(--cl-faint)', border: `1.5px solid ${activeServerId === r.serverId ? 'var(--cl-border-strong)' : 'transparent'}`, filter: 'grayscale(1)', opacity: 0.55 }}>
                        {serverAbbreviation(r.serverName)}
                    </button>
                    <button type="button" onClick={() => onDismissRemoved(r.serverId)} data-testid="rail-removed-dismiss" aria-label={t('Dismiss')} title={t('Dismiss')}
                        className="absolute -top-1 -right-1 z-10 flex items-center justify-center rounded-full opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                        style={{ width: 18, height: 18, padding: 0, cursor: 'pointer', background: 'var(--cl-elev-2)', color: 'var(--cl-text)', border: '2px solid var(--cl-abyss)' }}>
                        <X size={10} strokeWidth={3} aria-hidden="true" />
                    </button>
                </div>
            ))}
            {denied.map((w) => (
                <button key={`denied-${w.id}`} type="button" onClick={() => onOpen(w.serverId, w.serverName)} data-testid="rail-denied-tile"
                    aria-label={t('{serverName}: your request wasn’t accepted. Open the explanation', { serverName: w.serverName })} title={t('{serverName} didn’t accept your request this time. Only you see this.', { serverName: w.serverName })}
                    aria-current={activeServerId === w.serverId ? 'true' : undefined}
                    style={{ ...TILE, background: 'var(--cl-surface)', color: 'var(--cl-faint)', border: `1.5px solid ${activeServerId === w.serverId ? 'var(--cl-border-strong)' : 'transparent'}` }}>
                    <span style={{ opacity: 0.6 }}>{serverAbbreviation(w.serverName)}</span>
                    <span aria-hidden="true" className="absolute -bottom-1 -right-1 flex items-center justify-center rounded-full"
                        style={{ width: 16, height: 16, background: 'var(--cl-elev-2)', color: 'var(--cl-muted)', border: '2px solid var(--cl-abyss)' }}>
                        <DoorClosed size={9} strokeWidth={2.75} />
                    </span>
                </button>
            ))}
            {wait.map((w) => (
                <button key={`wait-${w.id}`} type="button" onClick={() => onOpen(w.serverId, w.serverName)} data-testid="rail-waiting-tile"
                    aria-label={t('{serverName}: waiting for approval. Open the waiting room', { serverName: w.serverName })} title={t('{serverName}: waiting for approval. Only you see this.', { serverName: w.serverName })}
                    aria-current={activeServerId === w.serverId ? 'true' : undefined}
                    style={{ ...TILE, background: 'transparent', color: 'var(--cl-glow-text)', border: '2px dashed color-mix(in srgb, var(--cl-glow) 60%, var(--cl-border))' }}>
                    {serverAbbreviation(w.serverName)}
                    <span aria-hidden="true" className="absolute -bottom-1 -right-1 flex items-center justify-center rounded-full"
                        style={{ width: 16, height: 16, background: 'var(--cl-glow)', color: 'var(--cl-on-lume)', border: '2px solid var(--cl-abyss)' }}>
                        <Hourglass size={9} strokeWidth={2.75} />
                    </span>
                </button>
            ))}
        </>
    );
}

export function WaitingRoomPage({ entry, onHome, onWithdraw, onSeen, busy = false, error = null, now: nowProp }: {
    entry: WaitingEntry; onHome: () => void; onWithdraw: () => void;
    /** Turned down: "Got it" (the rail tile goes; the invite card and the join dialog keep saying so). */
    onSeen?: () => void;
    busy?: boolean; error?: string | null; now?: number;
}) {
    const [now] = useState(() => nowProp ?? Date.now());
    if (isDenied(entry)) {
        const rows: Array<[string, React.ReactNode]> = [
            ...(entry.since !== null ? [['Asked', formatDayTime(entry.since, now)] as [string, React.ReactNode]] : []),
            ...(entry.decidedAt ? [['Answered', formatDayTime(entry.decidedAt, now)] as [string, React.ReactNode]] : []),
        ];
        return (
            <ModStatePage tone="closed" serverName={entry.serverName} icon={<DoorClosed size={24} />} testId="ms-denied-page" dim
                title={copy.deniedTitle(entry.serverName)} lead={copy.DENIED_LEAD} facts={rows.length ? <ModStateFacts rows={rows} /> : undefined}
                actions={<>
                    <ModStateButton onClick={onHome}><HomeIcon size={14} aria-hidden="true" /> {' '}{t('Go to Home')}</ModStateButton>
                    <ModStateButton primary onClick={onSeen ?? onHome}><Check size={14} aria-hidden="true" /> {' '}{t('Got it')}</ModStateButton>
                </>}
                foot={copy.deniedFoot(entry.decidedAt, now)} />
        );
    }
    const rows: Array<[string, React.ReactNode]> = [
        ...(entry.since !== null ? [['Asked', formatDayTime(entry.since, now)] as [string, React.ReactNode]] : []),
        ['They can see', 'Your username, how old your account is, and whether your email is verified'],
        ['Until they decide', 'You can’t see the server. Nothing else of yours is shared'],
    ];
    return (
        <ModStatePage tone="wait" serverName={entry.serverName} icon={<Hourglass size={24} />} testId="ms-waiting-page"
            title={copy.waitingTitle} lead={copy.waitingLead(entry.serverName)} facts={<ModStateFacts rows={rows} />}
            actions={<>
                <ModStateButton onClick={onWithdraw} disabled={busy}><Undo2 size={14} aria-hidden="true" /> {(busy ? t('Withdrawing…') : t('Withdraw my request'))}</ModStateButton>
                <ModStateButton primary onClick={onHome}><HomeIcon size={14} aria-hidden="true" /> {' '}{t('Go to Home')}</ModStateButton>
            </>}
            foot={error ?? copy.WAITING_FOOT} />
    );
}
