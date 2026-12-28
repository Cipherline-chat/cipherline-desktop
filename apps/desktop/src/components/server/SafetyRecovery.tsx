import { useCallback, useEffect, useState } from 'react';
import { ClCheck } from '../cl/ClCheck';
import axios from 'axios';
import { History, RotateCcw, Camera, Snowflake, Users } from 'lucide-react';
import { ClButton, ClConfirm, ClSelect } from '../cl';
import { useToast } from '../../contexts/ToastContext';
import { apiUrl } from '../../utils/apiPath';
import { ageLabel as relAge, untilLabel } from '../../utils/modReports';
import { CAUSE_LABEL, summariseDiff, type SnapshotDiff as Diff } from '../../utils/safetyRecovery';
import { BLOCKED_CHANGED_EVENT } from '../../utils/serverBlocked';
import * as i18n from '../../i18n';

/**
 * Server Settings -> Safety -> "Recover": structure snapshots with a diff preview and one-click restore,
 * recently deleted channels (kept 7 days, restored WITH their messages), anti-nuke trips with a one-click
 * "unfreeze", and the owner-only trusted-admins list.
 *
 * A snapshot is the SHAPE of the server (roles, channels, categories, permissions). Never messages. Restore
 * recreates what is missing and resets changed permission bits; it never deletes anything that exists now,
 * and it takes a "before restore" snapshot first so a restore can be undone. Restore is limited server-side
 * to the owner, a trusted admin or an administrator; everything here is UX over that.
 */
const CARD = 'dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-4 space-y-3';
const errMsg = (e: unknown, fallback: string) => {
    const r = (e as { response?: { status?: number; data?: { message?: string; code?: string } } })?.response;
    if (r?.status === 429) return i18n.t('Slow down: this is limited to 2 a minute.');
    if (r?.data?.code === 'MIGRATION_PENDING') return i18n.t('Not available on this server yet. Try again later.');
    return r?.data?.message ?? fallback;
};

interface Snapshot { id: string; cause: string; label: string | null; created_at: string; stats: Record<string, number>; actor_username: string | null }
interface DeletedChannel { id: string; name: string; kind: string; deleted_at: string; purge_at: string; message_count: number; messages_kept: boolean; deleted_by_username: string | null }
interface NukeEvent { id: string; actor_user_id: string | null; actor_username: string | null; action: string; mode: string; blocked: boolean; stripped_roles: number; status: string; created_at: string }

const ACTION_LABEL: Record<string, string> = {
    get channel_delete() { return i18n.t('deleting channels'); }, get role_delete() { return i18n.t('deleting roles'); }, kick: 'kicking', ban: 'banning', get purge() { return i18n.t('deleting messages'); }, get permission_grant() { return i18n.t('handing out powerful permissions'); },
};


export type RecoveryPart = 'rogue' | 'channels' | 'snapshots';

