import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarClock, Clock, RefreshCw, Repeat } from 'lucide-react';
import { ClButton, ClConfirm, ClModal } from '../../../cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader } from '../../../dialog/DialogFrame';
import { useToast } from '../../../../contexts/ToastContext';
import { SCHEDULE_REFILL_EVENT } from '../../../../utils/modEvents';
import {
    cancelScheduled, cancelSeries, defaultSourceStore, listScheduled, moveOnce, parseSource, refillSeries, sourceKey, type SourceStore,
} from '../../../../utils/scheduledMessages';
import { KitNote } from '../../kit/ModKit';
import type { ChannelLite } from '../automationsModel';
import type { ServerRef } from '../communityParts';
import { cancelWarning, failureWords, formatInZone, deviceZone, fromAutomationLine, mapScheduleError, resolveOnce, scheduledTitle, todayIn, toItems, type SchedItem, type SchedList } from '../scheduleModel';
import '../../../../styles/mod-community.css';
import '../../../../styles/mod-build3b.css';
import '../../../../styles/mod-messages.css';
import { t } from '../../../../i18n';

type Phase = 'loading' | 'ready' | 'error' | 'forbidden' | 'pending';

export interface ScheduledListProps {
    server: ServerRef; token: string | null; userId: string | null; deviceId: string | null; channels: ChannelLite[]; canManage: boolean;
    /** Injected in tests; the encrypted per-account store otherwise. */
    store?: SourceStore;
}

type Ask = { kind: 'cancel'; item: SchedItem } | { kind: 'series'; item: SchedItem } | { kind: 'skip'; item: SchedItem; occurrenceId: string } | null;

/**
 * Scheduled and repeating messages of this server (managers). Words and times only: the server never returns what a message says. Changing a time or
 * topping a series up needs the card this device kept when it scheduled it, so a message made on another device says so instead of offering it.
 */
