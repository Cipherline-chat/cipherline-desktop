import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { AtSign, Bot, CalendarDays, Download, Hash, History, ListFilter, Search, Tag, User, X } from 'lucide-react';
import { AUDIT_CATEGORIES, Permissions, hasPermission } from '@cipherline/shared';
import { ClConfirm, ClFilterMenu, ClMenu, ClMenuItem, ClSegment, ClButton } from '../../cl';
import type { ClFilterOption, ClSegmentOption } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { copyText } from '../../../utils/clipboard';
import { useEscape } from '../../../hooks/useEscape';
import { apiUrl } from '../../../utils/apiPath';
import { formatDateTime } from '../../../utils/a11y/timeFormat';
import { PageHeader, KitNote } from '../kit/ModKit';
import { coalesce, type AuditItem } from './auditCoalesce';
import {
    DEFAULT_FILTERS, PAGE_SIZE, RETENTION_DAYS, activeFilterChips, buildAuditParams, clearFilter, groupByDay, isFiltered, rangeLabel, toLocalDateInput,
    type AuditFilterState, type AuditRange, type AuditRow, type AuditViewId, type AuditWho,
} from './auditModel';
import { searchWords } from './auditSentence';
import { undoExplanation, type UndoOffer } from './auditDetail';
import {
    describeFailure, fetchAuditExport, fetchAuditFacets, fetchAuditPage, isCancel, undoRequests,
    type AuditFacets,
} from './auditApi';
import { AuditRowView, AuditSkeleton } from './AuditRows';
import { useAuditPeople } from './auditPeople';
import { AuditDetailPanel } from './AuditDetailPanel';
import { RemovedMessagesPanel, LogChannelsPanel } from './LogsPanels';
import '../../../styles/audit-log.css';
import * as i18n from '../../../i18n';

interface Props {
    server: { server_id: string; owner_user_id?: string | null };
    token: string | null;
    userId: string | null;
    myPermissions: bigint;
    /** Deep link ("Mod history"): open already filtered to this member. */
    initialMemberId?: string;
    /** A linked case number opens that case (Moderation -> Cases). */
    onOpenCase?: (caseNumber: number) => void;
}

const VIEWS: Array<{ id: AuditViewId; label: string; hint: string }> = [
    { id: 'everything', get label() { return i18n.t('Everything'); }, get hint() { return i18n.t('Every entry'); } },
    { id: 'moderation', get label() { return i18n.t('Moderation'); }, get hint() { return i18n.t('Bans, timeouts, deleted messages and safety actions, without joins and leaves'); } },
    { id: 'settings', get label() { return i18n.t('Settings history'); }, get hint() { return i18n.t('Changes with a before and after'); } },
];
const SUBTABS: Array<{ id: 'log' | 'channels' | 'edits'; label: string; tag?: string }> = [
    { id: 'log', get label() { return i18n.t('Audit log'); } }, { id: 'channels', get label() { return i18n.t('Log channels'); } }, { id: 'edits', get label() { return i18n.t('Removed messages'); } },
];
const WHO: ClSegmentOption<AuditWho>[] = [
    { value: 'everyone', get label() { return i18n.t('Everyone'); } }, { value: 'people', get label() { return i18n.t('People'); } }, { value: 'automated', get label() { return i18n.t('Automated'); } },
];
const RANGES: Array<{ id: AuditRange; label: string }> = [
    { id: 'today', get label() { return i18n.t('Today'); } }, { id: '7d', get label() { return i18n.t('Last 7 days'); } }, { id: '30d', get label() { return i18n.t('Last 30 days'); } }, { id: '90d', get label() { return i18n.t('Last {RETENTION_DAYS} days (everything we keep)', { RETENTION_DAYS }); } },
];

const longDate = (d: Date) => formatDateTime(d, undefined, { weekday: 'long', day: 'numeric', month: 'long' });

