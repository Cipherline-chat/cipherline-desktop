/**
 * Server Settings → Members (owner, 2026-12-04: "the members list should be redone, more controls, filters, etc. and
 * you should be able to view profiles from within there too").
 *
 * Data: the roster the client already holds (serverRosterCache: one `GET servers/:id/members` + `GET roles`, shared
 * with the member panel), filtered, sorted and selected here, and rendered as a virtualized list — a server with
 * thousands of members mounts ~20 rows and makes no request per row. Presence is the live `friendStatuses` map, with
 * the roster's own `status` as the pre-snapshot fallback (the member panel's rule). Profiles open in place through the
 * app's one ProfileModal (ProfileOpenContext), which owns its own fetching.
 *
 * Every action goes through an existing route and the server re-checks permission, hierarchy and protected roles. The
 * permission helpers here only decide which controls to SHOW.
 */
import { botOf } from '../../../utils/apps/botPeople';
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import {
    AlertTriangle, ArrowUpDown, Ban as BanIcon, Clock, Copy, Crown, Gavel, Hourglass, IdCard, Pencil, RefreshCw, Search, Shield,
    ShieldAlert, Sparkles, UserMinus, UserRound, Users, X, TriangleAlert, Tags,
} from 'lucide-react';
import { ClButton, ClMenu, ClMenuItem, ClMenuSeparator, ClSearch, ClSegment, ClFilterMenu } from '../../cl';
import type { ClFilterOption } from '../../cl';
import { PasswordConfirmDialog } from '../../dialog/PasswordConfirmDialog';
import { DialogText } from '../../dialog/DialogFrame';
import { ModerateMemberDialog } from '../moderate/ModerateMemberDialog';
import { BanByIdDialog } from '../moderate/BanByIdDialog';
import { canEndTimeout, type ModAction } from '../moderate/moderateModel';
import { BulkMembersDialog, type BulkKind } from './BulkMembersDialog';
import { MemberRow, HeaderCheck } from './MemberRow';
import { useVirtualRows, scrollTopFor } from './virtualRows';
import {
    EMPTY_FILTERS, DEFAULT_SORT, JOINED_WINDOWS, NO_ROLE, SORTS, STATUS_FILTERS, activeFilterCount, countMembers, displayName, filterMembers,
    formatCount, hasAnyFilter, orderedRoles, outranks, pruneSelection, selectAllListed, selectRange, selectionState, sortMembers, timedOutUntil, toggleAllListed,
    toggleSelected, topRolePosition, viewerCaps, type JoinedWindow, type ListContext, type MemberFilters, type MemberSort, type StatusFilter,
} from './memberListModel';
import { useServerRoster } from '../../../hooks/useServerRoster';
import { refreshRoster, type RosterMember } from '../../../utils/serverRosterCache';
import { useRolePicker } from '../../../contexts/RolePickerContext';
import { useOpenProfile } from '../../../contexts/ProfileOpenContext';
import { useToast } from '../../../contexts/ToastContext';
import { useEscape } from '../../../hooks/useEscape';
import { SERVER_ROSTER_EVENT } from '../../../utils/modEvents';
import { resolvePresence } from '../../../utils/presenceState';
import type { FriendStatusEntry } from '../../../utils/userStatusModel';
import { roleSwatchBackground } from '../../../utils/roleStyle';
import { writeToClipboard } from '../../../utils/clipboard';
import { requestMoment } from '../../../utils/moments';
import { transferStorageNote } from '../../../utils/serverStorageCopy';
import { apiUrl } from '../../../utils/apiPath';
import type { ServerInfo } from '../../../hooks/useServers';
import '../../../styles/mod-kit.css';
import '../../../styles/server-members.css';
import * as i18n from '../../../i18n';

const ROW_H = 56;
/** Settings > Members refetch delay after a roster poke (a burst of joins costs one request). */
const REFRESH_DEBOUNCE_MS = 400;

export interface ServerMembersPageProps {
    server: ServerInfo;
    token: string | null;
    userId: string | null;
    myPermissions: bigint;
    onServerUpdated: (u: Partial<ServerInfo>) => void;
    /** Owner during storage grace: members with Pro (null = not applicable). */
    proMemberIds?: string[] | null;
    proOnly?: boolean;
    onProOnlyChange?: (v: boolean) => void;
    /** A search result or deep link asking for a view; `nonce` re-applies it. */
    chipRequest?: { chip: 'banned' | 'timed_out'; nonce: number };
    /** "Waiting to join" is work, so it opens the Mod inbox instead of a list here. */
    onOpenModInbox?: () => void;
    waitingCount?: number;
    /** Live presence (Dashboard's map). Absent: the roster's own status is used. */
    friendStatuses?: Record<string, FriendStatusEntry>;
    presenceAuthoritative?: boolean;
    /** The banned list (lives in ServerSettingsModal). */
    renderBans: () => React.ReactNode;
}

type View = 'members' | 'banned';

function useNow(everyMs: number): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => { const t = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(t); }, [everyMs]);
    return now;
}

