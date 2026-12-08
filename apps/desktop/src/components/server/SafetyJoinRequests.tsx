import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { UserCheck, RefreshCw, Check, X } from 'lucide-react';
import { ClButton, ClConfirm } from '../cl';
import { useToast } from '../../contexts/ToastContext';
import { apiUrl } from '../../utils/apiPath';
import { ageLabel as relAge } from '../../utils/modReports';
import { SAFETY_ALERT_EVENT, type JoinRequestRow, type SafetyAlertDetail } from '../../utils/safety';
import { t } from '../../i18n';

/**
 * The approval queue (plan 4.2), shown on Safety and on the Moderation desk. People waiting here are NOT
 * members: they hold no channel keys and appear in no roster until a moderator approves them.
 *
 * Privacy (owner decision 7): a moderator sees only things about the applicant's OWN account (how old it
 * is, whether the email is verified) and why they are waiting. Never an IP, a device, or "shares a network
 * with a banned account".
 *
 * New requests arrive as a `server:safety_alert` poke (kind join_request); the list is refetched.
 */
const CARD = 'dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-4 space-y-3';

const REASON: Record<string, string> = {
    approval_required: 'This server asks every new member to be approved',
    lockdown: 'The server is in lockdown',
    gate_age: 'Account is newer than the server allows',
    gate_email: 'Email address not verified',
};