/** Date filter: presets plus "Pick dates…" (two day pickers limited to what we keep). */
const DateFilter: React.FC<{ value: AuditFilterState; onChange: (r: AuditRange, from: string | null, to: string | null) => void; now: Date }> = ({ value, onChange, now }) => {
    const [open, setOpen] = useState(false);
    const [picking, setPicking] = useState(value.range === 'custom');
    const [from, setFrom] = useState(value.from ?? '');
    const [to, setTo] = useState(value.to ?? '');
    const ref = useRef<HTMLButtonElement>(null);
    const min = toLocalDateInput(new Date(now.getTime() - RETENTION_DAYS * 86_400_000));
    const max = toLocalDateInput(now);
    const bad = !!from && !!to && from > to;
    const close = () => { setOpen(false); setPicking(value.range === 'custom'); };
    return (
        <>
            <button ref={ref} type="button" className={`mk-pill${value.range !== '90d' ? ' is-active' : ''}${open ? ' is-open' : ''}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
                <span className="mk-pill-ico" aria-hidden="true"><CalendarDays size={14} /></span>
                <span className="mk-pill-text">{value.range === '90d' ? i18n.t('Last {RETENTION_DAYS} days', { RETENTION_DAYS }) : rangeLabel(value)}</span>
            </button>
            <ClMenu open={open} onClose={close} anchorRef={ref} align="end" label={i18n.t('Date')} focusFirst contentWidth={260}>
                <div className="mk-scroll">
                    {RANGES.map(r => (
                        <ClMenuItem key={r.id} role="menuitem" checked={value.range === r.id} onSelect={() => { onChange(r.id, null, null); setOpen(false); }}>{r.label}</ClMenuItem>
                    ))}
                    <ClMenuItem checked={value.range === 'custom'} onSelect={() => setPicking(p => !p)}>{i18n.t('Pick dates…')}</ClMenuItem>
                    {picking && (
                        <div className="aud-dates">
                            <label>{i18n.t('From')}<input type="date" min={min} max={max} value={from} onChange={e => setFrom(e.target.value)} /></label>
                            <label>{i18n.t('To')}<input type="date" min={min} max={max} value={to} onChange={e => setTo(e.target.value)} /></label>
                            {bad && <div className="aud-dates-err" role="alert">{i18n.t('The start date is after the end date.')}</div>}
                            <ClButton size="sm" disabled={bad || (!from && !to)} onClick={() => { onChange('custom', from || null, to || null); setOpen(false); }}>{i18n.t('Show these dates')}</ClButton>
                        </div>
                    )}
                </div>
            </ClMenu>
        </>
    );
};

const ExportMenu: React.FC<{ onExport: (f: 'csv' | 'json') => void; busy: boolean }> = ({ onExport, busy }) => {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLButtonElement>(null);
    return (
        <>
            <button ref={ref} type="button" className="mk-pill" aria-haspopup="menu" aria-expanded={open} disabled={busy} onClick={() => setOpen(o => !o)}>
                <span className="mk-pill-ico" aria-hidden="true"><Download size={14} /></span><span className="mk-pill-text">{(busy ? i18n.t('Exporting…') : i18n.t('Export'))}</span>
            </button>
            <ClMenu open={open} onClose={() => setOpen(false)} anchorRef={ref} align="end" label={i18n.t('Export')} focusFirst contentWidth={300}>
                <div className="mk-scroll">
                    <ClMenuItem onSelect={() => { setOpen(false); onExport('csv'); }} description={i18n.t('Opens in a spreadsheet')}>{i18n.t('CSV file')}</ClMenuItem>
                    <ClMenuItem onSelect={() => { setOpen(false); onExport('json'); }} description={i18n.t('For other tools')}>{i18n.t('JSON file')}</ClMenuItem>
                </div>
                <div className="mk-menu-note">{i18n.t('Exports what the filters show: names, actions, reasons and times. No IP addresses and no message text. Owners, and members who can manage the server.')}</div>
            </ClMenu>
        </>
    );
};

export const AuditLogTab: React.FC<Props> = ({ server, token, userId, myPermissions, initialMemberId, onOpenCase }) => {
    const sid = server.server_id;
    const toast = useToast();
    const isOwner = server.owner_user_id === userId;
    const canExport = isOwner || hasPermission(myPermissions, Permissions.ADMINISTRATOR) || hasPermission(myPermissions, Permissions.MANAGE_SERVER);
    const people = useAuditPeople(sid, token);

    const [filters, setFilters] = useState<AuditFilterState>(() => (initialMemberId ? { ...DEFAULT_FILTERS, member: initialMemberId } : DEFAULT_FILTERS));
    const [qInput, setQInput] = useState('');
    const [rows, setRows] = useState<AuditRow[]>([]);
    const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
    const [error, setError] = useState<{ message: string; pending: boolean } | null>(null);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreError, setMoreError] = useState<string | null>(null);
    const [facets, setFacets] = useState<AuditFacets | null>(null);
    const [allTotal, setAllTotal] = useState<number | null>(null);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [activeId, setActiveId] = useState<string | null>(null);
    const [now, setNow] = useState(() => new Date());
    const [channels, setChannels] = useState<Array<{ channel_id: string; name: string }>>([]);
    const [undoing, setUndoing] = useState<{ offer: UndoOffer; entry: AuditRow } | null>(null);
    const [undoBusy, setUndoBusy] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [sub, setSub] = useState<'log' | 'channels' | 'edits'>('log');

    const ctl = useRef<AbortController | null>(null);
    const facetCtl = useRef<AbortController | null>(null);
    const rowEls = useRef(new Map<string, HTMLElement>());
    const scrollRef = useRef<HTMLDivElement>(null);
    const sentinel = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const selectNewest = useRef(false);

    useEffect(() => { const t = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(t); }, []);

    // Debounce the search box (250 ms); the previous in-flight request is cancelled by the next load.
    useEffect(() => {
        const t = setTimeout(() => setFilters(f => (f.q === qInput ? f : { ...f, q: qInput })), 250);
        return () => clearTimeout(t);
    }, [qInput]);

    const filtersKey = JSON.stringify(filters);

    const loadFirst = useCallback(async () => {
        if (!token) return;
        ctl.current?.abort();
        const c = new AbortController();
        ctl.current = c;
        setPhase(p => (p === 'ready' ? p : 'loading'));
        setError(null);
        setMoreError(null);
        try {
            const data = await fetchAuditPage(sid, token, buildAuditParams(filters, new Date(), { limit: PAGE_SIZE }), c.signal);
            setRows(data);
            setHasMore(data.length === PAGE_SIZE);
            setPhase('ready');
            setNow(new Date());
            if (selectNewest.current && data[0]) { selectNewest.current = false; setSelectedId(data[0].id); }
        } catch (e) {
            if (isCancel(e)) return;
            const f = describeFailure(e, i18n.t('The audit log could not be loaded.'));
            setError({ message: f.pending ? i18n.t('Search is not available on this server yet. Everything else still works.') : f.message, pending: f.pending });
            setPhase('error');
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filtersKey is the serialised `filters`
    }, [sid, token, filtersKey]);

    useEffect(() => { void loadFirst(); return () => ctl.current?.abort(); }, [loadFirst]);

    const loadMore = useCallback(async () => {
        if (!token || loadingMore || !hasMore || !rows.length) return;
        const cursor = rows[rows.length - 1].cursor ?? rows[rows.length - 1].created_at;
        setLoadingMore(true);
        setMoreError(null);
        const c = ctl.current;
        try {
            const data = await fetchAuditPage(sid, token, buildAuditParams(filters, new Date(), { limit: PAGE_SIZE, cursor }), c?.signal);
            setRows(prev => { const seen = new Set(prev.map(r => r.id)); return [...prev, ...data.filter(r => !seen.has(r.id))]; });
            setHasMore(data.length === PAGE_SIZE);
        } catch (e) {
            if (!isCancel(e)) setMoreError(describeFailure(e, i18n.t('Older entries could not be loaded.')).message);
        } finally { setLoadingMore(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filtersKey is the serialised `filters`
    }, [sid, token, rows, hasMore, loadingMore, filtersKey]);

    // Counts for the menus and the "N entries" label.
    useEffect(() => {
        if (!token) return;
        facetCtl.current?.abort();
        const c = new AbortController();
        facetCtl.current = c;
        fetchAuditFacets(sid, token, buildAuditParams(filters), c.signal).then(setFacets).catch(e => { if (!isCancel(e)) setFacets(null); });
        return () => c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filtersKey is the serialised `filters`
    }, [sid, token, filtersKey]);

    useEffect(() => {
        if (!token) return;
        const c = new AbortController();
        fetchAuditFacets(sid, token, {}, c.signal).then(f => setAllTotal(f.total)).catch(() => { /* the label just omits "of N" */ });
        axios.get(apiUrl`/servers/${sid}/channels`, { headers: { Authorization: `Bearer ${token}` }, signal: c.signal })
            .then(r => setChannels(Array.isArray(r.data) ? r.data : [])).catch(() => { /* channel filter lists what the log mentions */ });
        return () => c.abort();
    }, [sid, token]);

    // Infinite scroll: the list is the only scroll container.
    useEffect(() => {
        const el = sentinel.current;
        if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return;
        const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) void loadMore(); }, { root: scrollRef.current, rootMargin: '240px' });
        io.observe(el);
        return () => io.disconnect();
    }, [hasMore, loadMore, rows.length]);

    const items = useMemo<AuditItem[]>(() => coalesce(rows), [rows]);
    const groups = useMemo(() => groupByDay(items, it => new Date(it.kind === 'row' ? it.entry.created_at : it.entries[0].created_at), now, longDate), [items, now]);
    const itemId = (it: AuditItem) => (it.kind === 'row' ? it.entry.id : it.id);
    const selected = useMemo(() => items.find(it => itemId(it) === selectedId) ?? null, [items, selectedId]);
    const ids = useMemo(() => items.map(itemId), [items]);
    const words = useMemo(() => searchWords(filters.q), [filters.q]);

    // ── Filter option lists ──
    const categoryOptions = useMemo<ClFilterOption[]>(() => AUDIT_CATEGORIES.map(c => ({ value: c.id, label: c.label, description: c.description, count: facets?.categories?.[c.id] })), [facets]);
    const actorOptions = useMemo<ClFilterOption[]>(() => {
        const o: ClFilterOption[] = (facets?.actors ?? []).filter(a => a.label).map(a => ({
            value: a.actor_user_id ? `u:${a.actor_user_id}` : `l:${a.label}`, label: a.label as string, description: a.automated ? i18n.t('Automated') : undefined, count: a.count,
        }));
        if (filters.actor && !o.some(x => x.value === filters.actor)) o.unshift({ value: filters.actor, label: filters.actor.slice(2) });
        return o;
    }, [facets, filters.actor]);
    const memberOptions = useMemo<ClFilterOption[]>(() => {
        const m = new Map<string, string>();
        for (const p of people.values()) m.set(p.id, p.name);
        for (const r of rows) { if (r.target_user_id && r.target_username && !m.has(r.target_user_id)) m.set(r.target_user_id, `${r.target_username} (left)`); }
        if (filters.member && !m.has(filters.member)) m.set(filters.member, 'Someone');
        return [...m].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
    }, [people, rows, filters.member]);
    const channelOptions = useMemo<ClFilterOption[]>(() => {
        const m = new Map<string, string>(channels.map(c => [c.channel_id, `#${c.name}`]));
        for (const r of rows) { if (r.target_channel_id && r.target_channel_name && !m.has(r.target_channel_id)) m.set(r.target_channel_id, `#${r.target_channel_name} (deleted)`); }
        if (filters.channel && !m.has(filters.channel)) m.set(filters.channel, 'A channel');
        return [...m].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
    }, [channels, rows, filters.channel]);

    const lookup = {
        categoryLabel: (id: string) => AUDIT_CATEGORIES.find(c => c.id === id)?.label ?? id,
        actorLabel: (k: string) => actorOptions.find(o => o.value === k)?.label ?? k.slice(2),
        memberLabel: (id: string) => memberOptions.find(o => o.value === id)?.label ?? i18n.t('Someone'),
        channelLabel: (id: string) => channelOptions.find(o => o.value === id)?.label ?? i18n.t('A channel'),
    };
    const chips = activeFilterChips(filters, lookup);
    const filtered = isFiltered(filters);

    const matching = filters.categories.length && facets ? filters.categories.reduce((n, c) => n + (facets.categories?.[c] ?? 0), 0) : facets?.total ?? null;
    const countLabel = matching === null ? '' : filtered && allTotal !== null && allTotal !== matching ? i18n.t('{matching} of {allTotal} entries', { matching, allTotal }) : i18n.t('{matching, plural, one {# entry} other {# entries}}', { matching });

    const clearAll = () => { setFilters(DEFAULT_FILTERS); setQInput(''); };
    const set = (patch: Partial<AuditFilterState>) => setFilters(f => ({ ...f, ...patch }));

    // ── Keyboard: / search, arrows or J/K move, Enter opens, Esc closes details then clears search ──
    const focusRow = (id: string) => { setActiveId(id); rowEls.current.get(id)?.focus(); rowEls.current.get(id)?.scrollIntoView?.({ block: 'nearest' }); };
    const move = (dir: 1 | -1) => {
        if (!ids.length) return;
        const cur = ids.indexOf(activeId ?? selectedId ?? '');
        const next = cur < 0 ? (dir === 1 ? 0 : ids.length - 1) : Math.max(0, Math.min(ids.length - 1, cur + dir));
        focusRow(ids[next]);
    };
    const onRootKey = (e: React.KeyboardEvent) => {
        if (sub !== 'log') return;
        const t = e.target as HTMLElement;
        const typing = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable;
        if (e.key === '/' && !typing) { e.preventDefault(); searchRef.current?.focus(); return; }
        if (typing) return;
        if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); move(1); }
        else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); move(-1); }
    };
    // Esc closes the details first, then clears the search (through the shared Escape stack).
    useEscape(() => { if (selectedId) setSelectedId(null); else setQInput(''); }, !!selectedId || !!qInput);
    const registerRef = useCallback((id: string, el: HTMLElement | null) => { if (el) rowEls.current.set(id, el); else rowEls.current.delete(id); }, []);
    const tabStop = activeId && ids.includes(activeId) ? activeId : (selectedId && ids.includes(selectedId) ? selectedId : ids[0] ?? null);

    // ── Actions ──
    const doExport = async (format: 'csv' | 'json') => {
        if (!token) return;
        setExporting(true);
        try {
            const { blob, filename } = await fetchAuditExport(sid, token, format, buildAuditParams(filters));
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10_000);
            toast.push({ kind: 'success', message: (filtered ? i18n.t('Exported the filtered entries as {format}.', { format: format.toUpperCase() }) : i18n.t('Exported all entries as {format}.', { format: format.toUpperCase() })) });
        } catch (e) {
            const f = describeFailure(e, i18n.t('The export did not work. Try again in a minute.'));
            toast.push({ kind: 'error', message: f.status === 429 ? i18n.t('You can export twice a minute. Try again shortly.') : f.message });
        } finally { setExporting(false); }
    };

    const confirmUndo = async () => {
        if (!undoing || !token) return;
        const { offer, entry } = undoing;
        setUndoBusy(true);
        try {
            if (offer.kind === 'unban' && offer.userId) await undoRequests.unban(sid, token, offer.userId);
            else if (offer.kind === 'untimeout' && offer.userId) await undoRequests.untimeout(sid, token, offer.userId);
            else if (offer.kind === 'safety_level' && offer.level) await undoRequests.safetyLevel(sid, token, offer.level);
            else if (offer.kind === 'restore_channel' && offer.channelName) await undoRequests.restoreChannel(sid, token, offer.channelName, entry.created_at);
            toast.push({ kind: 'success', message: i18n.t('Done: {confirmLabel}. The log has its own entry for it.', { confirmLabel: offer.confirmLabel }) });
            setUndoing(null);
            selectNewest.current = true;
            await loadFirst();
        } catch (e) {
            toast.push({ kind: 'error', message: describeFailure(e, i18n.t('That could not be undone.')).message });
        } finally { setUndoBusy(false); }
    };

    const pivot = (p: { actor?: string; member?: string; categories?: string[]; q?: string }) => {
        if (p.q !== undefined) setQInput(p.q);
        setFilters(f => ({ ...f, ...(p.actor ? { actor: p.actor } : {}), ...(p.member ? { member: p.member } : {}), ...(p.categories ? { categories: p.categories } : {}) }));
        setSelectedId(null);
    };
    const copyId = (id: string) => {
        void copyText(id).then(ok => toast.push(ok ? { kind: 'success', message: i18n.t('Entry ID copied.') } : { kind: 'error', message: i18n.t('Could not copy. Select the ID in the details instead.') }));
    };

    return (
        <div className="aud" onKeyDown={onRootKey} data-testid="audit-log">
            <div className="aud-top">
                <PageHeader title={i18n.t('Audit log')} subtitle={i18n.t('Who did what in this server. Kept for {RETENTION_DAYS} days.', { RETENTION_DAYS })} actions={canExport && sub === 'log' ? <ExportMenu onExport={doExport} busy={exporting} /> : null} />
                <div className="aud-views aud-subtabs" role="tablist" aria-label={i18n.t('Audit log sections')}>
                    {SUBTABS.map(t => (
                        <button key={t.id} type="button" role="tab" id={`aud-sub-${t.id}`} aria-selected={sub === t.id} className={`aud-view${sub === t.id ? ' is-on' : ''}`} onClick={() => setSub(t.id)} data-testid={`aud-sub-${t.id}`}>
                            {t.label}{t.tag && <span className="aud-subtag" data-testid="pending-decision">{t.tag}</span>}
                        </button>
                    ))}
                </div>
            </div>
            {sub === 'channels' && <div className="aud-page" role="group" aria-labelledby="aud-sub-channels"><LogChannelsPanel server={server} token={token} isOwner={isOwner} /></div>}
            {sub === 'edits' && <div className="aud-page" role="group" aria-labelledby="aud-sub-edits"><RemovedMessagesPanel server={server} token={token} /></div>}

            <div className="aud-bar" hidden={sub !== 'log'}>
                <div className="aud-bar-row">
                    <div className="aud-views" role="group" aria-label={i18n.t('View')}>
                        {VIEWS.map(v => (
                            <button key={v.id} type="button" className={`aud-view${filters.view === v.id ? ' is-on' : ''}`} aria-pressed={filters.view === v.id} title={v.hint} onClick={() => set({ view: v.id })}>{v.label}</button>
                        ))}
                    </div>
                    <span className="aud-count" aria-live="polite" data-testid="audit-count">{countLabel}</span>
                </div>
                <div className="aud-bar-row">
                    <label className="aud-search">
                        <Search size={15} aria-hidden="true" />
                        <input
                            ref={searchRef}
                            value={qInput}
                            maxLength={100}
                            onChange={e => setQInput(e.target.value)}
                            placeholder={i18n.t('Search names, reasons, settings, case numbers…')}
                            aria-label={i18n.t('Search the audit log')}
                            data-testid="audit-search"
                        />
                        {qInput ? <button type="button" className="aud-search-x" aria-label={i18n.t('Clear search')} onClick={() => setQInput('')}><X size={13} /></button> : <kbd aria-hidden="true">/</kbd>}
                    </label>
                    <ClSegment options={WHO} value={filters.who} onChange={v => set({ who: v })} />
                </div>
                <div className="aud-bar-row aud-pills">
                    <ClFilterMenu label={i18n.t('Category')} noun="categories" icon={<Tag size={14} />} multi options={categoryOptions} value={filters.categories} onChange={v => set({ categories: v })} />
                    <ClFilterMenu label={i18n.t('Done by')} icon={<User size={14} />} options={actorOptions} value={filters.actor ? [filters.actor] : []} onChange={v => set({ actor: v[0] ?? null })} searchPlaceholder="Find a person or tool" clearLabel="Anyone" emptyText={i18n.t('No one has done anything yet.')} searchable />
                    <ClFilterMenu label={i18n.t('About member')} icon={<AtSign size={14} />} options={memberOptions} value={filters.member ? [filters.member] : []} onChange={v => set({ member: v[0] ?? null })} searchPlaceholder="Find a member, even one who left" clearLabel="Anyone" align="end" searchable />
                    <ClFilterMenu label={i18n.t('Channel')} icon={<Hash size={14} />} options={channelOptions} value={filters.channel ? [filters.channel] : []} onChange={v => set({ channel: v[0] ?? null })} searchPlaceholder="Find a channel" clearLabel="Any channel" emptyText={i18n.t('No channels yet.')} align="end" searchable />
                    <DateFilter value={filters} now={now} onChange={(range, from, to) => set({ range, from, to })} />
                    <button type="button" className={`mk-pill${filters.ai ? ' is-active' : ''}`} aria-pressed={filters.ai} onClick={() => set({ ai: !filters.ai })} data-testid="audit-ai-filter">
                        <span className="mk-pill-ico" aria-hidden="true"><Bot size={14} /></span><span className="mk-pill-text">{i18n.t('Made through an AI assistant')}</span>
                    </button>
                </div>
                {chips.length > 0 && (
                    <div className="aud-bar-row aud-active" aria-label={i18n.t('Active filters')}>
                        {chips.map(c => (
                            <span key={c.key} className="aud-chip">{c.label}<button type="button" aria-label={i18n.t('Remove filter: {cLabel}', { cLabel: c.label })} onClick={() => { setFilters(f => clearFilter(f, c.key)); if (c.key === 'q') setQInput(''); }}><X size={11} /></button></span>
                        ))}
                        <button type="button" className="mk-link" onClick={clearAll}>{i18n.t('Clear all')}</button>
                    </div>
                )}
            </div>

            <div className={`aud-main${selected ? ' has-detail' : ''}`} hidden={sub !== 'log'}>
                <div className="aud-scroll" ref={scrollRef} data-testid="audit-scroll">
                    {phase === 'loading' && <AuditSkeleton />}
                    {phase === 'error' && (
                        <div className="aud-state" role="alert" data-testid="audit-error">
                            <History size={22} aria-hidden="true" />
                            <div className="aud-state-h">{(error?.pending ? i18n.t('Search is not ready yet') : i18n.t('The log did not load'))}</div>
                            <div className="aud-state-p">{error?.message}</div>
                            <div className="aud-state-actions">
                                {error?.pending && qInput && <ClButton variant="ghost" size="sm" onClick={() => setQInput('')}>{i18n.t('Clear the search')}</ClButton>}
                                <ClButton size="sm" onClick={() => void loadFirst()}>{i18n.t('Try again')}</ClButton>
                            </div>
                        </div>
                    )}
                    {phase === 'ready' && rows.length === 0 && (
                        <div className="aud-state" data-testid="audit-empty">
                            <ListFilter size={22} aria-hidden="true" />
                            <div className="aud-state-h">{(filtered ? i18n.t('Nothing matches those filters') : i18n.t('No entries yet'))}</div>
                            <div className="aud-state-p">{(filtered ? i18n.t('Try a wider date range, fewer filters or a different word.') : i18n.t('Actions in this server show up here as they happen.'))}</div>
                            {filtered && <div className="aud-state-actions"><ClButton size="sm" onClick={clearAll}>{i18n.t('Clear filters')}</ClButton></div>}
                        </div>
                    )}
                    {phase === 'ready' && rows.length > 0 && (
                        <div role="listbox" aria-label={i18n.t('Audit log entries')} aria-activedescendant={undefined}>
                            {groups.map((g, gi) => (
                                <section key={g.key} className="aud-day" aria-label={g.label}>
                                    <h3 className="aud-day-h">{g.label}{(gi < groups.length - 1 || !hasMore) && <span className="aud-day-n">{g.items.reduce((n, it) => n + (it.kind === 'row' ? 1 : it.entries.length), 0)}</span>}</h3>
                                    <ul className="aud-list">
                                        {g.items.map(it => (
                                            <AuditRowView key={itemId(it)} item={it} selected={itemId(it) === selectedId} active={itemId(it) === tabStop} now={now} people={people} token={token}
                                                words={words} perms={myPermissions} isOwner={isOwner} onSelect={id => { setSelectedId(id); setActiveId(id); }} registerRef={registerRef} />
                                        ))}
                                    </ul>
                                </section>
                            ))}
                            <div ref={sentinel} className="aud-end" aria-hidden="true" />
                            {loadingMore && <AuditSkeleton rows={3} />}
                            {moreError && <KitNote tone="caution" action={<button type="button" className="mk-link" onClick={() => void loadMore()}>{i18n.t('Try again')}</button>}>{moreError}</KitNote>}
                            {hasMore && !loadingMore && !moreError && <div className="aud-more"><ClButton variant="ghost" size="sm" onClick={() => void loadMore()}>{i18n.t('Load older entries')}</ClButton></div>}
                            {!hasMore && <div className="aud-more aud-faint" data-testid="audit-end">{i18n.t('That is everything from the last {RETENTION_DAYS} days. Older entries are deleted automatically.', { RETENTION_DAYS })}</div>}
                        </div>
                    )}
                </div>
                {selected && (
                    <AuditDetailPanel item={selected} people={people} token={token} now={now} perms={myPermissions} isOwner={isOwner}
                        onPivot={pivot} onOpenCase={onOpenCase} onUndo={(offer, entry) => setUndoing({ offer, entry })} onCopyId={copyId} onClose={() => setSelectedId(null)} />
                )}
            </div>

            <ClConfirm
                open={!!undoing}
                onClose={() => !undoBusy && setUndoing(null)}
                onConfirm={() => void confirmUndo()}
                title={undoing?.offer.label ?? i18n.t('Undo')}
                message={undoing ? undoExplanation(undoing.offer) : undefined}
                confirmLabel={undoing?.offer.confirmLabel ?? i18n.t('Undo')}
                loading={undoBusy}
            />
        </div>
    );
};
