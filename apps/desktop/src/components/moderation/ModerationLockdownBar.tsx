import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Lock } from 'lucide-react';
import { ClMenu, ClMenuItem } from '../cl';
import { useToast } from '../../contexts/ToastContext';
import { apiUrl } from '../../utils/apiPath';
import { formatWhen } from '../../utils/modState/formatUntil';
import { lockdownEnds } from '../../utils/modState/copy';
import { lockedByText, modLockdownSummary } from '../../utils/lockdownPlan';
import { EXTEND_OPTIONS } from '../server/safety/HomeParts';
import { openLiftLockdownDialog } from '../server/lockdown/lockdownBus';
import { setLockdownActive, useLockdownDetail, useLockdownState, type LockdownDetail } from '../server/lockdown/lockdownModStore';
import { extendErrorText, extendedText } from './moderationModel';
import * as i18n from '../../i18n';

/**
 * The bar across the top of BOTH Moderation tabs while the server is locked down (mark 30: "this bar becomes the top bar of the merged
 * Moderation screen"): what is locked, who locked it and when it ends, with Extend and End lockdown always in sight. Extend is the
 * existing `POST servers/:sid/lockdown/extend` (Server Settings -> Safety uses the same route and options); End opens the one lift
 * confirm (LockdownDialogHost). The server re-checks both; `server:lockdown` then moves the end time for every member.
 */
export function ModerationLockdownBar({ serverId, token, canLock }: { serverId: string; token: string | null; canLock: boolean }) {
    const toast = useToast();
    const state = useLockdownState(serverId);
    const detail = useLockdownDetail(serverId);
    // "Ends 10:24 PM" stays right without re-rendering the screen every second.
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(t); }, []);
    const [busy, setBusy] = useState(false);

    if (!state.on) return null;
    const canEnd = detail?.can_lift ?? canLock;
    const extend = async (minutes: number) => {
        if (!token || busy) return;
        setBusy(true);
        try {
            const r = await axios.post(apiUrl`/servers/${serverId}/lockdown/extend`, { minutes }, { headers: { Authorization: `Bearer ${token}` } });
            const until = typeof r.data?.until === 'string' ? Date.parse(r.data.until) : NaN;
            // The `server:lockdown` event says the same a moment later; this just moves the time on screen at once.
            if (Number.isFinite(until)) setLockdownActive(serverId, until);
            toast.push({ kind: 'success', message: extendedText(minutes) });
        } catch (e) {
            const res = (e as { response?: { status?: number; data?: { code?: string } } })?.response;
            toast.push({ kind: 'error', message: extendErrorText(res?.status, res?.data?.code) });
        } finally { setBusy(false); }
    };
    return (
        <ModerationLockdownBarView
            until={state.until} now={now} detail={detail} busy={busy}
            onEnd={canEnd ? () => openLiftLockdownDialog(serverId) : undefined}
            onExtend={canLock && state.until !== null ? (m) => void extend(m) : undefined}
        />
    );
}

/** Presentational (ModerationScreen.render.test.ts). `onExtend` absent = no Extend (no right, or a lockdown with no end time). */
export function ModerationLockdownBarView({ until, now, detail, busy = false, onEnd, onExtend }: {
    until: number | null; now: number; detail: LockdownDetail | null; busy?: boolean;
    onEnd?: () => void; onExtend?: (minutes: number) => void;
}) {
    const [open, setOpen] = useState(false);
    const extendRef = useRef<HTMLButtonElement>(null);
    const what = detail ? modLockdownSummary(detail) : 'Joins and chat are restricted';
    const by = lockedByText(detail?.started_by_name ?? null, detail?.started_at ?? null, detail?.auto === true, (iso) => formatWhen(iso, now));
    return (
        <div className="ld-bar is-mod mod-screen-ldbar" role="status" data-testid="moderation-lockdown-bar">
            <span className="ld-bar-ico" aria-hidden="true"><Lock size={15} /></span>
            <span className="ld-bar-text">
                <b>{i18n.t('Locked down')}</b>
                <span data-testid="moderation-lockdown-what">{what}</span>
                <small data-testid="moderation-lockdown-who">{by} · {lockdownEnds(until, now)}</small>
            </span>
            {(onExtend || onEnd) && (
                <span className="ld-bar-actions">
                    {onExtend && (
                        <>
                            <button
                                ref={extendRef} type="button" className="rv-btn" disabled={busy} onClick={() => setOpen(o => !o)}
                                aria-haspopup="menu" aria-expanded={open} data-testid="moderation-extend"
                            >
                                {(busy ? i18n.t('Extending…') : i18n.t('Extend…'))}
                            </button>
                            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={extendRef} align="end" label={i18n.t('Extend the lockdown')} focusFirst contentWidth={200}>
                                {EXTEND_OPTIONS.map(o => (
                                    <ClMenuItem key={o.minutes} role="menuitem" onSelect={() => { setOpen(false); onExtend(o.minutes); }}>{o.label}</ClMenuItem>
                                ))}
                            </ClMenu>
                        </>
                    )}
                    {onEnd && <button type="button" className="rv-btn is-solid-danger" onClick={onEnd} data-testid="moderation-end-lockdown">{i18n.t('End lockdown')}</button>}
                </span>
            )}
        </div>
    );
}
