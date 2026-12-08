import { useAutomationNames } from './useAutomationNames';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Inbox, AlertTriangle, Search } from 'lucide-react';
import { ClConfirm } from '../cl';
import { useToast } from '../../contexts/ToastContext';
import { useEscape } from '../../hooks/useEscape';
import { peekRoster, refreshRoster, subscribeRoster } from '../../utils/serverRosterCache';
import { ModerateMemberDialog } from '../server/moderate/ModerateMemberDialog';
import type { ModAction } from '../server/moderate/moderateModel';
import { FilterRail, ListHead, ListRow, SkeletonRows } from './ModInboxParts';
import { ModInboxDetail } from './ModInboxDetail';
import { AutomodInboxBar } from '../server/rules/AutomodCard';
import { deleteChannelMessage } from './deleteChannelMessage';
import { errMessage, useModInboxData } from './useModInboxData';
import { useDropBox } from './useDropBox';
import { useInboxReadState } from './useInboxReadState';
import { doneRequest, reopenRequest } from './inboxDone';
import {
    actionsFor, buildDoneItems, buildOpenItems, canDecideJoins, canUseInbox, countItems, filterItems, isTypingTarget, keyToAction,
    moveSelection, selectionAfterRemove, type DetailAction, type InboxFilter, type InboxItem, type Names, type Viewer,
} from './modInboxModel';
import {
    bulkPlan, bulkTrashToast, canTrash, canUndoTrash, isUnread, listKeyAction, markRead, markUnread, pruneChecked, restoreRead,
    rowActions, runPaced, selectionAfterRemoveMany, snapshotRead, toggleChecked, trashToast, unreadCount, type RowActionId,
} from './modInboxRows';
import '../../styles/mod-inbox.css';
import * as i18n from '../../i18n';

/**
 * The Mod inbox (SPEC 5.9, decision UX-2), now the "Inbox" tab of the Moderation screen (components/moderation/ModerationScreen,
 * owner's UX round 2026-12-02): the screen owns the title, the close button and Lock down; this owns the list. Opened from the shield
 * in the channel-list header and Ctrl/Cmd+Shift+M. Reports, filter alerts, join requests and this session's safety alerts in one
 * keyboard-driven list; actions go through the real endpoints and the existing Moderate dialog. Appeals (end-to-end encrypted to the
 * moderators) have their own filter and pane.
 *
 * Email-style rows (owner 2026-12-03, INBOX-EMAIL-SPEC shared with the phone): read / unread kept on this device, Delete (= Done) and
 * the other controls on each row, multi-select with a bulk bar. Rules in modInboxRows.ts.
 */
export interface ModInboxProps {
    serverId: string;
    serverName: string;
    token: string | null;
    userId: string | null;
    deviceId: string | null;
    myPermissions: bigint;
    isOwner: boolean;
    channels: ReadonlyArray<{ channel_id: string; name: string }>;
    /** "Moderators must give a reason" (Phase 2.5), passed through to the Moderate dialog. */
    requireReason?: boolean;
    onClose: () => void;
    /** Open a channel (and, when known, the message) so the moderator can read it. */
    onJumpToChannel?: (channelId: string, messageId: string | null) => void;
    /** "Full history": the audit log filtered to this member. */
    onOpenHistory?: (memberId: string) => void;
    onOpenSafetySettings?: () => void;
    /** The visible tab of the Moderation screen. A hidden tab ignores the keyboard and Escape (the other tab owns them). Default true. */
    active?: boolean;
}

function useMediaQuery(q: string): boolean {
    const get = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(q).matches : false);
    const [m, setM] = useState(get);
    useEffect(() => {
        if (typeof window.matchMedia !== 'function') return;
        const mq = window.matchMedia(q);
        const on = () => setM(mq.matches);
        on();
        mq.addEventListener('change', on);
        return () => mq.removeEventListener('change', on);
    }, [q]);
    return m;
}

const EMPTY_COPY: Record<InboxFilter, string> = {
    get all() { return i18n.t('All clear. Nothing needs you right now.'); }, get report() { return i18n.t('No open reports.'); }, get automod() { return i18n.t('No filter alerts.'); }, get join() { return i18n.t('Nobody is waiting to join.'); },
    get safety() { return i18n.t('No safety alerts this session.'); }, get appeal() { return i18n.t('No appeals waiting.'); }, get done() { return i18n.t('Nothing done yet.'); },
};

