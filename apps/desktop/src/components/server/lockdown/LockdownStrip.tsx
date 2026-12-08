import { useEffect, useState } from 'react';
import { Lock, ShieldAlert } from 'lucide-react';
import { ClButton } from '../../cl';
import { formatWhen } from '../../../utils/modState/formatUntil';
import * as copy from '../../../utils/modState/copy';
import { lockedByText, memberLockdownSentence, modLockdownSummary } from '../../../utils/lockdownPlan';
import { useLockdownDetail, type LockdownDetail } from './lockdownModStore';
import { openLiftLockdownDialog, openModMode } from './lockdownBus';
import '../../../styles/mod-lockdown.css';
import * as i18n from '../../../i18n';

/**
 * The lockdown bar at the top of a server chat (ChatPane renders it while the server is locked down). LOCKDOWN MODE (owner 2026-12-01:
 * "lockdown mode could be kinda cool where the whole server turns red ... need a easier way to find the end lockdown button"):
 *
 *   moderator  a red bar: what is locked, who / when / until, and two buttons that are always in sight: "Moderation" (the Moderation
 *              screen on its Live tab: joins, suspects and bulk actions, with the same bar on top) and a solid red "End lockdown".
 *   member     said ONCE (owner's UX round 2026-12-02, mark 29: "drop the top red banner, keep the bottom bar"). When the bar in the
 *              message box's place already says it (only staff can chat, or this channel is paused), nothing shows up here; the lock
 *              badge on the server icon stays. Only a lockdown the bottom bar does not mention (new members can't join, slower chat)
 *              keeps a top line for members, so it is said once rather than not at all.
 */
export function LockdownStrip({ serverId, serverName, until, saidBelow = false }: { serverId: string; serverName: string; until: number | null; saidBelow?: boolean }) {
    const d = useLockdownDetail(serverId);
    // "Ends in 12 min" stays roughly right without re-rendering the chat every second.
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(t); }, []);
    return <LockdownStripView serverId={serverId} serverName={serverName} until={until} now={now} detail={d} saidBelow={saidBelow} />;
}

/** Presentational (LockdownSheet.render.test.ts). `saidBelow`: the member's message-box bar already explains this lockdown. */
export function LockdownStripView({ serverId, serverName, until, now, detail, saidBelow = false, onLift, onOpenMode }: {
    serverId: string; serverName: string; until: number | null; now: number; detail: LockdownDetail | null; saidBelow?: boolean;
    onLift?: () => void; onOpenMode?: () => void;
}) {
    if (detail?.can_lift) {
        const by = lockedByText(detail.started_by_name ?? null, detail.started_at ?? null, detail.auto === true, (iso) => formatWhen(iso, now));
        return (
            <div className="ld-bar is-mod" role="status" data-testid="lockdown-mod-banner">
                <span className="ld-bar-ico" aria-hidden="true"><Lock size={15} /></span>
                <span className="ld-bar-text">
                    <b>{i18n.t('Locked down')}</b>
                    <span>{modLockdownSummary(detail)}</span>
                    <small>{by} · {copy.lockdownEnds(until, now)}</small>
                </span>
                <span className="ld-bar-actions">
                    <ClButton size="sm" variant="ghost" onClick={onOpenMode ?? (() => { openModMode(serverId, 'lockdown_bar'); })}>
                        <ShieldAlert size={14} style={{ marginRight: 6 }} aria-hidden="true" />{i18n.t('Moderation')}</ClButton>
                    <ClButton size="sm" variant="danger" onClick={onLift ?? (() => openLiftLockdownDialog(serverId))} data-testid="lockdown-end">{i18n.t('End lockdown')}</ClButton>
                </span>
            </div>
        );
    }
    // Members: said once (mark 29). The bottom bar has it: nothing up here.
    if (saidBelow) return null;
    return (
        <div className="ld-bar" role="status" data-testid="lockdown-banner">
            <span className="ld-bar-ico" aria-hidden="true"><Lock size={15} /></span>
            <span className="ld-bar-text">
                <b>{i18n.t('{serverName} is locked down', { serverName })}</b>
                <span>{memberLockdownSentence(detail)}</span>
            </span>
            <span className="ld-bar-when">{copy.lockdownEnds(until, now)}</span>
        </div>
    );
}
