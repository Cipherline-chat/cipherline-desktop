/**
 * Two member-side pieces for servers you are NOT (or no longer) inside (SPEC 9.3 rail rows):
 *   RailGhostTiles   a DASHED tile for each join request a moderator has not decided yet, and a GREYED tile for a server that just removed you,
 *                    which stays until you leave its explanation page. Same initials as the member tile (serverAbbreviation: "NC" for
 *                    Northwind Community, never "NO"), owner 2026-12-02
 *   WaitingRoomPage  what opening the dashed tile shows: where you stand, what moderators can see, and a way to withdraw
 * Wait / closed tones, never red; the server decides everything, this only explains.
 */
import { useState, useSyncExternalStore } from 'react';
import { Hourglass, Home as HomeIcon, Undo2 } from 'lucide-react';
import { memberStateStore } from '../../utils/modState/memberStateStore';
import type { WaitingEntry } from '../../utils/modState/waitingStore';
import { useWaitingEntries } from '../../hooks/useWaiting';
import * as copy from '../../utils/modState/copy';
import { formatDayTime } from '../../utils/modState/formatUntil';
import { serverAbbreviation } from '../../utils/serverAbbreviation';
import { ModStateButton, ModStateFacts, ModStatePage } from './ModState';


const TILE: React.CSSProperties = { width: 44, height: 44, borderRadius: 12, display: 'grid', placeItems: 'center', fontFamily: 'var(--cl-font-display)', fontWeight: 600, fontSize: 14, cursor: 'pointer', position: 'relative', flex: 'none', padding: 0 };

export function RailGhostTiles({ memberServerIds, activeServerId, onOpen }: {
    /** Servers already in the rail: a removed or waiting server that is also here is not drawn twice. */
    memberServerIds: ReadonlySet<string>;
    activeServerId: string | null;
    onOpen: (serverId: string, serverName: string) => void;
}) {
    const removed = useSyncExternalStore(memberStateStore.subscribe, () => memberStateStore.get().removed, () => memberStateStore.get().removed);
    const waiting = useWaitingEntries();
    const gone = Object.values(removed).filter((r) => !memberServerIds.has(r.serverId));
    const wait = waiting.filter((w) => !memberServerIds.has(w.serverId));
    if (!gone.length && !wait.length) return null;
    return (
        <>
            {gone.map((r) => (
                <button key={`gone-${r.serverId}`} type="button" onClick={() => onOpen(r.serverId, r.serverName)} data-testid="rail-removed-tile"
                    aria-label={`${r.serverName}: you were removed. Open the explanation`} title={`${r.serverName}: you were removed. Only you see this.`}
                    aria-current={activeServerId === r.serverId ? 'true' : undefined}
                    style={{ ...TILE, background: 'var(--cl-surface)', color: 'var(--cl-faint)', border: `1.5px solid ${activeServerId === r.serverId ? 'var(--cl-border-strong)' : 'transparent'}`, filter: 'grayscale(1)', opacity: 0.55 }}>
                    {serverAbbreviation(r.serverName)}
                </button>
            ))}
            {wait.map((w) => (
                <button key={`wait-${w.id}`} type="button" onClick={() => onOpen(w.serverId, w.serverName)} data-testid="rail-waiting-tile"
                    aria-label={`${w.serverName}: waiting for approval. Open the waiting room`} title={`${w.serverName}: waiting for approval. Only you see this.`}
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

export function WaitingRoomPage({ entry, onHome, onWithdraw, busy = false, error = null, now: nowProp }: {
    entry: WaitingEntry; onHome: () => void; onWithdraw: () => void; busy?: boolean; error?: string | null; now?: number;
}) {
    const [now] = useState(() => nowProp ?? Date.now());
    const rows: Array<[string, React.ReactNode]> = [
        ...(entry.since !== null ? [['Asked', formatDayTime(entry.since, now)] as [string, React.ReactNode]] : []),
        ['They can see', 'Your username, how old your account is, and whether your email is verified'],
        ['Until they decide', 'You can’t see the server. Nothing else of yours is shared'],
    ];
    return (
        <ModStatePage tone="wait" serverName={entry.serverName} icon={<Hourglass size={24} />} testId="ms-waiting-page"
            title={copy.waitingTitle} lead={copy.waitingLead(entry.serverName)} facts={<ModStateFacts rows={rows} />}
            actions={<>
                <ModStateButton onClick={onWithdraw} disabled={busy}><Undo2 size={14} aria-hidden="true" /> {busy ? 'Withdrawing…' : 'Withdraw my request'}</ModStateButton>
                <ModStateButton primary onClick={onHome}><HomeIcon size={14} aria-hidden="true" /> Go to Home</ModStateButton>
            </>}
            foot={error ?? copy.WAITING_FOOT} />
    );
}