const NO_KEYS: ReadonlySet<string> = new Set();
const without = (s: ReadonlySet<string>, keys: Iterable<string>): Set<string> => { const n = new Set(s); for (const k of keys) n.delete(k); return n; };
const withAll = (s: ReadonlySet<string>, keys: Iterable<string>): Set<string> => { const n = new Set(s); for (const k of keys) n.add(k); return n; };
/** A big Delete shows "Marking done… 3 of 12" while it is paced; a small one just happens. */
const SHOW_PROGRESS_OVER = 4;
const UNDO_MS = 6000;

export const ModInbox: React.FC<ModInboxProps> = (props) => {
    const { serverId, serverName, token, userId, deviceId, myPermissions, isOwner, channels, onClose, active = true } = props;
    const toast = useToast();
    const viewer: Viewer = useMemo(() => ({ perms: myPermissions, isOwner }), [myPermissions, isOwner]);
    const narrow = useMediaQuery('(max-width: 1240px)');

    const [filter, setFilter] = useState<InboxFilter>('all');
    const [selectedKey, setSelectedKey] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [dlg, setDlg] = useState<{ action: ModAction; item: InboxItem } | null>(null);
    const [confirmDelete, setConfirmDelete] = useState<InboxItem | null>(null);
    const [deleting, setDeleting] = useState(false);
    // Rows deleted but not yet gone from the server's answer: hidden at once (instant feedback), shown again if the request fails.
    const [gone, setGone] = useState<ReadonlySet<string>>(NO_KEYS);
    const [checked, setChecked] = useState<ReadonlySet<string>>(NO_KEYS);
    const [anchor, setAnchor] = useState<string | null>(null);
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

    const data = useModInboxData(serverId, token, filter === 'done');
    // Contract (docs/plans/mod-ux-build3c-api.md, the moderator device flow): get this device's appeals drop box ready WHENEVER the Mod inbox
    // opens with appeals on, not only when an appeal is opened. After the key rotates (a moderator demoted, the 7-day periodic rotation) the
    // server answers INBOX_STALE to every new appeal until a moderator publishes the new epoch's key; with nothing pending there is nothing to
    // open, so publishing only from the appeal pane left appeals blocked until someone happened to be sent one. Shared with the pane (one
    // in-flight / recent promise per server), so this costs nothing extra.
    useDropBox(serverId, token, data.appealsOn);
    const { read, update: updateRead } = useInboxReadState(userId, serverId);

    // Names and avatars come from the cached roster (peek, then fetch once if cold).
    const [, setRosterTick] = useState(0);
    useEffect(() => subscribeRoster(() => setRosterTick(n => n + 1)), []);
    useEffect(() => { if (token && !peekRoster(serverId)) void refreshRoster(serverId, token).catch(() => undefined); }, [serverId, token]);
    const roster = peekRoster(serverId);
    const memberMap = useMemo(() => new Map((roster?.members ?? []).map(m => [m.user_id, m])), [roster]);
    const channelMap = useMemo(() => new Map(channels.map(c => [c.channel_id, c.name])), [channels]);
    const hasAutomationAlert = data.session.some(x => x.kind === 'automation_alert');
    const automationNames = useAutomationNames(serverId, token, hasAutomationAlert);
    const names: Names = useMemo(() => ({
        channel: (id) => (id ? channelMap.get(id) ?? null : null),
        member: (id) => { const m = id ? memberMap.get(id) : null; return m ? (m.nickname || m.username) : null; },
        automation: (id) => (id ? automationNames.get(id) ?? null : null),
    }), [channelMap, memberMap, automationNames]);
    const avatarOf = useCallback((id: string | null) => (id ? memberMap.get(id)?.avatar_url ?? null : null), [memberMap]);

    const inputs = useMemo(() => ({ reports: data.reports, alerts: data.alerts, joins: data.joins, session: data.session, appeals: data.appeals, doneReports: data.doneReports }), [data.reports, data.alerts, data.joins, data.session, data.appeals, data.doneReports]);
    const open = useMemo(() => buildOpenItems(inputs, names), [inputs, names]);
    const done = useMemo(() => buildDoneItems(inputs, names), [inputs, names]);
    const shown = useMemo(() => (gone.size ? open.filter(i => !gone.has(i.key)) : open), [open, gone]);
    const counts = useMemo(() => countItems(shown, done.length), [shown, done.length]);
    const items = useMemo(() => filterItems(shown, done, filter), [shown, done, filter]);
    const keys = useMemo(() => items.map(i => i.key), [items]);
    const sel = items.find(i => i.key === selectedKey) ?? items[0] ?? null;
    const inDone = filter === 'done';
    const checkedLive = useMemo(() => (inDone ? NO_KEYS : pruneChecked(checked, keys)), [inDone, checked, keys]);
    const plan = useMemo(() => (checkedLive.size ? bulkPlan(items, checkedLive, viewer, read) : null), [checkedLive, items, viewer, read]);
    const unread = useMemo(() => (inDone ? 0 : unreadCount(items, read)), [inDone, items, read]);
    // Read marks are pruned (rule 1) against what the server lists, only once it has answered.
    const listed = useMemo(() => (data.phase === 'ready' ? new Set(open.map(i => i.key)) : null), [data.phase, open]);
    // Row ages are relative to when the list last changed; no timer (SPEC: never poll).
    // eslint-disable-next-line react-hooks/purity, react-hooks/exhaustive-deps -- a clock read for display, recomputed when the items change
    const now = useMemo(() => Date.now(), [items]);

    // A hidden row whose item the server no longer lists is really gone: stop tracking it (so it shows if it ever comes back).
    useEffect(() => {
        if (!gone.size) return;
        const present = new Set(open.map(i => i.key));
        // eslint-disable-next-line react-hooks/set-state-in-effect -- reconciling optimistic hides with the server's list
        if ([...gone].some(k => !present.has(k))) setGone(g => new Set([...g].filter(k => present.has(k))));
    }, [open, gone]);

    const markReadItems = useCallback((its: readonly InboxItem[]) => updateRead(m => markRead(m, its, Date.now()), listed), [updateRead, listed]);
    const markUnreadItems = useCallback((its: readonly InboxItem[]) => updateRead(m => markUnread(m, its.map(i => i.key)), listed), [updateRead, listed]);

    const rowRefs = useRef(new Map<string, HTMLButtonElement>());
    /**
     * Select a row. `open` = the moderator chose it (click, Enter, J/K, arrows), which marks it read like opening an email; the first
     * row shown by default and the row that slides into place after a Delete are shown, not opened, so they keep their unread mark.
     */
    const select = useCallback((key: string | null, opts: { focus?: boolean; open?: boolean } = {}) => {
        setSelectedKey(key);
        if (key && opts.open) { const it = items.find(i => i.key === key); if (it) markReadItems([it]); }
        if (key && opts.focus) requestAnimationFrame(() => { const el = rowRefs.current.get(key); el?.focus(); el?.scrollIntoView?.({ block: 'nearest' }); });
    }, [items, markReadItems]);

    const dialogOpen = !!dlg || !!confirmDelete;
    useEscape(onClose, active && !dialogOpen);
    // While rows are checked, Escape clears the selection first (pushed after the line above, so it is on top).
    const clearChecks = useCallback(() => { setChecked(NO_KEYS); setAnchor(null); }, []);
    useEscape(clearChecks, active && !dialogOpen && checkedLive.size > 0);

    /** An automation alert that started from a report: jump to that report (open ones in Everything, closed ones in Done). */
    const openReport = useCallback((reportId: string) => {
        const key = `report:${reportId}`;
        if (open.some(i => i.key === key)) { setFilter('all'); select(key, { open: true }); return; }
        setFilter('done'); setSelectedKey(key); clearChecks();
    }, [open, select, clearChecks]);

    // ── actions ──
    const fail = useCallback((e: unknown, fallback: string) => toast.push({ kind: 'error', message: errMessage(e, fallback) }), [toast]);

    /** After the SELECTED row leaves the list, select the one that slid into its place. Another row leaving changes nothing. */
    const removeAndAdvance = useCallback((key: string) => { if (sel?.key === key) select(selectionAfterRemove(keys, key)); }, [sel, keys, select]);

    /** Undo a Delete: put the reports back (the only kind the API can reopen) and their read marks with them. */
    const undoTrash = useCallback(async (its: readonly InboxItem[], before: Record<string, number | undefined>, pending?: Promise<unknown>) => {
        if (!token) return;
        if (pending) { try { await pending; } catch { return; } } // the Delete failed, so the row is already back
        const reports = its.filter(canUndoTrash);
        if (!reports.length) return;
        const res = await runPaced(reports, () => 'report', it => (it.src.kind === 'report' ? reopenRequest(serverId, token, it.src.report.id) : Promise.resolve()));
        const back = res.ok.map(i => i.key);
        setGone(g => without(g, back));
        updateRead(m => restoreRead(m, Object.fromEntries(back.map(k => [k, before[k]]))));
        await data.refresh().catch(() => undefined);
        if (res.failed.length) toast.push({ kind: 'error', message: res.ok.length ? i18n.t('Brought back {count}. {count2} could not be reopened.', { count: res.ok.length, count2: res.failed.length }) : i18n.t('Could not bring that back. Reopen it from Done.') });
        else toast.push({ kind: 'success', message: reports.length < its.length ? i18n.t('{count, plural, one {Brought back # report. Alerts stay closed.} other {Brought back # reports. Alerts stay closed.}}', { count: res.ok.length }) : i18n.t('{count, plural, one {Brought back} other {Brought back #}}', { count: res.ok.length }) });
    }, [token, serverId, updateRead, data, toast]);

    /**
     * Delete (= Done / Dismiss, INBOX-EMAIL-SPEC rule 2) for one row: gone at once, the request behind it, Undo for reports. Shared
     * by the row's trash, `#` / Delete, E and the detail pane's Dismiss.
     */
    const trashOne = useCallback((item: InboxItem, opts: { focus?: boolean } = {}) => {
        if (!token || !canTrash(item, viewer) || gone.has(item.key)) return;
        const before = snapshotRead(read, [item.key]);
        if (sel?.key === item.key) select(selectionAfterRemove(keys, item.key), { focus: opts.focus });
        setGone(g => withAll(g, [item.key]));
        setChecked(c => (c.has(item.key) ? without(c, [item.key]) : c));
        const s = item.src;
        const pending = s.kind === 'safety' ? data.dismissAlert(s.alert)
            : s.kind === 'automod' ? data.dismissFilter(s.alert.id)
                : s.kind === 'report' ? data.patchReport(s.report.id, { status: 'dismissed' }) : Promise.resolve();
        const tkey = `mi-trash-${item.key}`;
        toast.push({
            key: tkey, kind: 'success', message: trashToast(item),
            ...(canUndoTrash(item) ? { durationMs: UNDO_MS, action: { label: i18n.t('Undo'), onClick: () => { void undoTrash([item], before, pending); } } } : {}),
        });
        pending.catch((e: unknown) => {
            setGone(g => without(g, [item.key]));
            toast.push({ key: tkey, kind: 'error', message: errMessage(e, item.kind === 'report' ? 'Could not delete that report. Try again.' : 'Could not close that alert. Try again.') });
        });
    }, [token, viewer, gone, read, sel, keys, select, data, toast, undoTrash]);

    /** Delete for every checked row that allows it (rule 5), paced under the API's per-route limit, one reload at the end. */
    const bulkTrash = useCallback(async () => {
        if (!token || !plan || !plan.trash.length || progress) return;
        const its = plan.trash;
        const ks = new Set(its.map(i => i.key));
        const before = snapshotRead(read, [...ks]);
        select(selectionAfterRemoveMany(keys, ks, sel?.key ?? null));
        setGone(g => withAll(g, ks));
        clearChecks();
        if (its.length > SHOW_PROGRESS_OVER) setProgress({ done: 0, total: its.length });
        const res = await runPaced(its, i => i.kind, it => doneRequest(serverId, token, it), {
            onProgress: (d, t) => { if (t > SHOW_PROGRESS_OVER) setProgress({ done: d, total: t }); },
        });
        setProgress(null);
        if (res.failed.length) setGone(g => without(g, res.failed.map(i => i.key)));
        await data.refresh().catch(() => undefined);
        if (res.ok.length) {
            toast.push({
                kind: 'success', message: bulkTrashToast(res.ok.length),
                ...(res.ok.some(canUndoTrash) ? { durationMs: UNDO_MS, action: { label: i18n.t('Undo'), onClick: () => { void undoTrash(res.ok, before); } } } : {}),
            });
        }
        if (res.failed.length) toast.push({ kind: 'error', message: i18n.t('Could not mark {count} done. Try again.', { count: res.failed.length }) });
    }, [token, plan, progress, read, keys, sel, select, clearChecks, serverId, data, toast, undoTrash]);

    const resolve = useCallback(async (item: InboxItem) => {
        if (busy || item.src.kind !== 'report') return;
        setBusy(true);
        try { await data.patchReport(item.src.report.id, { status: 'resolved' }); removeAndAdvance(item.key); toast.push({ kind: 'success', message: i18n.t('Report resolved') }); }
        catch (e) { fail(e, 'Could not resolve that report.'); } finally { setBusy(false); }
    }, [busy, data, removeAndAdvance, fail, toast]);

    const reopen = useCallback(async (item: InboxItem) => {
        if (busy || item.src.kind !== 'report') return;
        setBusy(true);
        try { await data.patchReport(item.src.report.id, { status: 'open' }); removeAndAdvance(item.key); toast.push({ kind: 'success', message: i18n.t('Report reopened') }); }
        catch (e) { fail(e, 'Could not reopen that report.'); } finally { setBusy(false); }
    }, [busy, data, removeAndAdvance, fail, toast]);

    const claim = useCallback(async (item: InboxItem) => {
        if (busy || item.src.kind !== 'report') return;
        const r = item.src.report;
        setBusy(true);
        try { await data.patchReport(r.id, { claim: !(userId && r.claimed_by === userId) }); }
        catch (e) { fail(e, 'Could not update that report.'); } finally { setBusy(false); }
    }, [busy, data, userId, fail]);

    const runDelete = useCallback(async () => {
        const item = confirmDelete;
        if (!item?.channelId || !item.messageId) return;
        setDeleting(true);
        try {
            await deleteChannelMessage(item.channelId, item.messageId, { token, deviceId, userId });
            toast.push({ kind: 'success', message: i18n.t('Message deleted for everyone') });
            setConfirmDelete(null);
        } catch (e) { fail(e, 'Could not delete that message.'); }
        finally { setDeleting(false); }
    }, [confirmDelete, token, deviceId, userId, fail, toast]);

    const act = useCallback((a: DetailAction, item: InboxItem | null = sel) => {
        if (!item || dialogOpen) return;
        if (!actionsFor(item, viewer).includes(a)) return;
        if (a === 'claim') void claim(item);
        else if (a === 'dismiss') trashOne(item, { focus: true });
        else if (a === 'delete') setConfirmDelete(item);
        else if (a === 'case') { if (item.memberId && props.onOpenHistory) props.onOpenHistory(item.memberId); }
        else if (item.memberId) setDlg({ action: a, item });
    }, [sel, dialogOpen, viewer, claim, trashOne, props]);

    const onRowAction = useCallback((item: InboxItem, a: RowActionId) => {
        if (a === 'read') markReadItems([item]);
        else if (a === 'unread') markUnreadItems([item]);
        else if (a === 'claim') void claim(item);
        else if (a === 'reopen') void reopen(item);
        else if (a === 'trash') trashOne(item, { focus: !!rowRefs.current.get(item.key)?.parentElement?.contains(document.activeElement) });
    }, [markReadItems, markUnreadItems, claim, reopen, trashOne]);

    const toggleCheck = useCallback((key: string, range: boolean) => {
        setChecked(c => toggleChecked(pruneChecked(c, keys), keys, key, anchor, range));
        setAnchor(key);
    }, [keys, anchor]);

    // ── keyboard (SPEC 2.8): J/K move, E done, D delete message, W warn, T time out, B ban, C case; plus the email keys
    //    (# / Delete / Backspace delete, Shift+I read, Shift+U unread, X select). With rows checked, E / # / Shift+I / Shift+U act on them. ──
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!active || dialogOpen || e.defaultPrevented) return;
            const t = e.target as HTMLElement | null;
            if (isTypingTarget(t)) return;
            if (t?.closest?.('[role="menu"],[role="dialog"],[role="listbox"]:not(.mi-list)')) return;
            const lk = listKeyAction(e);
            if (lk) {
                if (inDone) return;
                const targets = checkedLive.size ? items.filter(i => checkedLive.has(i.key)) : sel ? [sel] : [];
                if (!targets.length) return;
                e.preventDefault();
                if (lk === 'check') { if (sel) toggleCheck(sel.key, false); }
                else if (lk === 'read') markReadItems(targets);
                else if (lk === 'unread') markUnreadItems(targets);
                else if (checkedLive.size) void bulkTrash();
                else if (sel && canTrash(sel, viewer)) trashOne(sel, { focus: true });
                return;
            }
            const a = keyToAction(e);
            if (!a) return;
            if (a === 'next' || a === 'prev') {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!t?.closest?.('.mi-list')) return; }
                e.preventDefault();
                select(moveSelection(keys, sel?.key ?? null, a === 'next' ? 1 : -1), { focus: true, open: true });
                return;
            }
            if (a === 'dismiss' && checkedLive.size) { e.preventDefault(); void bulkTrash(); return; }
            if (!sel || !actionsFor(sel, viewer).includes(a)) return;
            e.preventDefault();
            act(a);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [active, dialogOpen, keys, items, sel, viewer, inDone, checkedLive, select, act, toggleCheck, markReadItems, markUnreadItems, bulkTrash, trashOne]);

    const showJoin = canDecideJoins(viewer) || counts.join > 0;
    // Appeals appear once the server takes them (or something is waiting / was answered), so an off server's inbox stays as it was.
    const showAppeals = data.appealsOn || counts.appeal > 0 || filter === 'appeal';
    const forbidden = data.phase === 'forbidden' || !canUseInbox(viewer);
    const dlgMember = dlg?.item;
    const listing = !forbidden && data.phase !== 'loading' && items.length > 0;

    return (
        <section className="mi" aria-label={i18n.t('Inbox')} data-testid="mod-inbox">
            <FilterRail
                filter={filter} counts={counts} onFilter={(f) => { setFilter(f); setSelectedKey(null); clearChecks(); }} showJoin={showJoin} showAppeals={showAppeals}
                onSafetySettings={props.onOpenSafetySettings}
            />

            <div className="mi-list-col">
                {!forbidden && <AutomodInboxBar serverId={serverId} token={token} />}
                {data.phase === 'error' && items.length > 0 && (
                    <div className="mi-banner" role="alert">
                        <AlertTriangle size={14} aria-hidden="true" /> {' '}{i18n.t('Could not refresh. Showing what we had.')}<button type="button" className="mi-btn is-sm" onClick={() => void data.reload()}>{i18n.t('Try again')}</button>
                    </div>
                )}
                {listing && !inDone && (
                    <ListHead
                        unread={unread} total={items.length} checkedCount={checkedLive.size} plan={plan} progress={progress}
                        onMarkAllRead={() => markReadItems(items)} onCheckAll={() => setChecked(new Set(keys))} onClearChecks={clearChecks}
                        onBulkRead={() => { if (plan) markReadItems(plan.items); }} onBulkUnread={() => { if (plan) markUnreadItems(plan.items); }}
                        onBulkTrash={() => void bulkTrash()}
                    />
                )}
                {data.phase === 'loading' && <SkeletonRows />}
                {data.phase === 'forbidden' || forbidden ? (
                    <div className="mi-state" role="alert"><span className="mi-state-ico"><AlertTriangle size={22} /></span><h3>{i18n.t('Not available')}</h3><p>{i18n.t('You need permission to kick, ban or manage messages to use Moderation.')}</p></div>
                ) : data.phase === 'error' && items.length === 0 ? (
                    <div className="mi-state is-error"><span className="mi-state-ico"><AlertTriangle size={22} /></span><h3>{i18n.t('Could not load the inbox')}</h3><p>{i18n.t('Check your connection, then try again.')}</p>
                        <button type="button" className="mi-btn" onClick={() => void data.reload()}>{i18n.t('Try again')}</button></div>
                ) : data.phase !== 'loading' && items.length === 0 ? (
                    <div className="mi-state">
                        <span className="mi-state-ico">{filter === 'all' ? <Inbox size={22} /> : <Search size={22} />}</span>
                        <h3>{filter === 'all' ? i18n.t('All clear') : EMPTY_COPY[filter]}</h3>
                        <p>{(filter === 'all' ? i18n.t('Nothing needs you right now.') : i18n.t('Nothing matches this filter.'))}</p>
                        {filter !== 'all' && <button type="button" className="mi-btn is-sm" onClick={() => setFilter('all')}>{i18n.t('Show everything')}</button>}
                    </div>
                ) : data.phase !== 'loading' && (
                    <ul className={`mi-list${checkedLive.size ? ' is-selecting' : ''}`} aria-label={i18n.t('Inbox items')}>
                        {items.map(it => {
                            const u = !inDone && isUnread(it, read);
                            return (
                                <ListRow
                                    key={it.key} item={it} selected={sel?.key === it.key} unread={u} checked={checkedLive.has(it.key)} selectable={!inDone}
                                    token={token} avatarOf={avatarOf} now={now} actions={rowActions(it, viewer, u, userId)} busy={busy}
                                    onSelect={() => select(it.key, { open: true })} onCheck={(range) => toggleCheck(it.key, range)} onAction={(a) => onRowAction(it, a)}
                                    rowRef={(el) => { if (el) rowRefs.current.set(it.key, el); else rowRefs.current.delete(it.key); }}
                                />
                            );
                        })}
                    </ul>
                )}
            </div>

            <div className="mi-detail-col" style={{ display: 'contents' }}>
                {sel && !forbidden ? (
                    <ModInboxDetail
                        key={sel.key} item={sel} viewer={viewer} serverId={serverId} token={token} userId={userId} narrow={narrow} busy={busy}
                        caseTick={data.caseTick} avatarOf={avatarOf} onAct={(a) => act(a, sel)} onReopen={() => void reopen(sel)} onResolve={() => void resolve(sel)}
                        onJump={props.onJumpToChannel && sel.channelId ? () => props.onJumpToChannel?.(sel.channelId as string, sel.messageId) : undefined}
                        onOpenHistory={props.onOpenHistory}
                        names={names} onOpenReport={openReport}
                        myPermissions={myPermissions} isOwner={isOwner} onAppealDecided={() => void data.reload()}
                        onDecide={(id, d) => {
                            setBusy(true);
                            void data.decideJoin(id, d)
                                .then(() => toast.push({ kind: 'success', message: d === 'approve' ? i18n.t('They are in.') : i18n.t('Request turned down.') }))
                                .catch((e) => { const s = (e as { response?: { status?: number } })?.response?.status; toast.push({ kind: 'error', message: s === 404 ? i18n.t('Someone else already decided that one.') : s === 429 ? i18n.t('Slow down a moment.') : errMessage(e, i18n.t('Could not save that decision.')) }); void data.reload(); })
                                .finally(() => setBusy(false));
                        }}
                        onDecideAll={async (d) => {
                            const ids = sel.src.kind === 'join' ? sel.src.requests.map(r => r.id) : [];
                            try { const n = await data.decideAllJoins(d, ids); toast.push({ kind: 'success', message: (d === 'approve' ? i18n.t('{n} let in', { n }) : i18n.t('{n} turned down', { n })) }); }
                            catch (e) { const s = (e as { response?: { status?: number } })?.response?.status; toast.push({ kind: 'error', message: s === 429 ? i18n.t('Bulk actions are limited to 2 a minute.') : i18n.t('Could not finish that.') }); }
                        }}
                    />
                ) : (
                    <div className="mi-detail" aria-hidden="true" />
                )}
            </div>

            {dlg && dlgMember?.memberId && (
                <ModerateMemberDialog
                    action={dlg.action} serverId={serverId} serverName={serverName} memberId={dlgMember.memberId} memberName={dlgMember.memberName ?? 'this member'}
                    avatarUrl={avatarOf(dlgMember.memberId)} token={token} myPermissions={myPermissions} isOwner={isOwner} requireReason={props.requireReason}
                    onDone={() => { void data.reload(); }} onOpenHistory={props.onOpenHistory} onClose={() => setDlg(null)}
                />
            )}
            <ClConfirm
                open={!!confirmDelete} onClose={() => { if (!deleting) setConfirmDelete(null); }} onConfirm={() => void runDelete()} danger loading={deleting}
                title={i18n.t('Delete this message for everyone?')} message={i18n.t('It disappears for every member. This cannot be undone.')} confirmLabel={i18n.t('Delete message')}
            />
        </section>
    );
};

