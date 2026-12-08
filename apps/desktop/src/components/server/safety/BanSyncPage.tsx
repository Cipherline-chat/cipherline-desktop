import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Ban, RefreshCw, Users } from 'lucide-react';
import { ClButton, ClCheckbox, ClConfirm, ClSegment, ClToggle } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { formatDayTime } from '../../../utils/modState/formatUntil';
import {
    AGE_LABEL, accountName, preBanSummary, selectable, sourceLine, suggestText,
    type BanSyncAccount, type BanSyncView, type PreBanResult,
} from '../../../utils/lockdownPlan';
import '../../../styles/mod-safety.css';
import '../../../styles/mod-lockdown.css';
import { t } from '../../../i18n';

/**
 * Safety -> Ban sync (owner decision: "own servers only"). Accounts banned in your OTHER servers that also turned ban sync on, and
 * where you can ban too, in the last 24 hours or 7 days, with "Pre-ban" (permanent here, reason names the source server). The server
 * decides everything shown: a server you do not moderate never appears, and a reason only when its server shares reasons. Undo is
 * the normal unban (mod log / ban list).
 */
type Win = '24h' | '7d';
const errText = (e: unknown, fallback: string) => {
    const r = (e as { response?: { status?: number; data?: { message?: string } } })?.response;
    if (r?.status === 429) return t('Slow down a moment, then try again.');
    if (r?.status === 403) return t('Ban sync needs the Ban Members permission here.');
    return r?.data?.message ?? fallback;
};