export function SafetyRecovery({ serverId, token, isOwner, canRestore, trustedAdmins, onTrustedChanged, show = ['rogue', 'channels', 'snapshots'], trustedReadOnly = false }: {
    serverId: string; token: string | null; isOwner: boolean; canRestore: boolean;
    /** Which sections to draw. The Safety home's sub-pages each show one; the default is all three. */
    show?: RecoveryPart[];
    /** Show the trusted-admins list (read-only) to someone who is not the owner, with the line saying only the owner can change it. */
    trustedReadOnly?: boolean;
    trustedAdmins: Array<{ user_id: string; username: string | null; discriminator: string | null }>;
    onTrustedChanged: () => void;
}) {
    const toast = useToast();
    const auth = { headers: { Authorization: `Bearer ${token}` } };
    const [snaps, setSnaps] = useState<Snapshot[] | null>(null);
    const [deleted, setDeleted] = useState<DeletedChannel[] | null>(null);
    const [events, setEvents] = useState<NukeEvent[] | null>(null);
    const [loadError, setLoadError] = useState(false);
    const [diff, setDiff] = useState<{ snap: Snapshot; diff: Diff | null; error?: string } | null>(null);
    const [onlyMissing, setOnlyMissing] = useState(false);
    const [busy, setBusy] = useState<string | null>(null);
    const [members, setMembers] = useState<Array<{ user_id: string; username?: string | null }>>([]);
    const [pick, setPick] = useState('');

    const load = useCallback(async () => {
        if (!token) return;
        try {
            const [s, d, e] = await Promise.all([
                axios.get(apiUrl`/servers/${serverId}/safety/snapshots`, auth),
                axios.get(apiUrl`/servers/${serverId}/safety/deleted-channels`, auth),
                axios.get(apiUrl`/servers/${serverId}/safety/antinuke-events`, auth),
            ]);
            setSnaps(Array.isArray(s.data) ? s.data : []); setDeleted(Array.isArray(d.data) ? d.data : []); setEvents(Array.isArray(e.data) ? e.data : []);
            setLoadError(false);
        } catch { setLoadError(true); setSnaps([]); setDeleted([]); setEvents([]); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [serverId, token]);

    useEffect(() => { void load(); }, [load]);
    // Someone was stopped or let go somewhere else (the note above this page, the Bots page): no stale Unfreeze button.
    useEffect(() => {
        const on = (e: Event) => { const sid = (e as CustomEvent<{ server_id?: string | null }>).detail?.server_id; if (!sid || sid === serverId) void load(); };
        window.addEventListener(BLOCKED_CHANGED_EVENT, on);
        return () => window.removeEventListener(BLOCKED_CHANGED_EVENT, on);
    }, [load, serverId]);
    useEffect(() => {
        if (!isOwner || !token) return;
        axios.get(apiUrl`/servers/${serverId}/members`, auth).then(r => setMembers(Array.isArray(r.data) ? r.data : [])).catch(() => undefined);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOwner, serverId, token]);

    const run = async (key: string, fn: () => Promise<void>, fail: string) => {
        if (busy) return;
        setBusy(key);
        try { await fn(); } catch (e) { toast.push({ kind: 'error', message: errMsg(e, fail) }); } finally { setBusy(null); }
    };

    const openDiff = (snap: Snapshot) => void run('diff:' + snap.id, async () => {
        setDiff({ snap, diff: null });
        try {
            const r = await axios.get(apiUrl`/servers/${serverId}/safety/snapshots/${snap.id}/diff`, auth);
            setDiff({ snap, diff: r.data as Diff });
        } catch (e) { setDiff({ snap, diff: null, error: errMsg(e, i18n.t('Could not compare with this snapshot.')) }); }
    }, i18n.t('Could not compare.'));

    const restore = () => diff && void run('restore', async () => {
        const r = await axios.post(apiUrl`/servers/${serverId}/safety/snapshots/${diff.snap.id}/restore`, { only_missing: onlyMissing }, auth);
        toast.push({ kind: 'success', message: i18n.t('Restored: {value} channels, {value2} roles back, {value3} things reset.', { value: r.data.channels_restored ?? 0, value2: r.data.roles_restored ?? 0, value3: r.data.values_reset ?? 0 }) });
        setDiff(null); await load();
    }, 'Restore failed.');

    const saveNow = () => void run('save', async () => {
        await axios.post(apiUrl`/servers/${serverId}/safety/snapshots`, {}, auth);
        toast.push({ kind: 'success', message: i18n.t('Snapshot saved.') }); await load();
    }, i18n.t('Could not save a snapshot.'));

    const restoreChannel = (c: DeletedChannel) => void run('ch:' + c.id, async () => {
        await axios.post(apiUrl`/servers/${serverId}/safety/deleted-channels/${c.id}/restore`, {}, auth);
        toast.push({ kind: 'success', message: (c.messages_kept ? i18n.t('#{cName} is back with its messages.', { cName: c.name }) : i18n.t('#{cName} is back.', { cName: c.name })) }); await load();
    }, i18n.t('Could not restore that channel.'));

    const unfreeze = (ev: NukeEvent) => void run('ev:' + ev.id, async () => {
        const r = await axios.post(apiUrl`/servers/${serverId}/safety/antinuke-events/${ev.id}/restore`, {}, auth);
        toast.push({ kind: 'success', message: (r.data.roles_returned ? i18n.t('{value} can act again and got {roles_returned} role(s) back.', { value: ev.actor_username ?? 'They', roles_returned: r.data.roles_returned }) : i18n.t('{value} can act again.', { value: ev.actor_username ?? 'They' })) }); await load();
    }, i18n.t('Could not unfreeze.'));

    const saveTrusted = (ids: string[]) => void run('trusted', async () => {
        await axios.put(apiUrl`/servers/${serverId}/safety/trusted-admins`, { user_ids: ids }, auth);
        setPick(''); onTrustedChanged();
    }, i18n.t('Could not update trusted admins.'));

    const trustedIds = trustedAdmins.map(t => t.user_id);
    const candidates = members.filter(m => !trustedIds.includes(m.user_id)).map(m => ({ value: m.user_id, label: m.username ?? m.user_id.slice(0, 8) }));

    return (
        <div className="space-y-4" data-testid="safety-recovery">
            {loadError && <p className="text-sm text-cl-faint" role="alert">{i18n.t('Could not load recovery tools.')}{' '}<ClButton size="sm" variant="ghost" onClick={() => void load()}>{i18n.t('Try again')}</ClButton></p>}

            {show.includes('rogue') && <section className={CARD} aria-labelledby="safety-nuke-h">
                <div className="flex items-center gap-2"><Snowflake size={16} aria-hidden="true" /><h3 id="safety-nuke-h" className="text-sm font-semibold text-cl-text">{i18n.t('Moderators who went over a limit')}</h3></div>
                <p className="text-xs text-cl-faint">{i18n.t('If a moderator deletes or bans far more than normal in ten minutes, they are stopped and you are told here. The owner and trusted admins are never limited.')}</p>
                {events === null && <p className="text-xs text-cl-faint" role="status">{i18n.t('Loading…')}</p>}
                {events && events.length === 0 && <p className="text-sm text-cl-faint">{i18n.t('Nothing has tripped. Good.')}</p>}
                <ul className="space-y-2">
                    {(events ?? []).slice(0, 8).map(ev => (
                        <li key={ev.id} className="flex items-center gap-2 px-3 py-2 bg-cl-raise/20 border border-cl-border rounded-xl" data-testid="antinuke-event">
                            <div className="flex-1 min-w-0 text-sm text-cl-text break-words">
                                {ev.actor_username ?? i18n.t('A moderator')} {' '}{i18n.t('went over the limit for')}{' '}{ACTION_LABEL[ev.action] ?? ev.action.replace('_', ' ')}
                                <span className="block text-xs text-cl-faint">{i18n.t('{created_at} · {value}{value2}{value3}', { created_at: relAge(ev.created_at), value: ev.blocked ? 'stopped' : 'reported only', value2: ev.stripped_roles ? ` · ${ev.stripped_roles} role${ev.stripped_roles === 1 ? '' : 's'} removed` : '', value3: ev.status === 'restored' ? ' · unfrozen' : '' })}</span>
                            </div>
                            {ev.status === 'tripped' && ev.blocked && isOwner && <ClButton size="sm" disabled={busy === 'ev:' + ev.id} onClick={() => unfreeze(ev)}>{(ev.stripped_roles ? i18n.t('Unfreeze and give roles back') : i18n.t('Unfreeze'))}</ClButton>}
                        </li>
                    ))}
                </ul>
                {(isOwner || trustedReadOnly) && (
                    <div className="pt-2 border-t border-cl-border/40 space-y-2" data-testid="trusted-admins">
                        <div className="flex items-center gap-2"><Users size={14} aria-hidden="true" /><h4 className="text-sm font-medium text-cl-text">{i18n.t('Trusted admins')}</h4></div>
                        <p className="text-xs text-cl-faint">{(isOwner ? i18n.t('Only you can edit this list. Trusted admins are never stopped by the limits above and can restore snapshots.') : i18n.t('Only the server owner can change this list. Trusted admins are never stopped by the limits above and can restore snapshots.'))}</p>
                        <ul className="flex flex-wrap gap-2" aria-label={i18n.t('Trusted admins')}>
                            {trustedAdmins.length === 0 && <li className="text-xs text-cl-faint">{i18n.t('Nobody yet.')}</li>}
                            {trustedAdmins.map(t => (
                                <li key={t.user_id} className="text-xs px-2.5 py-1 rounded-full border border-cl-border text-cl-text inline-flex items-center gap-1.5">
                                    {t.username ?? t.user_id.slice(0, 8)}
                                    {isOwner && <button type="button" aria-label={i18n.t('Remove {value} from trusted admins', { value: t.username ?? 'this person' })} className="text-cl-faint hover:text-cl-text" onClick={() => saveTrusted(trustedIds.filter(i => i !== t.user_id))} disabled={busy === 'trusted'}>×</button>}
                                </li>
                            ))}
                        </ul>
                        {isOwner && trustedIds.length < 10 && candidates.length > 0 && (
                            <div className="flex gap-2">
                                <ClSelect<string> value={pick} onChange={setPick} options={[{ value: '', label: i18n.t('Add a member…') }, ...candidates]} ariaLabel={i18n.t('Add a trusted admin')} style={{ flex: 1 }} />
                                <ClButton size="sm" disabled={!pick || busy === 'trusted'} onClick={() => saveTrusted([...trustedIds, pick])}>{i18n.t('Add')}</ClButton>
                            </div>
                        )}
                    </div>
                )}
            </section>}

            {show.includes('channels') && <section className={CARD} aria-labelledby="safety-del-h">
                <div className="flex items-center gap-2"><History size={16} aria-hidden="true" /><h3 id="safety-del-h" className="text-sm font-semibold text-cl-text flex-1">{i18n.t('Recently deleted channels')}</h3></div>
                <p className="text-xs text-cl-faint">{i18n.t('A deleted channel is kept for 7 days. Bring it back and its messages come with it.')}</p>
                {deleted === null && <p className="text-xs text-cl-faint" role="status">{i18n.t('Loading…')}</p>}
                {deleted && deleted.length === 0 && <p className="text-sm text-cl-faint">{i18n.t('No deleted channels to restore.')}</p>}
                <ul className="space-y-2">
                    {(deleted ?? []).map(c => (
                        <li key={c.id} className="flex items-center gap-2 px-3 py-2 bg-cl-raise/20 border border-cl-border rounded-xl" data-testid="deleted-channel">
                            <div className="flex-1 min-w-0 text-sm text-cl-text break-words">{(c.deleted_by_username ? (c.messages_kept ? i18n.tx('{message_count, plural, one {\'#\'{cName}<span>deleted {deleted_at} by {deleted_by_username} · # message kept · gone for good {untilLabel}</span>} other {\'#\'{cName}<span>deleted {deleted_at} by {deleted_by_username} · # messages kept · gone for good {untilLabel}</span>}}', { cName: c.name, deleted_at: relAge(c.deleted_at), deleted_by_username: c.deleted_by_username, untilLabel: untilLabel(c.purge_at), message_count: c.message_count }, { span: (chunks) => <span className="block text-xs text-cl-faint">{chunks}</span> }) : i18n.tx('#{cName}<span>deleted {deleted_at} by {deleted_by_username} · messages not kept · gone for good {untilLabel}</span>', { cName: c.name, deleted_at: relAge(c.deleted_at), deleted_by_username: c.deleted_by_username, untilLabel: untilLabel(c.purge_at) }, { span: (chunks) => <span className="block text-xs text-cl-faint">{chunks}</span> })) : (c.messages_kept ? i18n.tx('{message_count, plural, one {\'#\'{cName}<span>deleted {deleted_at} · # message kept · gone for good {untilLabel}</span>} other {\'#\'{cName}<span>deleted {deleted_at} · # messages kept · gone for good {untilLabel}</span>}}', { cName: c.name, deleted_at: relAge(c.deleted_at), untilLabel: untilLabel(c.purge_at), message_count: c.message_count }, { span: (chunks) => <span className="block text-xs text-cl-faint">{chunks}</span> }) : i18n.tx('#{cName}<span>deleted {deleted_at} · messages not kept · gone for good {untilLabel}</span>', { cName: c.name, deleted_at: relAge(c.deleted_at), untilLabel: untilLabel(c.purge_at) }, { span: (chunks) => <span className="block text-xs text-cl-faint">{chunks}</span> })))}
                            </div>
                            <ClButton size="sm" disabled={busy === 'ch:' + c.id} onClick={() => restoreChannel(c)}><RotateCcw size={13} /> {' '}{i18n.t('Restore')}</ClButton>
                        </li>
                    ))}
                </ul>
            </section>}

            {show.includes('snapshots') && <section className={CARD} aria-labelledby="safety-snap-h">
                <div className="flex items-center gap-2">
                    <Camera size={16} aria-hidden="true" /><h3 id="safety-snap-h" className="text-sm font-semibold text-cl-text flex-1">{i18n.t('Server snapshots')}</h3>
                    <ClButton size="sm" variant="ghost" disabled={busy === 'save'} onClick={saveNow}>{i18n.t('Save one now')}</ClButton>
                </div>
                <p className="text-xs text-cl-faint">{i18n.t('A snapshot is the shape of your server: roles, channels, categories and permissions. Never messages. One is taken daily and before anything risky.')}</p>
                {snaps === null && <p className="text-xs text-cl-faint" role="status">{i18n.t('Loading…')}</p>}
                {snaps && snaps.length === 0 && <p className="text-sm text-cl-faint">{i18n.t('No snapshots yet.')}</p>}
                <ul className="space-y-2">
                    {(snaps ?? []).map(s => (
                        <li key={s.id} className="flex items-center gap-2 px-3 py-2 bg-cl-raise/20 border border-cl-border rounded-xl" data-testid="snapshot-row">
                            <div className="flex-1 min-w-0 text-sm text-cl-text break-words">{CAUSE_LABEL[s.cause] ?? s.cause}{s.label ? ` · ${s.label}` : ''}
                                <span className="block text-xs text-cl-faint">{relAge(s.created_at)} · {s.stats.channels ?? 0} {' '}{i18n.t('channels,')}{' '}{s.stats.roles ?? 0} {' '}{(s.actor_username ? i18n.t('roles · {actor_username}', { actor_username: s.actor_username }) : i18n.t('roles'))}</span>
                            </div>
                            {canRestore && <ClButton size="sm" variant="ghost" disabled={busy === 'diff:' + s.id} onClick={() => openDiff(s)}>{i18n.t('Preview restore')}</ClButton>}
                        </li>
                    ))}
                </ul>
                {!canRestore && <p className="text-xs text-cl-faint">{i18n.t('Only the owner, a trusted admin or an administrator can restore a snapshot.')}</p>}
            </section>}

            <ClConfirm
                open={!!diff}
                onClose={() => { if (busy !== 'restore') setDiff(null); }}
                onConfirm={restore}
                danger
                loading={busy === 'restore'}
                title={i18n.t('Restore this snapshot?')}
                confirmLabel={i18n.t('Restore')}
                hint={i18n.t('A “before restore” snapshot is taken first')}
                message={diff?.error ? diff.error : diff?.diff ? undefined : i18n.t('Comparing…')}
            >
                {diff?.diff && (() => {
                    const lines = summariseDiff(diff.diff);
                    return (
                        <div className="space-y-2 text-sm text-cl-text">
                            {lines.length === 0 ? <p>{i18n.t('Nothing has changed since this snapshot. There is nothing to restore.')}</p>
                                : <ul className="list-disc pl-5 space-y-1">{lines.map(l => <li key={l}>{l}</li>)}</ul>}
                            <p className="text-xs text-cl-faint">{i18n.t('Anything created after the snapshot is left alone. Nothing is deleted. Messages are never touched, except in channels brought back from the 7-day trash.')}</p>
                            <label className="flex items-center gap-2 text-xs text-cl-text"><ClCheck checked={onlyMissing} onChange={e => setOnlyMissing(e.target.checked)} /> {' '}{i18n.t('Only bring back what is missing, do not reset anything else')}</label>
                        </div>
                    );
                })()}
            </ClConfirm>
        </div>
    );
}