export const ServerMembersPage: React.FC<ServerMembersPageProps> = ({
    server, token, userId, myPermissions, onServerUpdated, proMemberIds, proOnly, onProOnlyChange, chipRequest, onOpenModInbox, waitingCount,
    friendStatuses, presenceAuthoritative, renderBans,
}) => {
    const sid = server.server_id;
    const ownerId = server.owner_user_id;
    const isOwner = !!userId && ownerId === userId;
    const caps = useMemo(() => viewerCaps(myPermissions, isOwner), [myPermissions, isOwner]);
    const toast = useToast();
    const openProfile = useOpenProfile();
    const rolePicker = useRolePicker();
    const canAssignRoles = !!rolePicker?.canAssignRoles(sid);
    const now = useNow(30_000);

    // ── View + deep links ────────────────────────────────────────────────────
    const [view, setView] = useState<View>(chipRequest?.chip === 'banned' ? 'banned' : 'members');
    const [filters, setFilters] = useState<MemberFilters>(() => ({ ...EMPTY_FILTERS, timedOut: chipRequest?.chip === 'timed_out', proOnly: !!proOnly }));
    const [sort, setSort] = useState<MemberSort>(DEFAULT_SORT);
    const applied = useRef(chipRequest?.nonce);
    useEffect(() => {
        if (!chipRequest || applied.current === chipRequest.nonce) return;
        applied.current = chipRequest.nonce;
        if (chipRequest.chip === 'banned') setView('banned');
        else { setView('members'); setFilters(f => ({ ...f, timedOut: true })); }
    }, [chipRequest]);
    // The Pro filter is owned by the modal (Storage links to it); mirror it both ways.
    useEffect(() => { setFilters(f => (f.proOnly === !!proOnly ? f : { ...f, proOnly: !!proOnly })); }, [proOnly]);
    const setFilter = useCallback(<K extends keyof MemberFilters>(k: K, v: MemberFilters[K]) => {
        setFilters(f => ({ ...f, [k]: v }));
        if (k === 'proOnly') onProOnlyChange?.(v as boolean);
    }, [onProOnlyChange]);
    const clearFilters = () => { setFilters(f => ({ ...EMPTY_FILTERS, query: f.query })); if (proOnly) onProOnlyChange?.(false); };

    // ── Data ─────────────────────────────────────────────────────────────────
    const roster = useServerRoster(sid);
    const [loadError, setLoadError] = useState(false);
    const [retrying, setRetrying] = useState(false);
    const load = useCallback((force: boolean) => {
        if (!token) return Promise.resolve();
        return refreshRoster(sid, token, { force }).then(() => setLoadError(false), () => setLoadError(true));
    }, [sid, token]);
    useEffect(() => { void load(false); }, [load]);
    useEffect(() => {
        let t: ReturnType<typeof setTimeout> | null = null;
        const poke = (ev: Event) => {
            if ((ev as CustomEvent<{ server_id?: string }>).detail?.server_id !== sid) return;
            if (t) clearTimeout(t);
            t = setTimeout(() => { t = null; void load(true); }, REFRESH_DEBOUNCE_MS);
        };
        window.addEventListener(SERVER_ROSTER_EVENT, poke);
        return () => { if (t) clearTimeout(t); window.removeEventListener(SERVER_ROSTER_EVENT, poke); };
    }, [sid, load]);
    const retry = () => { setRetrying(true); void load(true).finally(() => setRetrying(false)); };

    const members = roster?.members ?? EMPTY_MEMBERS;
    const roles = roster?.roles;
    const rolePos = useMemo(() => new Map((roles ?? []).map(r => [r.role_id, r.position])), [roles]);
    const proSet = useMemo(() => (proMemberIds ? new Set(proMemberIds) : null), [proMemberIds]);
    const showPro = !!proSet && isOwner;

    const presenceOf = useCallback((m: RosterMember) => resolvePresence(friendStatuses?.[m.user_id], m, !!presenceAuthoritative), [friendStatuses, presenceAuthoritative]);
    const statusOf = useCallback((m: RosterMember) => presenceOf(m).status, [presenceOf]);

    // Filter + sort. Presence changes every few seconds in a big server, so the (O(n log n)) list only depends on it
    // when a status filter or the "Online first" sort actually reads it.
    const query = useDeferredValue(filters.query);
    const readsStatus = filters.statuses.length > 0 || sort === 'status';
    const statusDep = readsStatus ? statusOf : null;
    // The clock ticks every 30 s; the list only needs the minute (timeouts ending, "joined in the last 24 h").
    const listNow = Math.floor(now / 60_000) * 60_000;
    const listed = useMemo(() => {
        const ctx: ListContext = { now: listNow, statusOf: statusDep ?? statusOf, rolePos, proSet, ownerId };
        return sortMembers(filterMembers(members, { ...filters, query }, ctx), sort, ctx);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- statusOf is read through statusDep on purpose (see above)
    }, [members, filters.roleIds, filters.statuses, filters.joined, filters.timedOut, filters.imported, filters.proOnly, query, sort, rolePos, proSet, ownerId, statusDep, listNow]);
    const counts = useMemo(() => countMembers(members, { now, statusOf }), [members, statusOf, now]);
    const listedIds = useMemo(() => listed.map(m => m.user_id), [listed]);
    const indexOf = useMemo(() => new Map(listedIds.map((id, i) => [id, i])), [listedIds]);
    const byId = useMemo(() => new Map(members.map(m => [m.user_id, m])), [members]);

    // ── What this viewer may do to whom ──────────────────────────────────────
    const viewerTop = useMemo(() => {
        const me = userId ? byId.get(userId) : undefined;
        return isOwner ? Number.POSITIVE_INFINITY : me ? topRolePosition(me, rolePos, ownerId) : -1;
    }, [byId, userId, isOwner, rolePos, ownerId]);
    const canActOn = useCallback((m: RosterMember) => outranks(userId, viewerTop, m, topRolePosition(m, rolePos, ownerId), ownerId), [userId, viewerTop, rolePos, ownerId]);
    const selectable = useCallback((id: string) => caps.bulk && id !== userId && id !== ownerId, [caps.bulk, userId, ownerId]);

    // ── Selection ────────────────────────────────────────────────────────────
    const [selected, setSelected] = useState<Set<string>>(() => new Set());
    const anchor = useRef<string | null>(null);
    const present = useMemo(() => new Set(members.map(m => m.user_id)), [members]);
    useEffect(() => { setSelected(s => pruneSelection(s, present)); }, [present]);
    const selState = selectionState(selected, listedIds.filter(selectable));
    useEscape(() => setSelected(new Set()), selected.size > 0 && view === 'members');
    // Esc in a search box that has text clears the text first; Settings closes on the next Esc.
    const [searchFocused, setSearchFocused] = useState(false);
    useEscape(() => setFilter('query', ''), searchFocused && !!filters.query && view === 'members');

    const pick = useCallback((id: string, opts: { range?: boolean; value?: boolean } = {}) => {
        if (!selectable(id)) return;
        setSelected(s => {
            const value = opts.value ?? !s.has(id);
            if (opts.range && anchor.current) {
                const order = listedIds.filter(selectable);
                return selectRange(s, order, anchor.current, id, value);
            }
            const next = value === s.has(id) ? s : toggleSelected(s, id);
            return next;
        });
        anchor.current = id;
    }, [selectable, listedIds]);

    // ── Keyboard focus (by member, so it survives re-sorting) ────────────────
    const [focusId, setFocusId] = useState<string | null>(null);
    const focusIdx = focusId ? indexOf.get(focusId) ?? -1 : -1;
    const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
    const win = useVirtualRows(scrollEl, listed.length, ROW_H);
    const reveal = useCallback((i: number) => {
        if (!scrollEl || i < 0) return;
        const next = scrollTopFor(i, ROW_H, scrollEl.scrollTop, scrollEl.clientHeight);
        if (next !== scrollEl.scrollTop) scrollEl.scrollTop = next;
    }, [scrollEl]);
    // A new filter or sort starts at the top.
    useEffect(() => { if (scrollEl) scrollEl.scrollTop = 0; }, [scrollEl, query, filters.roleIds, filters.statuses, filters.joined, filters.timedOut, filters.imported, filters.proOnly, sort]);

    // ── Profile, roles, menus ────────────────────────────────────────────────
    const roleCtxFor = useCallback((m: RosterMember, autoEditNickname = false) => ({
        roleIds: [...m.role_ids],
        roles: (roles ?? []).filter(r => !r.is_everyone).map(r => ({ role_id: r.role_id, name: r.name, color: r.color })),
        serverId: sid,
        currentNickname: m.nickname,
        canSetNickname: m.user_id === userId || (caps.nickname && (isOwner || canActOn(m))),
        autoEditNickname,
    }), [roles, sid, userId, caps.nickname, isOwner, canActOn]);
    const showProfile = useCallback((m: RosterMember, anchorPt: { x: number; y: number }, autoEditNickname = false) => {
        openProfile?.(m.user_id, anchorPt, roleCtxFor(m, autoEditNickname));
    }, [openProfile, roleCtxFor]);
    const rowAnchor = (id: string): { x: number; y: number } => {
        const el = document.getElementById(rowDomId(id));
        const r = el?.querySelector('.smp-names')?.getBoundingClientRect() ?? el?.getBoundingClientRect();
        return r ? { x: Math.round(r.left + 24), y: Math.round(r.top + 8) } : { x: window.innerWidth / 2, y: 120 };
    };
    const openRoles = useCallback((m: RosterMember, el: HTMLElement) => {
        if (!rolePicker) return;
        setFocusId(m.user_id);
        const r = el.getBoundingClientRect();
        rolePicker.open({ serverId: sid, userId: m.user_id, anchor: { x: r.left - 6, y: r.bottom + 4 }, displayName: displayName(m), fallbackRoleIds: m.role_ids, returnFocusTo: el as HTMLButtonElement });
    }, [rolePicker, sid]);

    const [menu, setMenu] = useState<{ id: string; el: HTMLElement } | null>(null);
    const menuAnchor = useRef<HTMLElement | null>(null);
    const openMenu = useCallback((m: RosterMember, el: HTMLElement) => {
        menuAnchor.current = el;
        setFocusId(m.user_id);
        setMenu(cur => (cur?.id === m.user_id ? null : { id: m.user_id, el }));
    }, []);
    const menuMember = menu ? byId.get(menu.id) ?? null : null;

    const [memberAction, setMemberAction] = useState<{ action: ModAction; member: RosterMember; endTimeout?: boolean } | null>(null);
    const [bulk, setBulk] = useState<{ kind: BulkKind; ids: string[]; roleId?: string } | null>(null);
    const [banById, setBanById] = useState(false);

    // ── Row events ───────────────────────────────────────────────────────────
    const onRowClick = useCallback((m: RosterMember, e: React.MouseEvent<HTMLDivElement>) => {
        setFocusId(m.user_id);
        if ((e.ctrlKey || e.metaKey) && selectable(m.user_id)) { pick(m.user_id); return; }
        if (e.shiftKey && selectable(m.user_id)) { pick(m.user_id, { range: true, value: true }); return; }
        showProfile(m, { x: e.clientX + 12, y: e.clientY - 20 });
    }, [selectable, pick, showProfile]);
    const onCheck = useCallback((m: RosterMember, e: React.MouseEvent<HTMLButtonElement>) => {
        setFocusId(m.user_id);
        pick(m.user_id, { range: e.shiftKey });
    }, [pick]);

    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!listed.length) return;
        const cur = focusIdx < 0 ? -1 : focusIdx;
        const pageRows = Math.max(1, Math.floor((scrollEl?.clientHeight ?? ROW_H * 8) / ROW_H) - 1);
        const go = (i: number) => {
            const n = Math.max(0, Math.min(listed.length - 1, i));
            const id = listedIds[n];
            setFocusId(id);
            reveal(n);
            if (e.shiftKey && selectable(id)) {
                if (!anchor.current && cur >= 0) anchor.current = listedIds[cur];
                pick(id, { range: true, value: true });
            }
        };
        const k = e.key;
        if (k === 'ArrowDown') { e.preventDefault(); go(cur + 1); }
        else if (k === 'ArrowUp') { e.preventDefault(); go(cur < 0 ? 0 : cur - 1); }
        else if (k === 'PageDown') { e.preventDefault(); go(cur + pageRows); }
        else if (k === 'PageUp') { e.preventDefault(); go(cur - pageRows); }
        else if (k === 'Home') { e.preventDefault(); go(0); }
        else if (k === 'End') { e.preventDefault(); go(listed.length - 1); }
        else if (k === ' ' && cur >= 0) { e.preventDefault(); pick(listedIds[cur]); }
        else if (k === 'Enter' && cur >= 0) { e.preventDefault(); showProfile(listed[cur], rowAnchor(listedIds[cur])); }
        else if ((k === 'ContextMenu' || (k === 'F10' && e.shiftKey)) && cur >= 0) {
            e.preventDefault();
            const btn = document.getElementById(rowDomId(listedIds[cur]))?.querySelector<HTMLElement>('.smp-icobtn:last-child');
            if (btn) openMenu(listed[cur], btn);
        }
        else if ((k === 'a' || k === 'A') && (e.ctrlKey || e.metaKey) && caps.bulk) { e.preventDefault(); setSelected(s => selectAllListed(s, listedIds, selectable)); }
    };

    // ── Ownership transfer (owner only) ──────────────────────────────────────
    const [transferTo, setTransferTo] = useState<RosterMember | null>(null);
    const [transferShown, setTransferShown] = useState<RosterMember | null>(null);
    if (transferTo && transferTo !== transferShown) setTransferShown(transferTo);
    const [transferPassword, setTransferPassword] = useState('');
    const [transferError, setTransferError] = useState<string | null>(null);
    const [transferring, setTransferring] = useState(false);
    const closeTransfer = () => { setTransferTo(null); setTransferPassword(''); setTransferError(null); };
    const doTransfer = async (target: string) => {
        if (!token || !transferPassword.trim()) return;
        setTransferring(true);
        setTransferError(null);
        try {
            await axios.post(apiUrl`/servers/${sid}/transfer`, { new_owner_user_id: target, password: transferPassword }, { headers: { Authorization: `Bearer ${token}` } });
            onServerUpdated({ owner_user_id: target });
            closeTransfer();
        } catch (e: unknown) {
            setTransferError((e as { response?: { data?: { message?: string } } })?.response?.data?.message ?? i18n.t('Failed to transfer ownership'));
        } finally { setTransferring(false); }
    };

    // ── Filter menus ─────────────────────────────────────────────────────────
    const ordered = useMemo(() => orderedRoles(roles ?? []), [roles]);
    const roleOptions: ClFilterOption[] = useMemo(() => [
        ...ordered.map(r => ({
            value: r.role_id, label: r.name, count: counts.byRole.get(r.role_id) ?? 0,
            icon: <span className="smp-role-dot" style={{ background: roleSwatchBackground(r) ?? 'var(--cl-faint)' }} />,
        })),
        { value: NO_ROLE, label: i18n.t('No roles'), count: counts.noRole },
    ], [ordered, counts]);
    const statusOptions: ClFilterOption[] = STATUS_FILTERS.map(s => ({ value: s.id, label: s.label, count: counts.byStatus[s.id] }));
    const joinedOptions: ClFilterOption[] = JOINED_WINDOWS.map(w => ({ value: w.id, label: w.label }));
    const sortOptions: ClFilterOption[] = SORTS.map(s => ({ value: s.id, label: s.label }));
    const showTimedOut = !!roster && (caps.timeout || counts.timedOut > 0);
    const showImported = counts.imported > 0;
    const nFilters = activeFilterCount(filters);

    // ── Bulk ─────────────────────────────────────────────────────────────────
    const selIds = useMemo(() => [...selected], [selected]);
    const startBulk = (kind: BulkKind, roleId?: string) => setBulk({ kind, ids: selIds, roleId });
    const [bulkRolesOpen, setBulkRolesOpen] = useState(false);
    const [bulkRoleMode, setBulkRoleMode] = useState<'add' | 'remove'>('add');
    const bulkRolesBtn = useRef<HTMLButtonElement>(null);
    const actorHighest = rolePicker?.actorHighest(sid) ?? viewerTop;
    const assignable = ordered.filter(r => isOwner || r.position < actorHighest);

    const loading = !roster && !loadError;
    const isEmptyServer = !!roster && members.length <= 1;

    return (
        <div className={`smp${caps.bulk ? '' : ' no-select'}`} data-testid="server-members">
            <div className="smp-top">
                <ClSegment<View>
                    value={view}
                    onChange={v => { setView(v); setMenu(null); }}
                    options={[
                        { value: 'members', label: <>{i18n.t('Members')}{roster && <span className="smp-viewcount">{formatCount(members.length)}</span>}</> },
                        ...(caps.ban ? [{ value: 'banned' as const, label: i18n.t('Banned') }] : []),
                    ]}
                />
                {onOpenModInbox && (
                    <button type="button" className="mk-pill" onClick={onOpenModInbox} title={i18n.t('Join requests are in the Moderation inbox')}>
                        <Hourglass size={13} aria-hidden="true" />{i18n.t('Waiting to join')}{waitingCount ? <span className="smp-pill-count">{waitingCount}</span> : null}
                    </button>
                )}
                <span className="smp-top-spacer" />
                {caps.ban && <ClButton size="sm" variant="ghost" onClick={() => setBanById(true)} tooltip={i18n.t('Ban people by pasting their IDs, even if they never joined')}><IdCard size={13} />{i18n.t('Ban by ID…')}</ClButton>}
            </div>

            {view === 'banned' ? (
                <>
                    <p className="m-0 text-sm text-cl-muted">{i18n.t('Banned members. Unban here, or open the audit log to undo a ban with its history.')}</p>
                    <div className="smp-bans custom-scrollbar">{renderBans()}</div>
                </>
            ) : (
                <>
                    <div className="smp-toolbar">
                        <div className="smp-search">
                            <ClSearch
                                icon={<Search size={15} />}
                                value={filters.query}
                                onChange={e => setFilter('query', e.target.value)}
                                onKeyDown={e => {
                                    if (e.key === 'ArrowDown' && listed.length) { e.preventDefault(); scrollEl?.focus(); if (focusIdx < 0) setFocusId(listedIds[0]); }
                                }}
                                onFocus={() => setSearchFocused(true)}
                                onBlur={() => setSearchFocused(false)}
                                placeholder={i18n.t('Search by name, nickname or user ID')}
                                aria-label={i18n.t('Search members')}
                                data-testid="members-search"
                            />
                            {filters.query && <button type="button" className="smp-search-x" aria-label={i18n.t('Clear search')} onClick={() => setFilter('query', '')}><X size={14} /></button>}
                        </div>
                        <span className="smp-sort" title={i18n.t('Sort')}>
                            <ClFilterMenu label={i18n.t('Sort')} icon={<ArrowUpDown size={13} />} options={sortOptions} value={[sort]} onChange={v => { if (v[0]) setSort(v[0] as MemberSort); }} align="end" searchable={false} />
                        </span>
                    </div>

                    <div className="smp-filters" role="group" aria-label={i18n.t('Filter members')} data-testid="members-filters">
                        <ClFilterMenu label={i18n.t('Role')} icon={<Tags size={13} />} options={roleOptions} value={filters.roleIds} onChange={v => setFilter('roleIds', v)} multi noun="roles" searchPlaceholder="Find a role" emptyText={i18n.t('This server has no roles yet.')} />
                        <ClFilterMenu label={i18n.t('Status')} options={statusOptions} value={filters.statuses} onChange={v => setFilter('statuses', v as StatusFilter[])} multi noun="statuses" searchable={false} />
                        <ClFilterMenu label={i18n.t('Joined')} icon={<Clock size={13} />} options={joinedOptions} value={filters.joined ? [filters.joined] : []} onChange={v => setFilter('joined', (v[0] ?? '') as JoinedWindow)} clearLabel="Any time" searchable={false} />
                        {showTimedOut && (
                            <button type="button" className={`mk-pill${filters.timedOut ? ' is-active' : ''}`} aria-pressed={filters.timedOut} onClick={() => setFilter('timedOut', !filters.timedOut)}>
                                <ShieldAlert size={13} aria-hidden="true" />{i18n.tx('Timed out<span>{timedOut}</span>', { timedOut: counts.timedOut }, { span: (chunks) => <span className="smp-pill-count">{chunks}</span> })}
                            </button>
                        )}
                        {showImported && (
                            <button type="button" className={`mk-pill${filters.imported ? ' is-active' : ''}`} aria-pressed={filters.imported} onClick={() => setFilter('imported', !filters.imported)} title={i18n.t('Members who kept their Discord join date when this server was imported')}>
                                {i18n.tx('From Discord<span>{imported}</span>', { imported: formatCount(counts.imported) }, { span: (chunks) => <span className="smp-pill-count">{chunks}</span> })}
                            </button>
                        )}
                        {showPro && proSet!.size > 0 && (
                            <button type="button" className={`mk-pill${filters.proOnly ? ' is-active' : ''}`} aria-pressed={filters.proOnly} onClick={() => setFilter('proOnly', !filters.proOnly)}>
                                <Sparkles size={12} aria-hidden="true" />Pro<span className="smp-pill-count">{proSet!.size}</span>
                            </button>
                        )}
                        {nFilters > 0 && <button type="button" className="smp-clear" onClick={clearFilters}>{i18n.t('Clear filters')}</button>}
                    </div>

                    {showPro && (
                        <div className="smp-pro" data-pro-filter>
                            <p>{(proSet!.size === 0 ? i18n.t('No members have Pro yet. Transferring to a member on the free plan keeps the storage countdown running.') : i18n.t('Transferring ownership to a member with Pro ends the storage countdown with nothing removed.'))}</p>
                        </div>
                    )}

                    <div className="smp-card" data-testid="members-list">
                        <div className="smp-head" role="presentation">
                            <span className="smp-cell-check">
                                {caps.bulk && <HeaderCheck state={selState} disabled={!listed.length} label={selState === 'all' ? i18n.t('Clear the selection') : i18n.t('Select all {count} listed', { count: formatCount(listed.length) })} onToggle={() => setSelected(s => toggleAllListed(s, listedIds, selectable))} />}
                            </span>
                            <span>{i18n.t('Member')}<span className="smp-head-count">{roster ? (hasAnyFilter(filters) ? i18n.t('{count} of {count2}', { count: formatCount(listed.length), count2: formatCount(members.length) }) : formatCount(members.length)) : ''}</span></span>
                            <span className="smp-cell-roles">{i18n.t('Roles')}</span>
                            <span className="smp-cell-joined">{i18n.t('Joined')}</span>
                            <span />
                        </div>

                        {loading ? (
                            <div className="smp-scroll" aria-busy="true" aria-label={i18n.t('Loading members')}>
                                {Array.from({ length: 7 }, (_, i) => (
                                    <div key={i} className="smp-skel"><i style={{ width: 34, height: 34, borderRadius: 12 }} /><i style={{ width: 120 + (i * 37) % 90, height: 12 }} /><span style={{ flex: 1 }} /><i style={{ width: 70, height: 12 }} /></div>
                                ))}
                            </div>
                        ) : loadError && !roster ? (
                            <div className="smp-state is-error" role="alert">
                                <span className="smp-state-ico"><AlertTriangle size={20} /></span>
                                <p className="smp-state-title">{i18n.t('Couldn’t load the member list')}</p>
                                <p className="smp-state-text">{i18n.t('Check your connection, then try again.')}</p>
                                <ClButton size="sm" variant="ghost" onClick={retry} disabled={retrying}><RefreshCw size={13} className={retrying ? 'animate-spin' : ''} />{i18n.t('Try again')}</ClButton>
                            </div>
                        ) : listed.length === 0 ? (
                            <div className="smp-state" role="status">
                                <span className="smp-state-ico">{isEmptyServer ? <Users size={20} /> : <Search size={20} />}</span>
                                <p className="smp-state-title">{isEmptyServer ? i18n.t('It’s just you so far') : filters.timedOut && nFilters === 1 && !filters.query ? i18n.t('Nobody is timed out right now') : i18n.t('No members match')}</p>
                                <p className="smp-state-text">{(isEmptyServer ? i18n.t('Invite people from the Invites page and they’ll show up here.') : i18n.t('Try a different search, or clear the filters.'))}</p>
                                {!isEmptyServer && hasAnyFilter(filters) && <ClButton size="sm" variant="ghost" onClick={() => { clearFilters(); setFilter('query', ''); }}>{i18n.t('Clear search and filters')}</ClButton>}
                            </div>
                        ) : (
                            <div
                                ref={setScrollEl}
                                className="smp-scroll custom-scrollbar"
                                role="grid"
                                aria-label={i18n.t('Members')}
                                aria-rowcount={listed.length}
                                aria-multiselectable={caps.bulk || undefined}
                                aria-activedescendant={focusIdx >= 0 ? rowDomId(listedIds[focusIdx]) : undefined}
                                tabIndex={0}
                                onKeyDown={onKeyDown}
                                onFocus={e => { if (e.target === e.currentTarget && focusIdx < 0 && listed.length) setFocusId(listedIds[Math.min(win.start + (win.start > 0 ? 6 : 0), listed.length - 1)]); }}
                            >
                                <div style={{ height: win.padTop }} aria-hidden="true" />
                                {listed.slice(win.start, win.end).map(m => {
                                    const pres = presenceOf(m);
                                    return (
                                        <MemberRow
                                            key={m.user_id}
                                            m={m}
                                            serverId={sid}
                                            roles={roles}
                                            token={token}
                                            status={pres.status}
                                            onMobile={pres.onMobile}
                                            now={now}
                                            rowId={rowDomId(m.user_id)}
                                            showCheck={caps.bulk}
                                            selectable={selectable(m.user_id)}
                                            selected={selected.has(m.user_id)}
                                            focused={focusId === m.user_id}
                                            isOwnerRow={m.user_id === ownerId}
                                            isSelf={m.user_id === userId}
                                            isPro={showPro && !!proSet?.has(m.user_id)}
                                            canRoles={canAssignRoles}
                                            menuOpen={menu?.id === m.user_id}
                                            rolesOpen={rolePicker?.openFor?.serverId === sid && rolePicker.openFor.userId === m.user_id}
                                            onRowClick={onRowClick}
                                            onCheck={onCheck}
                                            onMenu={openMenu}
                                            onRoles={openRoles}
                                        />
                                    );
                                })}
                                <div style={{ height: win.padBottom }} aria-hidden="true" />
                            </div>
                        )}

                        {selected.size > 0 && (
                            <div className="smp-bulk" role="toolbar" aria-label={i18n.t('Selected members')} data-testid="members-bulkbar">
                                <span className="smp-bulk-count" aria-live="polite">{i18n.t('{count} selected', { count: formatCount(selected.size) })}</span>
                                {selState !== 'all' && listed.length > 1 && (
                                    <button type="button" className="smp-bulk-all" onClick={() => setSelected(s => selectAllListed(s, listedIds, selectable))}>
                                        {i18n.t('Select all {count}', { count: formatCount(listedIds.filter(selectable).length) })}
                                    </button>
                                )}
                                <span className="smp-bulk-spacer" />
                                {canAssignRoles && assignable.length > 0 && (
                                    <button ref={bulkRolesBtn} type="button" className="smp-bulk-btn" aria-haspopup="menu" aria-expanded={bulkRolesOpen} onClick={() => setBulkRolesOpen(o => !o)}>
                                        <Shield size={13} />{i18n.t('Roles')}</button>
                                )}
                                {caps.warn && <button type="button" className="smp-bulk-btn" onClick={() => startBulk('warn')}><TriangleAlert size={13} />{i18n.t('Warn')}</button>}
                                {caps.timeout && <button type="button" className="smp-bulk-btn" onClick={() => startBulk('timeout')}><Clock size={13} />{i18n.t('Time out')}</button>}
                                {caps.kick && <button type="button" className="smp-bulk-btn is-danger" onClick={() => startBulk('kick')}><UserMinus size={13} />{i18n.t('Kick')}</button>}
                                {caps.ban && <button type="button" className="smp-bulk-btn is-danger" onClick={() => startBulk('ban')}><Gavel size={13} />{i18n.t('Ban')}</button>}
                                <button type="button" className="smp-bulk-x" aria-label={i18n.t('Clear the selection')} title={i18n.t('Clear the selection (Esc)')} onClick={() => setSelected(new Set())}><X size={15} /></button>
                            </div>
                        )}
                    </div>
                </>
            )}

            {/* Bulk roles: add or remove one role for everyone selected. */}
            <ClMenu open={bulkRolesOpen} onClose={() => setBulkRolesOpen(false)} anchorRef={bulkRolesBtn} align="end" label={i18n.t('Roles for the selected members')} contentWidth={240}>
                <div className="smp-rolemode" role="group" aria-label={i18n.t('Add or remove')}>
                    <button type="button" data-mk-item="" className={bulkRoleMode === 'add' ? 'is-on' : ''} aria-pressed={bulkRoleMode === 'add'} onClick={() => setBulkRoleMode('add')}>{i18n.t('Add a role')}</button>
                    <button type="button" data-mk-item="" className={bulkRoleMode === 'remove' ? 'is-on' : ''} aria-pressed={bulkRoleMode === 'remove'} onClick={() => setBulkRoleMode('remove')}>{i18n.t('Remove a role')}</button>
                </div>
                {assignable.map(r => (
                    <ClMenuItem key={r.role_id} icon={<span className="smp-role-dot" style={{ background: roleSwatchBackground(r) ?? 'var(--cl-faint)' }} />}
                        onSelect={() => { setBulkRolesOpen(false); startBulk(bulkRoleMode === 'add' ? 'role_add' : 'role_remove', r.role_id); }}>{r.name}</ClMenuItem>
                ))}
            </ClMenu>

            {/* One member's menu. */}
            <ClMenu open={!!menuMember} onClose={() => setMenu(null)} anchorRef={menuAnchor} align="end" label={menuMember ? i18n.t('Actions for {displayName}', { displayName: displayName(menuMember) }) : i18n.t('Member actions')} contentWidth={230}>
                {menuMember && (() => {
                    const m = menuMember;
                    const self = m.user_id === userId;
                    const act = canActOn(m);
                    const tOut = timedOutUntil(m, now) !== null;
                    const close = () => setMenu(null);
                    const at = () => rowAnchor(m.user_id);
                    return (
                        <>
                            {!botOf(m.user_id) && <ClMenuItem icon={<UserRound size={15} />} onSelect={() => { const a = at(); close(); showProfile(m, a); }}>{i18n.t('View profile')}</ClMenuItem>}
                            {(self || (caps.nickname && act)) && <ClMenuItem icon={<Pencil size={15} />} onSelect={() => { const a = at(); close(); showProfile(m, a, true); }}>{(self ? i18n.t('Change my nickname') : i18n.t('Change nickname'))}</ClMenuItem>}
                            {canAssignRoles && <ClMenuItem icon={<Shield size={15} />} onSelect={() => { const el = menu?.el; close(); if (el) openRoles(m, el); }}>{i18n.t('Roles…')}</ClMenuItem>}
                            <ClMenuItem icon={<Copy size={15} />} onSelect={() => { close(); void writeToClipboard(m.user_id).then(() => toast.push({ kind: 'success', message: i18n.t('User ID copied.') })).catch(() => undefined); }}>{i18n.t('Copy user ID')}</ClMenuItem>
                            {act && (caps.warn || caps.timeout || caps.kick || caps.ban) && <ClMenuSeparator />}
                            {act && caps.warn && <ClMenuItem icon={<TriangleAlert size={15} />} onSelect={() => { close(); setMemberAction({ action: 'warn', member: m }); }}>{i18n.t('Warn…')}</ClMenuItem>}
                            {act && tOut && canEndTimeout(myPermissions, isOwner) && <ClMenuItem icon={<Clock size={15} />} onSelect={() => { close(); setMemberAction({ action: 'timeout', member: m, endTimeout: true }); }}>{i18n.t('End timeout')}</ClMenuItem>}
                            {act && caps.timeout && <ClMenuItem icon={<Clock size={15} />} onSelect={() => { close(); setMemberAction({ action: 'timeout', member: m }); }}>{(tOut ? i18n.t('Change timeout…') : i18n.t('Time out…'))}</ClMenuItem>}
                            {act && caps.kick && <ClMenuItem danger icon={<UserMinus size={15} />} onSelect={() => { close(); setMemberAction({ action: 'kick', member: m }); }}>{i18n.t('Kick…')}</ClMenuItem>}
                            {act && caps.ban && <ClMenuItem danger icon={<BanIcon size={15} />} onSelect={() => { close(); setMemberAction({ action: 'ban', member: m }); }}>{i18n.t('Ban…')}</ClMenuItem>}
                            {!act && !self && m.user_id !== ownerId && (caps.warn || caps.kick || caps.ban) && (
                                <ClMenuItem disabled onSelect={() => undefined} icon={<ShieldAlert size={15} />} description={i18n.t('Their highest role is equal to or above yours')}>{i18n.t('Can’t moderate')}</ClMenuItem>
                            )}
                            {isOwner && !self && <><ClMenuSeparator /><ClMenuItem icon={<Crown size={15} />} onSelect={() => { close(); setTransferTo(m); }}>{i18n.t('Transfer ownership…')}</ClMenuItem></>}
                        </>
                    );
                })()}
            </ClMenu>

            {banById && <BanByIdDialog serverId={sid} serverName={server.name} token={token} onDone={() => { void load(true); }} onClose={() => setBanById(false)} />}

            {memberAction && (
                <ModerateMemberDialog
                    action={memberAction.action}
                    serverId={sid}
                    serverName={server.name}
                    memberId={memberAction.member.user_id}
                    memberName={displayName(memberAction.member)}
                    avatarUrl={memberAction.member.avatar_url ?? null}
                    token={token}
                    myPermissions={myPermissions}
                    isOwner={isOwner}
                    timedOutUntil={memberAction.member.muted_until}
                    endTimeoutFirst={memberAction.endTimeout}
                    onDone={(r) => {
                        if (r.action === 'kick' || r.action === 'ban') setSelected(s => { if (!s.has(memberAction.member.user_id)) return s; const n = new Set(s); n.delete(memberAction.member.user_id); return n; });
                        if (r.action === 'ban') requestMoment('first-ban');
                        void load(true);
                    }}
                    onClose={() => setMemberAction(null)}
                />
            )}

            {bulk && (
                <BulkMembersDialog
                    kind={bulk.kind}
                    serverId={sid}
                    serverName={server.name}
                    token={token}
                    members={bulk.ids.map(id => byId.get(id)).filter((m): m is RosterMember => !!m)}
                    role={bulk.roleId ? ordered.find(r => r.role_id === bulk.roleId) ?? null : null}
                    canActOn={canActOn}
                    onDone={(r) => {
                        if (r.removed.length) setSelected(s => { const n = new Set(s); for (const id of r.removed) n.delete(id); return n; });
                        if (bulk.kind === 'ban' && r.removed.length) requestMoment('first-ban');
                        void load(true);
                    }}
                    onClose={() => setBulk(null)}
                />
            )}

            {/* Transfer Ownership dialog: a sibling of the member dialogs, never nested in one. */}
            <PasswordConfirmDialog
                open={!!transferTo}
                onClose={closeTransfer}
                onSubmit={() => { if (transferTo && !transferring) void doTransfer(transferTo.user_id); }}
                overlayStyle={{ zIndex: 1100 }}
                label={i18n.t('Transfer ownership')}
                tone="warn"
                icon={<Crown size={18} strokeWidth={2.2} />}
                title={<>{i18n.t('Transfer ownership to')}{' '}{transferShown ? displayName(transferShown) : i18n.t('this member')}?</>}
                subtitle={<>{i18n.t('You become a regular member of {serverName}.', { serverName: server.name })}</>}
                password={transferPassword}
                onPasswordChange={(v) => { setTransferPassword(v); setTransferError(null); }}
                error={transferError}
                busy={transferring}
                submitLabel="Transfer ownership"
                busyLabel={i18n.t('Transferring…')}
                submitVariant="primary"
                hint={i18n.t('Only they can transfer it back')}
            >
                <DialogText>
                    {i18n.tx('You are about to transfer ownership of <strong>{serverName}</strong> to', { serverName: server.name }, { strong: (chunks) => <strong>{chunks}</strong> })}{' '}
                    <strong>{transferShown ? displayName(transferShown) : i18n.t('this member')}</strong>{i18n.t('. Only')}{' '}{transferShown ? displayName(transferShown) : 'they'} {' '}{i18n.t('can transfer it back.')}</DialogText>
                <DialogText>{transferStorageNote()}</DialogText>
            </PasswordConfirmDialog>
        </div>
    );
};

const EMPTY_MEMBERS: ReadonlyArray<RosterMember> = [];
const rowDomId = (id: string) => `smp-row-${id}`;