function useBanSync(serverId: string, token: string | null, win: Win, enabled = true) {
    const [data, setData] = useState<BanSyncView | null>(null);
    const [loadedAt, setLoadedAt] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token}` } }), [token]);
    const load = useCallback(async () => {
        if (!token || !enabled) return;
        setLoading(true); setError(null);
        try {
            const r = await axios.get(apiUrl`/servers/${serverId}/ban-sync`, { ...auth, params: { window: win } });
            setData(r.data as BanSyncView);
            setLoadedAt(Date.now());
        }
        catch (e) { setError(errText(e, t('Could not load ban sync.'))); }
        finally { setLoading(false); }
    }, [serverId, token, win, auth, enabled]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount / when the window changes; load() sets its loading flag
    useEffect(() => { void load(); }, [load]);
    return { data, error, loading, reload: load, auth, loadedAt };
}

/** The list, presentational (LockdownSheet.render.test.ts). */
export function BanSyncListView({ view, selected, onToggle, now }: {
    view: BanSyncView; selected: ReadonlySet<string>; onToggle: (id: string) => void; now: number;
}) {
    if (!view.accounts.length) {
        return (
            <div className="bs-list"><div className="bs-empty" data-testid="bs-empty">
                {(view.sources_checked === 0 ? t('None of your other servers share bans with this one yet. Ban sync works between servers that both turn it on and where you can ban.') : (view.window === '24h' ? t('{sources_checked, plural, one {No new bans in the last 24 hours across # of your other server.} other {No new bans in the last 24 hours across # of your other servers.}}', { sources_checked: view.sources_checked }) : t('{sources_checked, plural, one {No new bans in the last 7 days across # of your other server.} other {No new bans in the last 7 days across # of your other servers.}}', { sources_checked: view.sources_checked })))}
                {view.already_banned_here > 0 && ' ' + t('{already_banned_here} already banned here.', { already_banned_here: view.already_banned_here })}
            </div></div>
        );
    }
    return (
        <ul className="bs-list" data-testid="bs-list">
            {view.accounts.map((a: BanSyncAccount) => {
                const can = selectable(a);
                return (
                    <li key={a.user_id} className={`bs-row${can ? '' : ' is-off'}`} data-testid="bs-row">
                        <span style={{ paddingTop: 2 }}>
                            {can
                                ? <ClCheckbox checked={selected.has(a.user_id)} onChange={() => onToggle(a.user_id)} label={<span className="sr-only">{t('Select {accountName}', { accountName: accountName(a) })}</span>} />
                                : <span style={{ display: 'inline-block', width: 18 }} aria-hidden="true" />}
                        </span>
                        <div style={{ minWidth: 0 }}>
                            <div className="bs-name">
                                <span>{accountName(a)}</span>
                                <span className="bs-tag">{AGE_LABEL[a.account_age]}</span>
                                {a.member_here && <span className="bs-tag">{t('Member here')}</span>}
                                {a.moderator_here && <span className="bs-tag is-warn">{t('Moderator here: skipped')}</span>}
                            </div>
                            <ul className="bs-src">
                                {a.sources.map(s => (
                                    <li key={s.server_id + s.banned_at}>
                                        {sourceLine(s, (iso) => formatDayTime(iso, now))}{s.reason ? <>: <q>{s.reason}</q></> : null}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </li>
                );
            })}
        </ul>
    );
}

export function BanSyncPage({ serverId, token }: { serverId: string; token: string | null }) {
    const toast = useToast();
    const [win, setWin] = useState<Win>('24h');
    const { data, error, loading, reload, auth, loadedAt } = useBanSync(serverId, token, win);
    // The selection belongs to one answer: a reload (or a window change) starts with nothing ticked.
    const [sel, setSel] = useState<{ of: BanSyncView | null; ids: Set<string> }>({ of: null, ids: new Set() });
    const selected = sel.of === data ? sel.ids : new Set<string>();
    const setSelected = (ids: Set<string>) => setSel({ of: data, ids });
    const [confirm, setConfirm] = useState(false);
    const [busy, setBusy] = useState(false);

    const toggle = (id: string) => { const n = new Set(selected); if (n.has(id)) n.delete(id); else n.add(id); setSelected(n); };
    const saveSetting = async (patch: { enabled?: boolean; share_reasons?: boolean }) => {
        try {
            await axios.put(apiUrl`/servers/${serverId}/safety`, { settings: { ban_sync: patch } }, auth);
            toast.push({ kind: 'success', message: patch.enabled === undefined ? (patch.share_reasons ? t('Ban reasons are shared with your other opted-in servers.') : t('Ban reasons are no longer shared.')) : patch.enabled ? t('Ban sync is on for this server.') : t('Ban sync is off for this server.') });
            await reload();
        } catch (e) {
            const code = (e as { response?: { data?: { code?: string } } })?.response?.data?.code;
            toast.push({ kind: 'error', message: code === 'ADMIN_ONLY' ? t('Only the owner or an administrator can change ban sync.') : errText(e, t('Could not save that setting.')) });
        }
    };
    const preBan = async () => {
        if (!selected.size || busy) return;
        setBusy(true);
        try {
            const r = await axios.post(apiUrl`/servers/${serverId}/ban-sync/pre-ban`, { user_ids: [...selected], window: win }, auth);
            toast.push({ kind: 'success', message: preBanSummary((r.data?.results ?? []) as PreBanResult[]) });
            setConfirm(false);
            await reload();
        } catch (e) { toast.push({ kind: 'error', message: errText(e, t('Could not pre-ban those accounts.')) }); }
        finally { setBusy(false); }
    };

    if (error && !data) return <div className="ms-stack" data-testid="bs-error"><div className="dlg-error" role="alert">{error}</div><div><ClButton size="sm" variant="ghost" onClick={() => void reload()}>{t('Try again')}</ClButton></div></div>;
    if (!data) return <div className="ms-stack" aria-busy="true" data-testid="bs-loading"><div className="ld-plan"><div className="ld-plan-sk" style={{ width: '60%' }} /><div className="ld-plan-sk" style={{ width: '45%' }} /></div></div>;

    const toggles = data.can_toggle && (
        <div className="ms-toggles" role="group" aria-label={t('Ban sync settings')}>
            <label className="ms-toggle-row"><span>{t('Ban sync')}<small>{t('Share this server’s bans with your other servers that also turn it on. Only people who can ban in both see them.')}</small></span>
                <ClToggle checked={data.enabled} onChange={v => void saveSetting({ enabled: v })} aria-label={t('Ban sync')} /></label>
            {data.enabled && (
                <label className="ms-toggle-row"><span>{t('Share ban reasons')}<small>{t('Moderators of your other opted-in servers see the reason typed here.')}</small></span>
                    <ClToggle checked={data.share_reasons} onChange={v => void saveSetting({ share_reasons: v })} aria-label={t('Share ban reasons')} /></label>
            )}
        </div>
    );

    if (!data.enabled) {
        return (
            <div className="ms-stack" data-testid="bs-off">
                {toggles}
                {!data.can_toggle && <div className="ld-help">{t('Ban sync is off for this server. The owner or an administrator can turn it on.')}</div>}
            </div>
        );
    }
    const pickable = data.accounts.filter(selectable);
    return (
        <div className="ms-stack" data-testid="ban-sync-panel">
            {toggles}
            <div className="bs-head">
                <span className="ld-label">{t('Banned in your other servers')}</span>
                <ClSegment<Win> value={win} onChange={setWin} options={[{ value: '24h', label: t('Last 24 hours') }, { value: '7d', label: t('Last 7 days') }]} />
                <ClButton size="sm" variant="ghost" onClick={() => void reload()} disabled={loading} aria-label={t('Refresh')}><RefreshCw size={14} /></ClButton>
            </div>
            {data.suggest && <div className="bs-suggest" data-testid="bs-suggest"><Users size={16} aria-hidden="true" /><span>{suggestText(data.suggest)}</span></div>}
            <BanSyncListView view={data} selected={selected} onToggle={toggle} now={loadedAt} />
            {data.accounts.length > 0 && (
                <div className="bs-foot">
                    <span className="ld-help">{t('Pre-ban is permanent here and removes a current member. The reason names the server they were banned in. Moderators here are skipped.')}</span>
                    {pickable.length > 1 && <ClButton size="sm" variant="ghost" onClick={() => setSelected(selected.size === pickable.length ? new Set() : new Set(pickable.map(a => a.user_id)))}>{(selected.size === pickable.length ? t('Clear') : t('Select all'))}</ClButton>}
                    <ClButton size="sm" variant="danger" disabled={!selected.size || busy} onClick={() => setConfirm(true)}><Ban size={13} style={{ marginRight: 6 }} />{(selected.size ? t('Pre-ban {count}', { count: selected.size }) : t('Pre-ban'))}</ClButton>
                </div>
            )}
            <ClConfirm open={confirm} onClose={() => { if (!busy) setConfirm(false); }} onConfirm={() => void preBan()} danger loading={busy}
                title={t('{count, plural, one {Pre-ban # account?} other {Pre-ban # accounts?}}', { count: selected.size })}
                message={t('They are banned here permanently; anyone who is a member is removed. You can undo any of them from the mod log or the ban list.')}
                confirmLabel={t('Pre-ban')} />
        </div>
    );
}

/** The Safety home row: what ban sync is doing and, when another server banned several accounts today, a non-blocking nudge. */
export function BanSyncEntry({ serverId, token, canBan, onOpen }: { serverId: string; token: string | null; canBan: boolean; onOpen: () => void }) {
    const { data } = useBanSync(serverId, token, '24h', canBan);
    if (!canBan) return null;
    const status = !data ? t('Share bans between your own servers.')
        : !data.enabled ? t('Off. Share bans between your own servers that turn it on.')
        : data.accounts.length ? t('{count, plural, one {# account banned in your other servers in the last day.} other {# accounts banned in your other servers in the last day.}}', { count: data.accounts.length })
        : t('On. Nothing new from your other servers today.');
    return (
        <section aria-labelledby="bs-entry-h" className="ms-home-sec" data-testid="ban-sync-entry">
            <div className="ms-home-sec-head"><h3 id="bs-entry-h" className="ms-eyebrow">{t('Ban sync')}</h3></div>
            {data?.suggest && <div className="bs-suggest" data-testid="bs-suggest-home"><Users size={16} aria-hidden="true" /><span>{suggestText(data.suggest)}</span><ClButton size="sm" onClick={onOpen}>{t('Review')}</ClButton></div>}
            <div className="ms-group ms-list">
                <div className="ms-list-row">
                    <div className="ms-list-text"><strong>{t('Bans from your other servers')}</strong><span>{status}</span></div>
                    <button type="button" className="ms-btn is-sm" onClick={onOpen}><Ban size={14} aria-hidden="true" /> {' '}{t('Open ban sync…')}</button>
                </div>
            </div>
        </section>
    );
}