export const ScheduledList: React.FC<ScheduledListProps> = ({ server, token, userId, deviceId, channels, canManage, store }) => {
    const toast = useToast();
    const [phase, setPhase] = useState<Phase>('loading');
    const [list, setList] = useState<SchedList | null>(null);
    const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
    // The title of each row this device wrote (read from the card it kept). Other devices show the plain fallback: the server cannot read message text.
    const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map());
    const [ask, setAsk] = useState<Ask>(null);
    const [move, setMove] = useState<SchedItem | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [err, setErr] = useState<string | null>(null);
    const serverId = server.server_id;
    const chName = useCallback((id: string) => { const c = channels.find(x => x.channel_id === id); return c ? `#${c.name}` : t('a deleted channel'); }, [channels]);

    const load = useCallback(async () => {
        if (!token || !userId) return;
        try {
            const l = await listScheduled(serverId, token);
            setList(l);
            let st: SourceStore | null = null;
            try { st = store ?? await defaultSourceStore(); } catch { st = null; }
            const ids = [...l.messages.filter(m => !m.series_id).map(m => m.id), ...l.series.map(s => s.id)];
            const sources = new Map<string, ReturnType<typeof parseSource>>();
            if (st) for (const id of ids) { try { const src = parseSource(st.get(sourceKey(userId, id))); if (src) sources.set(id, src); } catch { /* unreadable copy: no title */ } }
            setHeld(new Set(sources.keys()));
            setTitles(new Map([...sources].map(([id, src]) => [id, scheduledTitle(src?.card)])));
            setPhase(l.pending_migration ? 'pending' : 'ready');
        } catch (e) {
            setPhase((e as { response?: { status?: number } })?.response?.status === 403 ? 'forbidden' : 'error');
        }
    }, [serverId, token, userId, store]);

    // eslint-disable-next-line react-hooks/set-state-in-effect -- read on mount / server change
    useEffect(() => { if (canManage) void load(); else setPhase('forbidden'); }, [canManage, load]);
    useEffect(() => {
        const on = (e: Event) => { if ((e as CustomEvent<{ server_id?: string }>).detail?.server_id === serverId) void load(); };
        window.addEventListener(SCHEDULE_REFILL_EVENT, on);
        return () => window.removeEventListener(SCHEDULE_REFILL_EVENT, on);
    }, [serverId, load]);

    const items = useMemo(() => (list ? toItems(list) : []), [list]);
    const pendingOf = useCallback((seriesId: string) => (list?.messages ?? []).filter(m => m.series_id === seriesId && m.status === 'pending').sort((a, b) => a.release_at.localeCompare(b.release_at)), [list]);
    const ctx = token && userId && deviceId ? { token, userId, deviceId } : null;

    const run = async (key: string, fn: () => Promise<void>, done: string) => {
        if (busy) return;
        setBusy(key); setErr(null);
        try { await fn(); toast.push({ kind: 'success', message: done }); await load(); }
        catch (e) { const m = mapScheduleError(e); setErr(m.message); if (m.kind === 'not_found') await load(); }
        finally { setBusy(null); }
    };

    const doAsk = () => {
        if (!ask || !ctx) return;
        const a = ask; setAsk(null);
        if (a.kind === 'cancel') void run(a.item.id, () => cancelScheduled(serverId, a.item.id, ctx), t('Scheduled message cancelled.'));
        else if (a.kind === 'series') void run(a.item.id, () => cancelSeries(serverId, a.item.id, ctx), t('Repeating message cancelled.'));
        else void run(a.item.id, () => cancelScheduled(serverId, a.occurrenceId, ctx), t('The next run was skipped.'));
    };

    const topUp = (item: SchedItem) => {
        if (!ctx) return;
        void run(item.id, async () => {
            const r = await refillSeries(serverId, item.id, ctx);
            if (r.status === 'error') throw new Error(r.message);
            if (r.status === 'no_source') throw new Error('This device does not have the card.');
        }, 'Topped up.');
    };

    if (phase === 'loading') {
        return <ul className="mcm-skel" aria-hidden="true" data-testid="sched-skeleton">{[0, 1, 2].map(i => <li key={i}><span className="mcm-skel-a" /><span className="mcm-skel-b" /></li>)}</ul>;
    }
    if (phase === 'forbidden') return <div className="mcm-state" role="status" data-testid="sched-forbidden"><p>{t('Only people who manage the server can see scheduled messages.')}</p></div>;
    if (phase === 'error') {
        return (
            <div className="mcm-state" role="alert" data-testid="sched-error"><p>{t('Could not load scheduled messages.')}</p><span>{t('Check your connection and try again.')}</span>
                <ClButton size="sm" variant="ghost" onClick={() => { setPhase('loading'); void load(); }}><RefreshCw size={14} aria-hidden="true" /> {' '}{t('Try again')}</ClButton></div>
        );
    }
    if (phase === 'pending') return <div className="mcm-state" role="status" data-testid="sched-pending"><p>{t('Scheduled messages are not switched on for this server yet.')}</p><span>{t('Nothing is lost. They will appear here once they are.')}</span></div>;
    if (items.length === 0) {
        return <div className="mcm-state" role="status" data-testid="sched-empty"><CalendarClock size={22} aria-hidden="true" /><p>{t('Nothing scheduled')}</p><span>{t('Build a card, then choose Schedule to post it later or on a repeat.')}</span></div>;
    }

    return (
        <div className="mmsg-sched" data-testid="sched-list">
            {err && <p className="mcm-err" role="alert" data-testid="sched-action-error">{err}</p>}
            <ul className="mmsg-rows" aria-label={t('Scheduled messages')}>
                {items.map(it => {
                    const iHold = held.has(it.id);
                    const next = it.next && !it.released ? formatInZone(it.next, it.tz ?? deviceZone()) : null;
                    const occ = it.kind === 'series' ? pendingOf(it.id) : [];
                    const isBusy = busy === it.id;
                    return (
                        <li key={it.id} className="mmsg-row" data-testid="sched-row" data-kind={it.kind} data-low={it.low ? 'true' : undefined}>
                            <div className="mmsg-row-main">
                                <span className="mmsg-row-title" data-testid="sched-title">{it.kind === 'series' && <Repeat size={13} aria-hidden="true" />} {titles.get(it.id) ?? (it.kind === 'series' ? t('Repeating message') : t('Scheduled message'))}</span>
                                {it.kind === 'series' && <span className="mmsg-row-sub">{it.label}</span>}
                                {fromAutomationLine(it.automations) && <span className="mmsg-row-sub" data-testid="sched-from-automation">{fromAutomationLine(it.automations)}</span>}
                                <span className="mmsg-row-sub">{(it.created_by && it.created_by !== userId ? t('{chName} - made by another moderator', { chName: chName(it.channel_id) }) : t('{chName}', { chName: chName(it.channel_id) }))}</span>
                                {it.kind === 'once' && it.released && <span className="mmsg-row-sub">{t('Posted.')}</span>}
                                {it.kind === 'once' && it.failed && <span className="mmsg-row-sub mmsg-bad" data-testid="sched-failed">{failureWords(list?.messages.find(m => m.id === it.id)?.failure_code)}</span>}
                                {next && <span className="mmsg-row-sub">{it.kind === 'series' ? 'Next: ' : it.failed ? t('Was due') + ' ' : t('Posts') + ' '}{next}</span>}
                                {it.kind === 'series' && it.paused && <span className="mmsg-row-sub mmsg-bad">{(iHold ? t('Paused: it ran out of prepared messages. Top it up to start it again.') : t('Paused: it ran out of prepared messages.'))}</span>}
                                {it.kind === 'series' && !it.paused && <span className="mmsg-row-sub">{(it.low ? t('{remaining} prepared (running low)', { remaining: it.remaining }) : t('{remaining} prepared', { remaining: it.remaining }))}</span>}
                                {it.kind === 'series' && (it.low || it.paused) && !iHold && <span className="mmsg-row-sub mmsg-bad" data-testid="sched-needs-refill">{t('Needs a refill from the device that made it. It keeps running until the prepared messages are used.')}</span>}
                            </div>
                            <div className="mmsg-row-actions">
                                {it.kind === 'series' && iHold && (it.low || it.paused) && <ClButton size="sm" variant="ghost" loading={isBusy} disabled={!!busy || !ctx} onClick={() => topUp(it)}>{t('Top up')}</ClButton>}
                                {it.kind === 'series' && occ.length > 1 && <ClButton size="sm" variant="ghost" disabled={!!busy || !ctx} onClick={() => setAsk({ kind: 'skip', item: it, occurrenceId: occ[0].id })}>{t('Skip next')}</ClButton>}
                                {it.kind === 'once' && !it.released && !it.failed && iHold && <ClButton size="sm" variant="ghost" disabled={!!busy || !ctx} onClick={() => setMove(it)}>{t('Change time')}</ClButton>}
                                {it.kind === 'once' && !it.released && !it.failed && <ClButton size="sm" variant="ghost" disabled={!!busy || !ctx} onClick={() => setAsk({ kind: 'cancel', item: it })}>{t('Cancel')}</ClButton>}
                                {it.kind === 'series' && <ClButton size="sm" variant="ghost" disabled={!!busy || !ctx} onClick={() => setAsk({ kind: 'series', item: it })}>{t('Cancel series')}</ClButton>}
                            </div>
                        </li>
                    );
                })}
            </ul>
            <KitNote>{t('Only the time and the channel are shown. What a message says is encrypted and never leaves the device that wrote it.')}</KitNote>
            <ClConfirm open={ask !== null} onClose={() => setAsk(null)} onConfirm={doAsk} danger
                title={ask?.kind === 'series' ? t('Cancel this repeating message?') : ask?.kind === 'skip' ? t('Skip the next run?') : t('Cancel this scheduled message?')}
                message={[ask?.kind === 'series' ? 'Nothing more will be posted from it.' : ask?.kind === 'skip' ? 'That one run will not be posted. The rest carry on.' : 'It will not be posted.',
                    ask?.kind === 'skip' ? null : cancelWarning(ask?.item.automations)].filter(Boolean).join(' ')}
                confirmLabel={ask?.kind === 'skip' ? t('Skip it') : t('Cancel it')} cancelLabel={t('Keep it')} />
            <MoveDialog item={move} onClose={() => setMove(null)} ctx={ctx} serverId={serverId} store={store} onDone={() => { setMove(null); toast.push({ kind: 'success', message: t('Time changed.') }); void load(); }} />
        </div>
    );
};

