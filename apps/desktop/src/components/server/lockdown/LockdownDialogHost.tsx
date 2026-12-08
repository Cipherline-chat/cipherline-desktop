import { useEffect, useState } from 'react';
import { Lock, ShieldAlert, X } from 'lucide-react';
import { ClButton } from '../../cl';
import { SAFETY_ALERT_EVENT, type SafetyAlertDetail } from '../../../utils/safety';
import { LiftLockdownSheet, LockdownSheet } from './LockdownSheet';
import { LOCKDOWN_LIFT_EVENT, LOCKDOWN_OPEN_EVENT, openLockdownDialog, openModMode, type LockdownOpenDetail } from './lockdownBus';
import '../../../styles/mod-lockdown.css';
import { t } from '../../../i18n';

/**
 * Mounted ONCE (Dashboard). Hosts the lockdown dialogs for `openLockdownDialog(serverId)` / `openLiftLockdownDialog(serverId)` from
 * anywhere (the Moderation screen, the chat strip's End lockdown, the raid card), and turns the moderators' raid alert
 * (`server:safety_alert` raid_detected, sent only to people who can act) into a card with "Open Moderation" (its Live tab) and "Lock down".
 */
interface ServerLite { server_id: string; name: string }

export function LockdownDialogHost({ token, servers, onOpenModInbox, onChanged }: {
    token: string | null;
    servers: ServerLite[];
    /** Fallback for "Open Mod mode" when no Mod mode host claims the request. */
    onOpenModInbox?: (serverId: string) => void;
    onChanged?: (serverId: string) => void;
}) {
    const [start, setStart] = useState<string | null>(null);
    const [lift, setLift] = useState<string | null>(null);
    const [raid, setRaid] = useState<{ serverId: string; joins?: number; locked: boolean } | null>(null);

    useEffect(() => {
        const o = (ev: Event) => { const d = (ev as CustomEvent<LockdownOpenDetail>).detail; if (d?.serverId) setStart(d.serverId); };
        const l = (ev: Event) => { const d = (ev as CustomEvent<LockdownOpenDetail>).detail; if (d?.serverId) setLift(d.serverId); };
        const a = (ev: Event) => {
            const d = (ev as CustomEvent<SafetyAlertDetail>).detail;
            if (d?.kind === 'raid_detected') setRaid({ serverId: d.server_id, joins: d.joins_last_minute, locked: d.auto === true });
        };
        window.addEventListener(LOCKDOWN_OPEN_EVENT, o);
        window.addEventListener(LOCKDOWN_LIFT_EVENT, l);
        window.addEventListener(SAFETY_ALERT_EVENT, a);
        return () => { window.removeEventListener(LOCKDOWN_OPEN_EVENT, o); window.removeEventListener(LOCKDOWN_LIFT_EVENT, l); window.removeEventListener(SAFETY_ALERT_EVENT, a); };
    }, []);

    const nameOf = (id: string | null) => servers.find(s => s.server_id === id)?.name ?? 'this server';
    return (
        <>
            {raid && (
                <RaidAlertCard serverName={nameOf(raid.serverId)} joins={raid.joins} locked={raid.locked}
                    onModMode={() => { if (!openModMode(raid.serverId)) onOpenModInbox?.(raid.serverId); setRaid(null); }}
                    onLockdown={raid.locked ? undefined : () => { openLockdownDialog(raid.serverId); setRaid(null); }}
                    onDismiss={() => setRaid(null)} />
            )}
            {start && <LockdownSheet open onClose={() => setStart(null)} serverId={start} serverName={nameOf(start)} token={token} onChanged={() => onChanged?.(start)} />}
            {lift && <LiftLockdownSheet open onClose={() => setLift(null)} serverId={lift} token={token} onChanged={() => onChanged?.(lift)} />}
        </>
    );
}

/** Presentational raid card (LockdownSheet.render.test.ts covers its words). */
export function RaidAlertCard({ serverName, joins, locked, onModMode, onLockdown, onDismiss }: {
    serverName: string; joins?: number; locked: boolean; onModMode: () => void; onLockdown?: () => void; onDismiss: () => void;
}) {
    return (
        <div className="ld-raid" role="alert" data-testid="raid-alert">
            <span className="ld-raid-ico" aria-hidden="true"><ShieldAlert size={18} /></span>
            <span className="ld-raid-title">{t('Raid detected in {serverName}', { serverName })}</span>
            <span className="ld-raid-sub">{(joins ? (locked ? t('{joins} joins in the last minute. It locked down automatically with your saved settings.', { joins }) : t('{joins} joins in the last minute. Nothing has been locked yet.', { joins })) : (locked ? t('It locked down automatically with your saved settings.') : t('Nothing has been locked yet.')))}</span>
            <span className="ld-raid-actions">
                <ClButton size="sm" onClick={onModMode}>{t('Open Moderation')}</ClButton>
                {onLockdown && <ClButton size="sm" variant="danger" onClick={onLockdown}><Lock size={13} style={{ marginRight: 6 }} />{t('Lock down')}</ClButton>}
                <ClButton size="sm" variant="ghost" onClick={onDismiss} aria-label={t('Dismiss')}><X size={14} /></ClButton>
            </span>
        </div>
    );
}