export function SafetyJoinRequests({ serverId, token, onCount }: { serverId: string; token: string | null; onCount?: (n: number) => void }) {
    const toast = useToast();
    const [rows, setRows] = useState<JoinRequestRow[] | null>(null);
    const [failed, setFailed] = useState<'forbidden' | 'error' | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [bulk, setBulk] = useState<'approve' | 'deny' | null>(null);
    const [bulkBusy, setBulkBusy] = useState(false);

    const load = useCallback(async () => {
        if (!token) return;
        try {
            const res = await axios.get(apiUrl`/servers/${serverId}/join-requests`, { headers: { Authorization: `Bearer ${token}` } });
            const list: JoinRequestRow[] = Array.isArray(res.data) ? res.data : [];
            setFailed(null); setRows(list); onCount?.(list.length);
        } catch (e) {
            setFailed((e as { response?: { status?: number } })?.response?.status === 403 ? 'forbidden' : 'error');
            setRows([]);
        }
    }, [serverId, token, onCount]);

    useEffect(() => { void load(); }, [load]);

    useEffect(() => {
        const h = (ev: Event) => {
            const d = (ev as CustomEvent<SafetyAlertDetail>).detail;
            if (d?.server_id === serverId && d.kind === 'join_request') void load();
        };
        window.addEventListener(SAFETY_ALERT_EVENT, h);
        return () => window.removeEventListener(SAFETY_ALERT_EVENT, h);
    }, [serverId, load]);

    const decide = async (id: string, decision: 'approve' | 'deny') => {
        if (!token || busyId) return;
        setBusyId(id);
        try {
            await axios.post(apiUrl`/servers/${serverId}/join-requests/${id}/decide`, { decision }, { headers: { Authorization: `Bearer ${token}` } });
            toast.push({ kind: 'success', message: decision === 'approve' ? t('Approved. They are in.') : t('Request declined.') });
            await load();
        } catch (e) {
            const r = (e as { response?: { status?: number; data?: { message?: string } } })?.response;
            toast.push({ kind: 'error', message: r?.status === 404 ? t('Someone else already decided that one.') : r?.status === 429 ? t('Slow down a moment.') : r?.data?.message ?? t('Could not save that decision.') });
            await load();
        } finally { setBusyId(null); }
    };

    const decideAll = async (decision: 'approve' | 'deny') => {
        if (!token || bulkBusy || !rows?.length) return;
        setBulkBusy(true);
        try {
            const res = await axios.post(apiUrl`/servers/${serverId}/join-requests/decide`, { decision, ids: rows.slice(0, 100).map(r => r.id) }, { headers: { Authorization: `Bearer ${token}` } });
            toast.push({ kind: 'success', message: (decision === 'approve' ? t('{value} approved', { value: res.data?.decided ?? 0 }) : t('{value} declined', { value: res.data?.decided ?? 0 })) });
            setBulk(null);
            await load();
        } catch (e) {
            const r = (e as { response?: { status?: number } })?.response;
            toast.push({ kind: 'error', message: r?.status === 429 ? t('Bulk actions are limited to 2 a minute.') : t('Could not finish that.') });
            setBulk(null);
        } finally { setBulkBusy(false); }
    };

    return (
        <section className={CARD} aria-labelledby="safety-joins-h" data-testid="safety-join-requests">
            <div className="flex items-center gap-2">
                <UserCheck size={16} aria-hidden="true" />
                <h3 id="safety-joins-h" className="text-sm font-semibold text-cl-text flex-1">
                    {(rows && rows.length > 0 ? t('Waiting to join ({count})', { count: rows.length }) : t('Waiting to join'))}
                </h3>
                <ClButton size="sm" variant="ghost" onClick={() => { setRows(null); void load(); }} aria-label={t('Refresh join requests')}><RefreshCw size={14} /></ClButton>
            </div>
            <p className="text-xs text-cl-faint">
                {t('People here have not joined yet and can see nothing in the server. You see their name and how old their account is, nothing more.')}</p>

            {rows === null && <div className="flex justify-center py-4" role="status" aria-label={t('Loading join requests')}><div className="w-5 h-5 border-2 border-cl-border border-t-cl-lume rounded-full animate-spin" /></div>}
            {failed === 'forbidden' && <p className="text-sm text-cl-faint text-center py-3" role="alert">{t('You need permission to kick members to review join requests.')}</p>}
            {failed === 'error' && (
                <div className="text-center py-3 space-y-2" role="alert">
                    <p className="text-sm text-cl-faint">{t('Could not load join requests.')}</p>
                    <ClButton size="sm" variant="ghost" onClick={() => { setRows(null); void load(); }}>{t('Try again')}</ClButton>
                </div>
            )}
            {rows !== null && !failed && rows.length === 0 && <p className="text-sm text-cl-faint text-center py-3">{t('Nobody is waiting. Nice and quiet.')}</p>}

            {rows !== null && rows.length > 1 && (
                <div className="flex gap-2">
                    <ClButton size="sm" onClick={() => setBulk('approve')}><Check size={13} /> {' '}{t('Approve all {count}', { count: rows.length })}</ClButton>
                    <ClButton size="sm" variant="ghost" onClick={() => setBulk('deny')}><X size={13} /> {' '}{t('Decline all')}</ClButton>
                </div>
            )}

            <ul className="space-y-2" aria-label={t('People waiting to join')}>
                {(rows ?? []).map(r => {
                    const busy = busyId === r.id;
                    return (
                        <li key={r.id} className="px-3 py-2.5 bg-cl-raise/20 border border-cl-border rounded-xl space-y-2" data-testid="join-request-row">
                            <div className="min-w-0">
                                <p className="text-sm text-cl-text font-medium break-words">{r.username ?? t('Someone')}{r.discriminator ? <span className="text-cl-faint"> #{String(r.discriminator).padStart(4, '0')}</span> : null}</p>
                                <p className="text-xs text-cl-faint break-words">
                                    {REASON[r.reason] ?? t('Waiting for approval')} {' '}{(r.email_verified ? t('· account created {account_created_at} · asked {created_at}', { account_created_at: relAge(r.account_created_at), created_at: relAge(r.created_at) }) : t('· account created {account_created_at} · email not verified · asked {created_at}', { account_created_at: relAge(r.account_created_at), created_at: relAge(r.created_at) }))}
                                </p>
                            </div>
                            <div className="flex gap-2">
                                <ClButton size="sm" disabled={busy} onClick={() => void decide(r.id, 'approve')}><Check size={13} /> {' '}{t('Approve')}</ClButton>
                                <ClButton size="sm" variant="ghost" disabled={busy} onClick={() => void decide(r.id, 'deny')}><X size={13} /> {' '}{t('Decline')}</ClButton>
                            </div>
                        </li>
                    );
                })}
            </ul>

            <ClConfirm
                open={bulk !== null}
                onClose={() => { if (!bulkBusy) setBulk(null); }}
                onConfirm={() => bulk && void decideAll(bulk)}
                danger={bulk === 'deny'}
                loading={bulkBusy}
                title={bulk === 'approve' ? t('Approve all {value}?', { value: rows?.length ?? 0 }) : t('Decline all {value}?', { value: rows?.length ?? 0 })}
                message={bulk === 'approve' ? t('Everyone in this list joins the server now.') : t('None of them will be let in. They can ask again with a new invite.')}
                confirmLabel={bulk === 'approve' ? t('Approve all') : t('Decline all')}
            />
        </section>
    );
}