export const MoveDialog: React.FC<{
    item: SchedItem | null; onClose: () => void; ctx: { token: string; userId: string; deviceId: string } | null; serverId: string; store?: SourceStore; onDone: () => void;
}> = ({ item, onClose, ctx, serverId, store, onDone }) => {
    const tz = deviceZone();
    const [date, setDate] = useState('');
    const [time, setTime] = useState('09:00');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start from the message's current time each time the dialog opens
    useEffect(() => { if (item?.next) { setDate(todayIn(tz, item.next)); setTime(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(item.next)); setErr(null); } }, [item, tz]); // time-format-ok: the value of an <input type="time"> (always 24 hour HH:MM), not shown as text
    const at = date && time ? resolveOnce(date, time, tz)?.at ?? null : null;
    // eslint-disable-next-line react-hooks/purity -- a hint only ('pick a later time'); the server checks the release time again
    const soon = at !== null && at.getTime() < Date.now() + 60_000;

    const go = async () => {
        if (!item || !ctx || !at || soon || busy) return;
        setBusy(true); setErr(null);
        try {
            const r = await moveOnce(serverId, item.id, at, ctx, store ? { store } : undefined);
            if (r === 'no_source') setErr(t('This device does not have the card, so it cannot change the time. Cancel it and schedule it again.')); else onDone();
        } catch (e) { setErr(mapScheduleError(e).message); }
        finally { setBusy(false); }
    };

    return (
        <ClModal open={item !== null} onClose={onClose} width={420} label={t('Change the time')} cardClassName="dlg-card">
            <div className="dlg-form" data-testid="move-dialog">
                <DialogHeader icon={<Clock size={18} />} title={t('Change the time')} subtitle={t('Times here are on your computer\'s clock ({replace}).', { replace: tz.replace(/_/g, ' ') })} />
                <DialogBody className="dlg-body--fields">
                    <div className="mcb-fields">
                        <div className="mcb-field"><label className="dlg-label" htmlFor="mv-date">{t('Date')}</label><input id="mv-date" type="date" className="inp" value={date} onChange={e => setDate(e.target.value)} /></div>
                        <div className="mcb-field"><label className="dlg-label" htmlFor="mv-time">{t('Time')}</label><input id="mv-time" type="time" className="inp" value={time} onChange={e => setTime(e.target.value)} /></div>
                    </div>
                </DialogBody>
                {(soon || err) && <DialogError>{soon ? t('Choose a time at least a minute from now.') : <span data-testid="move-error">{err}</span>}</DialogError>}
                <DialogFooter>
                    <ClButton size="sm" variant="ghost" onClick={onClose}>{t('Cancel')}</ClButton>
                    <ClButton size="sm" variant="primary" loading={busy} disabled={busy || !at || soon || !ctx} onClick={() => void go()}>{t('Save time')}</ClButton>
                </DialogFooter>
            </div>
        </ClModal>
    );
};

export default ScheduledList;
