import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { AlertTriangle, Ban, LogOut, Trash2, Undo2, UserSearch } from 'lucide-react';
import { Permissions, hasPermission } from '@cipherline/shared';
import { ClConfirm } from '../cl';
import { useToast } from '../../contexts/ToastContext';
import { useEscape } from '../../hooks/useEscape';
import { API_BASE } from '../../constants';
import { peekRoster, refreshRoster, subscribeRoster } from '../../utils/serverRosterCache';
import { disconnectConfirmCopy, disconnectErrorToast, hasManageCallMembers, hasModerateCallMedia, requestDisconnect } from '../../utils/callMemberDisconnect';
import { fetchServerVoiceModeration, getServerVoiceModeration, useServerVoiceModerationFeed, useServerVoiceModerationVersion } from '../../utils/serverVoiceModeration';
import { openLiftLockdownDialog, openLockdownDialog } from '../server/lockdown/lockdownBus';
import { useLockdownDetail, useLockdownState } from '../server/lockdown/lockdownModStore';
import { canLockdown as canLockdownBits, canUseInbox, isTypingTarget } from '../modinbox/modInboxModel';
import { useRaidSession } from './useRaidSession';
import {
    channelRates, computeSignals, copyPasteGroups, defaultAlsoBan, filterSelectable, isNewAccount, isSelectable, joinsHistogram, posters as postersOf,
    mergeVoiceSince, raidKeyToAction, rangeSelect, selectWave, similarAccounts, smoothThreat, standoutReasons, suspects, threatLevel, waveCoPosting,
    type CopyPasteGroup, type Poster, type SelectCtx, type Similar, type SmoothState, type WatchedWave,
} from './raidSignals';
import { banMany, deleteRecentMessages, kickMany, RECENT_MESSAGES_SECONDS, spanOf, unbanMany, voiceMute, type Progress } from './raidActions';
import { addWatchedWave, loadWatchedWaves, removeWatchedWave } from './raidWatch';
import { ChannelsPanel, JoinsChart, RecentJoins, ThreatBadge, ThreatPanel, VoicePanel, type PersonActions, type VoiceRoom } from './RaidPanels';
import { RaidBubbles } from './RaidBubbles';
import { RaidFeed } from './RaidFeed';
import { BanByPhrase, CopyPasteGroups, WatchedWaves } from './RaidCleanup';
import { BulkActionDialog, WaveDialog, type BulkMode, type BulkOptions } from './RaidDialogs';
import { RaidUserCard } from './RaidUserCard';
import { plural } from './raidFormat';
import '../../styles/mod-raid.css';
import * as i18n from '../../i18n';

/**
 * Mod mode: the live raid view, now the "Live" tab of the Moderation screen (components/moderation/ModerationScreen, owner's UX round
 * 2026-12-02: "Mod inbox" and "Lockdown mode" became one screen). The screen owns the title, the close button and the lockdown controls
 * (Lock down, or the lockdown bar with Extend / End across both tabs); this owns the live numbers, the panels and the bulk actions. L still
 * locks down / ends the lockdown from here. In-app rather than a separate Electron window on purpose: a second window would need its own
 * session, socket and decryption keys (or the main process ferrying decrypted plaintext between renderers); here the view reads the
 * messages this window already decrypted and they never cross a process boundary.
 *
 * Who sees it: owner, ADMINISTRATOR, or KICK / BAN / MANAGE_MESSAGES (the Mod inbox's bar; the API's roster read and every
 * action route re-check). Privacy: the feed and every text signal are this device's own decrypted messages, held in
 * memory while the view is open and dropped when it closes. The server contributes one read (recent joins with an
 * account-age bucket) and reads no content.
 */
export interface RaidViewProps {
    serverId: string;
    serverName: string;
    token: string | null;
    userId: string | null;
    deviceId: string | null;
    myPermissions: bigint;
    isOwner: boolean;
    channels: ReadonlyArray<{ channel_id: string; name: string; kind?: string; active_call_session_id?: string | null }>;
    voiceParticipants: Readonly<Record<string, string[]>>;
    huddleCalls: Readonly<Record<string, ReadonlyArray<{ call_id: string; name?: string; participants: string[] }>>>;
    onClose: () => void;
    onOpenHistory?: (memberId: string) => void;
    /** The visible tab of the Moderation screen. A hidden tab ignores the keyboard and Escape (the other tab owns them). Default true. */
    active?: boolean;
}

type Dialog =
    | { kind: 'bulk'; mode: BulkMode; ids: string[]; title?: string }
    | { kind: 'wave'; ids: string[]; from: number; to: number; alsoBanDefault: boolean }
    | { kind: 'disconnect'; room: VoiceRoom; uid: string };

type Tab = 'overview' | 'posting' | 'voice' | 'cleanup';
const TABS: Array<{ id: Tab; label: string }> = [
    { id: 'overview', get label() { return i18n.t('Overview'); } }, { id: 'posting', get label() { return i18n.t('Who\'s posting'); } }, { id: 'voice', get label() { return i18n.t('Channels & voice'); } }, { id: 'cleanup', get label() { return i18n.t('Clean-up'); } },
];
/** Container width at which the three columns fit; under it, panels collapse into tabs. */
export const RAID_WIDE_MIN = 1180;
const UNDO_MS = 60_000;

export const RaidView: React.FC<RaidViewProps> = (props) => {
    const { serverId, serverName, token, userId, myPermissions, isOwner, channels, onClose, active = true } = props;
    const toast = useToast();
    const s = useRaidSession(serverId, token);
    const { now, messages, joins, facts, roster } = s;

    // ── permissions (UX only; the API re-checks every call) ──
    const viewer = useMemo(() => ({ perms: myPermissions, isOwner }), [myPermissions, isOwner]);
    const can = (bit: bigint) => isOwner || hasPermission(myPermissions, Permissions.ADMINISTRATOR) || hasPermission(myPermissions, bit);
    const canBan = can(Permissions.BAN_MEMBERS);
    const canKick = can(Permissions.KICK_MEMBERS);
    const canDelete = can(Permissions.MANAGE_MESSAGES);
    const canLock = canLockdownBits(viewer);
    // Lockdown mode (owner 2026-12-01: "combine the raid view into like a lockdown mode"): L here locks down, or ends the lockdown while one
    // is on. The buttons for both are the Moderation screen's (its header's Lock down, the lockdown bar's End), shown on every tab.
    const lockdown = useLockdownState(serverId);
    const lockdownDetail = useLockdownDetail(serverId);
    const canEnd = lockdown.on && (lockdownDetail?.can_lift ?? canLock);
    const canMute = isOwner || hasModerateCallMedia(myPermissions);
    const canDisconnect = isOwner || hasManageCallMembers(myPermissions);
    const allowed = canUseInbox(viewer);

    // ── layout ──
    const rootRef = useRef<HTMLElement>(null);
    const [wide, setWide] = useState(true);
    useEffect(() => {
        const el = rootRef.current;
        if (!el) return;
        const ro = new ResizeObserver(() => setWide(el.clientWidth >= RAID_WIDE_MIN)); // fires once on observe, then on resize
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    const [tab, setTab] = useState<Tab>('overview');

    // ── names ──
    const [, setRosterTick] = useState(0);
    useEffect(() => subscribeRoster(() => setRosterTick(n => n + 1)), []);
    useEffect(() => { if (token && !peekRoster(serverId)) void refreshRoster(serverId, token).catch(() => undefined); }, [serverId, token]);
    const memberRoster = peekRoster(serverId);
    const nameMap = useMemo(() => {
        const m = new Map<string, string>();
        for (const r of memberRoster?.members ?? []) m.set(r.user_id, r.nickname || r.username);
        for (const r of roster?.rows ?? []) m.set(r.user_id, r.nickname || r.username);
        return m;
    }, [memberRoster, roster]);
    const nameOf = useCallback((id: string) => nameMap.get(id) ?? (id === 'system' ? 'System' : `Member ${id.slice(-4)}`), [nameMap]);
    const channelMap = useMemo(() => new Map(channels.map(c => [c.channel_id, c.name])), [channels]);
    const channelName = useCallback((id: string) => channelMap.get(id) ?? 'unknown', [channelMap]);

    // ── selection ──
    const selCtx: SelectCtx = useMemo(() => ({
        selfId: userId, ownerId: roster?.owner_id || (isOwner ? userId : null), moderatorIds: s.moderatorIds, bannedIds: s.bannedIds, facts,
    }), [userId, roster, isOwner, s.moderatorIds, s.bannedIds, facts]);
    const [rawSelected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
    const [selVersion, setSelVersion] = useState(0);
    const anchor = useRef<string | null>(null);
    const setSel = useCallback((next: ReadonlySet<string>) => { setSelected(next); setSelVersion(v => v + 1); }, []);
    // Anyone who stopped being selectable (banned, turned out to be a moderator) drops out of the selection.
    const selected: ReadonlySet<string> = useMemo(() => {
        const keep = filterSelectable(rawSelected, selCtx);
        return keep.length === rawSelected.size ? rawSelected : new Set(keep);
    }, [rawSelected, selCtx]);
    const toggle = useCallback((id: string) => {
        if (!isSelectable(id, selCtx)) return;
        const n = new Set(selected);
        if (n.has(id)) n.delete(id); else n.add(id);
        anchor.current = id;
        setSel(n);
    }, [selected, selCtx, setSel]);
    const addToSelection = useCallback((ids: readonly string[], replace = false) => {
        const ok = filterSelectable(ids, selCtx);
        setSel(new Set(replace ? ok : [...selected, ...ok]));
        return ok.length;
    }, [selected, selCtx, setSel]);

    const [focusUser, setFocusUser] = useState<string | null>(null);
    const [similarFor, setSimilar] = useState<{ userId: string; list: Similar[] } | null>(null);
    const similar = similarFor && similarFor.userId === focusUser ? similarFor.list : null;

    const isModerator = useCallback((id: string) => s.moderatorIds.has(id) || id === selCtx.ownerId, [s.moderatorIds, selCtx.ownerId]);
    const act: PersonActions = useMemo(() => ({
        nameOf,
        isSelected: (id) => selected.has(id),
        isSelectable: (id) => isSelectable(id, selCtx),
        isModerator,
        onToggle: toggle,
        onPersonClick: (id, e, order) => {
            if (e.shiftKey) { addToSelection(rangeSelect(order, anchor.current, id)); anchor.current = id; return; }
            if ((e as React.MouseEvent).ctrlKey || (e as React.MouseEvent).metaKey) { toggle(id); return; }
            anchor.current = id;
            setFocusUser(id);
        },
    }), [nameOf, selected, selCtx, isModerator, toggle, addToSelection]);

    // ── derived signals ──
    const groups = useMemo(() => copyPasteGroups(messages, now, { hidden: s.hiddenGroups }), [messages, now, s.hiddenGroups]);
    const memberCount = roster?.member_count ?? memberRoster?.members.length ?? 0;
    const signals = useMemo(() => computeSignals({ messages, joins, now, ageOf: s.ageOf, memberCount, hiddenGroups: s.hiddenGroups }), [messages, joins, now, s.ageOf, memberCount, s.hiddenGroups]);
    const threat = useMemo(() => threatLevel(signals), [signals]);
    const [smooth, setSmooth] = useState<SmoothState>({ shown: 'CALM', lowerSince: null });
    const nextSmooth = smoothThreat(smooth, threat.level, now);
    if (nextSmooth.shown !== smooth.shown || nextSmooth.lowerSince !== smooth.lowerSince) setSmooth(nextSmooth);
    const shownThreat = useMemo(() => ({ ...threat, level: smooth.shown }), [threat, smooth.shown]);
    const bins = useMemo(() => joinsHistogram(joins, now, s.ageOf), [joins, now, s.ageOf]);
    const rates = useMemo(() => channelRates(messages, now), [messages, now]);

    const [frozen, setFrozen] = useState(false);
    const livePosters = useMemo(() => postersOf(messages, now), [messages, now]);
    const [frozenPosters, setFrozenPosters] = useState<readonly Poster[] | null>(null);
    const toggleFreeze = useCallback(() => {
        if (frozen) { setFrozen(false); setFrozenPosters(null); }
        else { setFrozenPosters(livePosters); setFrozen(true); }
    }, [frozen, livePosters]);
    const posterList = frozen && frozenPosters ? frozenPosters : livePosters;
    const spamIds = useMemo(() => {
        const set = new Set<string>();
        for (const g of groups) g.userIds.forEach(u => set.add(u));
        for (const m of messages) if (m.ghostPing) set.add(m.userId);
        return set;
    }, [groups, messages]);
    const isRed = useCallback((id: string) => { const f = facts.get(id); return isNewAccount(f?.age) || (f?.joinedAt != null && now - f.joinedAt <= 10 * 60_000); }, [facts, now]);

    // ── watched waves ──
    const [waves, setWaves] = useState<WatchedWave[]>(() => loadWatchedWaves(userId, serverId));
    const coPosting = useMemo(() => waveCoPosting(waves, messages, now), [waves, messages, now]);
    const coPostingIds = useMemo(() => new Set(coPosting.flatMap(c => c.posting)), [coPosting]);
    const coPostingMap = useMemo(() => new Map(coPosting.map(c => [c.wave.id, c.posting])), [coPosting]);
    const waveIds = useMemo(() => new Set(waves.flatMap(w => w.userIds)), [waves]);

    const standoutCtx = useMemo(() => ({ now, messages, joins, facts, groups, watchedCoPosting: coPostingIds }), [now, messages, joins, facts, groups, coPostingIds]);

    // ── voice ──
    useServerVoiceModerationVersion(canMute ? serverId : null);
    useServerVoiceModerationFeed({ serverId, enabled: canMute && !!token, load: () => fetchServerVoiceModeration(axios, API_BASE, token!, serverId) });
    const rooms: VoiceRoom[] = useMemo(() => {
        const out: VoiceRoom[] = [];
        for (const c of channels) {
            if (c.kind === 'voice') {
                out.push({ key: `v:${c.channel_id}`, label: c.name, roomName: c.active_call_session_id ?? null, target: { kind: 'voice', channelId: c.channel_id }, participants: props.voiceParticipants[c.channel_id] ?? [] });
            } else if (c.kind === 'huddle') {
                for (const call of props.huddleCalls[c.channel_id] ?? []) {
                    out.push({ key: `h:${call.call_id}`, label: `${c.name}${call.name ? ` · ${call.name}` : ''}`, roomName: call.call_id, target: { kind: 'huddle', callId: call.call_id }, participants: call.participants });
                }
            }
        }
        return out;
    }, [channels, props.voiceParticipants, props.huddleCalls]);
    const [openedAt] = useState(() => Date.now());
    const [voiceSince, setVoiceSince] = useState<ReadonlyMap<string, { ts: number; atOpen: boolean }>>(() => new Map());
    const nextSince = mergeVoiceSince(voiceSince, rooms.map(r => ({ key: r.key, participants: r.participants })), now, openedAt);
    if (nextSince !== voiceSince) setVoiceSince(nextSince);

    // ── actions ──
    const [dialog, setDialog] = useState<Dialog | null>(null);
    const [busy, setBusy] = useState(false);
    const [progress, setProgress] = useState<Progress | null>(null);
    const [undo, setUndo] = useState<{ ids: string[]; at: number } | null>(null);
    useEffect(() => {
        if (!undo) return;
        const t = setTimeout(() => setUndo(null), Math.max(0, undo.at + UNDO_MS - Date.now()));
        return () => clearTimeout(t);
    }, [undo]);

    const selectedList = useMemo(() => filterSelectable(selected, selCtx), [selected, selCtx]);
    const finish = useCallback(() => { setBusy(false); setProgress(null); setDialog(null); }, []);
    const fail = useCallback((e: unknown, msg: string) => {
        const st = (e as { response?: { status?: number } })?.response?.status;
        toast.push({ kind: 'error', message: st === 429 ? i18n.t('Slow down: the server is rate limiting moderation actions. Try again in a minute.') : msg });
    }, [toast]);

    const doBan = useCallback(async (ids: string[], o: { durationSeconds?: number; reason: string; deleteSeconds?: number }) => {
        if (!token || ids.length === 0) return;
        setBusy(true);
        try {
            const r = await banMany(serverId, token, ids, { reason: o.reason, durationSeconds: o.durationSeconds, deleteMessageSeconds: o.deleteSeconds }, setProgress);
            s.markBanned(r.banned);
            if (r.banned.length) setUndo({ ids: r.banned, at: Date.now() });
            setSel(new Set([...selected].filter(id => !r.banned.includes(id))));
            const extra = [r.refused.length ? `${r.refused.length} skipped (moderator or higher role)` : '', r.failed.length ? `${r.failed.length} failed` : ''].filter(Boolean).join(' · ');
            toast.push({ kind: r.banned.length ? 'success' : 'error', message: (extra ? i18n.t('{count} banned · {extra}', { count: plural(r.banned.length, 'account'), extra }) : i18n.t('{count} banned', { count: plural(r.banned.length, 'account') })) });
        } catch (e) { fail(e, 'The ban did not go through.'); }
        finish();
    }, [token, serverId, s, selected, setSel, toast, fail, finish]);

    const doKick = useCallback(async (ids: string[], reason: string) => {
        if (!token || ids.length === 0) return;
        setBusy(true);
        try {
            const r = await kickMany(serverId, token, ids, reason, setProgress);
            setSel(new Set([...selected].filter(id => !r.ok.includes(id))));
            toast.push({ kind: r.ok.length ? 'success' : 'error', message: (r.failed.length ? i18n.t('{count} kicked · {count2} not kicked', { count: plural(r.ok.length, 'account'), count2: r.failed.length }) : i18n.t('{count} kicked', { count: plural(r.ok.length, 'account') })) });
        } catch (e) { fail(e, 'The kick did not go through.'); }
        finish();
    }, [token, serverId, selected, setSel, toast, fail, finish]);

    // Server-side, by sender and time, in every channel this moderator may manage: NOT just what this device saw while the view
    // was open (that version told the owner "0 messages" for a member who had plainly posted before he opened it).
    const doDelete = useCallback(async (ids: string[], windowSeconds: number = RECENT_MESSAGES_SECONDS) => {
        if (!token || ids.length === 0) { finish(); return; }
        setBusy(true);
        try {
            const r = await deleteRecentMessages(serverId, token, ids, windowSeconds, setProgress);
            const span = spanOf(windowSeconds);
            const who = ids.length === 1 ? nameOf(ids[0]) : `These ${plural(ids.length, 'account')}`;
            if (r.failedMembers === ids.length) toast.push({ kind: 'error', message: i18n.t('Their messages were not deleted. Check your connection and try again in a minute.') });
            else if (r.deleted === 0) toast.push({ kind: 'info', message: i18n.t('{who} had no messages in {span} in channels you can manage.', { who, span }) });
            else toast.push({ kind: 'success', message: (r.failedMembers ? i18n.t('{deleted} from {span} deleted · {failedMembers} not done, try them again', { deleted: plural(r.deleted, 'message'), span, failedMembers: r.failedMembers }) : i18n.t('{deleted} from {span} deleted', { deleted: plural(r.deleted, 'message'), span })) });
        } catch (e) { fail(e, 'Could not delete those messages.'); }
        finish();
    }, [serverId, token, nameOf, toast, fail, finish]);

    const doUndo = useCallback(async () => {
        if (!token || !undo) return;
        const ids = undo.ids;
        setUndo(null);
        const r = await unbanMany(serverId, token, ids);
        s.unmarkBanned(r.ok);
        toast.push({ kind: r.failed.length ? 'error' : 'success', message: (r.failed.length ? i18n.t('{count} undone · {count2} could not be undone (see the mod log)', { count: plural(r.ok.length, 'ban'), count2: r.failed.length }) : i18n.t('{count} undone', { count: plural(r.ok.length, 'ban') })) });
    }, [token, undo, serverId, s, toast]);

    const openBulk = useCallback((mode: BulkMode, ids: readonly string[] = selectedList, title?: string) => {
        const allowedMode = mode === 'ban' ? canBan : mode === 'kick' ? canKick : canDelete;
        if (!allowedMode) { toast.push({ kind: 'error', message: i18n.t('You do not have permission to {mode} here.', { mode }) }); return; }
        const list = filterSelectable(ids, selCtx);
        if (list.length === 0) { toast.push({ kind: 'info', message: i18n.t('Select accounts first (S selects suspects).') }); return; }
        setDialog({ kind: 'bulk', mode, ids: list, title });
    }, [canBan, canKick, canDelete, selectedList, selCtx, toast]);

    const onBulkConfirm = useCallback((d: Extract<Dialog, { kind: 'bulk' }>, o: BulkOptions) => {
        if (d.mode === 'ban') void doBan(d.ids, { reason: o.reason, durationSeconds: o.durationSeconds, deleteSeconds: o.deleteRecent ? RECENT_MESSAGES_SECONDS : undefined });
        else if (d.mode === 'kick') void doKick(d.ids, o.reason);
        else void doDelete(d.ids, o.windowSeconds);
    }, [doBan, doKick, doDelete]);

    const onWave = useCallback((t0: number, t1: number) => {
        const ids = selectWave(joins, t0, t1);
        if (ids.length === 0) { toast.push({ kind: 'info', message: i18n.t('Nobody joined in that stretch.') }); return; }
        setDialog({ kind: 'wave', ids, from: Math.min(t0, t1), to: Math.max(t0, t1), alsoBanDefault: defaultAlsoBan(ids, s.ageOf) });
    }, [joins, s.ageOf, toast]);

    const onWaveConfirm = useCallback((d: Extract<Dialog, { kind: 'wave' }>, alsoBan: boolean) => {
        const ids = filterSelectable(d.ids, selCtx);
        if (ids.length === 0) { toast.push({ kind: 'info', message: i18n.t('Everyone in that wave is a moderator or already banned.') }); setDialog(null); return; }
        if (alsoBan) {
            if (!canBan) { toast.push({ kind: 'error', message: i18n.t('You do not have permission to ban here.') }); return; }
            void doBan(ids, { reason: i18n.t('Raid clean-up (join wave)'), deleteSeconds: 3600 });
        } else {
            if (!canDelete) { toast.push({ kind: 'error', message: i18n.t('You do not have permission to delete messages here.') }); return; }
            void doDelete(ids, 3600); // a join wave is minutes old: the last hour covers it (same window as "Also ban")
        }
    }, [selCtx, canBan, canDelete, doBan, doDelete, toast]);

    const watchWave = useCallback((ids: readonly string[], label: string) => {
        const next = addWatchedWave(userId, serverId, ids, label);
        setWaves(next);
        toast.push({ kind: 'success', message: i18n.t('Watching {count} for 30 days on this device.', { count: plural(ids.length, 'account') }) });
    }, [userId, serverId, toast]);

    const selectSuspects = useCallback(() => {
        const ids = suspects({ ...standoutCtx, ...selCtx });
        const n = addToSelection(ids);
        toast.push({ kind: 'info', message: n ? i18n.t('{n} selected', { n: plural(n, 'suspect') }) : i18n.t('No suspects right now.') });
    }, [standoutCtx, selCtx, addToSelection, toast]);

    // ── keyboard ──
    const searchRef = useRef<HTMLInputElement>(null);
    const dialogOpen = dialog !== null;
    useEscape((e) => {
        const t = e.target as HTMLElement | null;
        if (t && isTypingTarget(t) && rootRef.current?.contains(t)) { t.blur(); return; }
        if (selected.size) { setSel(new Set()); return; }
        if (focusUser) { setFocusUser(null); return; }
        onClose();
    }, active && !dialogOpen);
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (!active || dialogOpen || e.defaultPrevented || e.repeat) return;
            const t = e.target as HTMLElement | null;
            if (isTypingTarget(t)) return;
            if (t?.closest?.('[role="menu"],[role="dialog"],[role="listbox"]')) return;
            const a = raidKeyToAction(e);
            if (!a) return;
            e.preventDefault();
            if (a === 'ban') openBulk('ban');
            else if (a === 'kick') openBulk('kick');
            else if (a === 'delete') openBulk('delete');
            else if (a === 'suspects') selectSuspects();
            // The upgraded lockdown sheet (preview, staff-only) is hosted once by LockdownDialogHost; ask it through the bus.
            else if (a === 'lockdown') { if (lockdown.on) { if (canEnd) openLiftLockdownDialog(serverId); } else if (canLock) openLockdownDialog(serverId); }
            else if (a === 'freeze') { toggleFreeze(); if (!wide) setTab('posting'); }
            else if (a === 'search') { if (!wide) setTab('posting'); setTimeout(() => searchRef.current?.focus(), 0); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [active, dialogOpen, openBulk, selectSuspects, canLock, canEnd, lockdown.on, toggleFreeze, wide, serverId]);

    // ── voice actions ──
    const onMute = useCallback((room: VoiceRoom, uid: string, on: boolean, track: 'audio' | 'deafen') => {
        if (!token || !room.roomName) return;
        voiceMute(serverId, token, uid, room.roomName, track, on)
            .then(() => fetchServerVoiceModeration(axios, API_BASE, token, serverId).catch(() => undefined))
            .catch(e => fail(e, track === 'audio' ? 'Could not change the server mute.' : 'Could not change the server deafen.'));
    }, [token, serverId, fail]);

    // ── panels ──
    const focus = focusUser;
    const card = focus ? (
        <RaidUserCard
            serverId={serverId} token={token} userId={focus} name={nameOf(focus)} facts={facts.get(focus)} now={now}
            reasons={standoutReasons(focus, standoutCtx)} messages={s.store.messagesBy(focus)} similar={similar}
            selectable={isSelectable(focus, selCtx)} selected={selected.has(focus)} isModerator={isModerator(focus)} channelName={channelName}
            onBack={() => setFocusUser(null)} onToggle={() => toggle(focus)}
            onBan={() => openBulk('ban', [focus])} onKick={() => openBulk('kick', [focus])} onDelete={() => openBulk('delete', [focus])}
            onFindSimilar={() => { const sim = similarAccounts(focus, { ...standoutCtx, ...selCtx }); setSimilar({ userId: focus, list: sim }); addToSelection([focus, ...sim.map(x => x.userId)]); }}
            onOpenHistory={props.onOpenHistory ? () => props.onOpenHistory!(focus) : undefined}
        />
    ) : null;

    const overview = (
        <>
            <ThreatPanel threat={shownThreat} signals={signals} ageCounts={roster?.age_counts ?? null} />
            <section className="rv-panel" aria-labelledby="rv-chart-h">
                <div className="rv-ph"><h3 id="rv-chart-h">{i18n.t('Joins · last 10 minutes')}</h3><span className="rv-n">{bins.reduce((a, b) => a + b.total, 0)}</span></div>
                <p className="rv-help">{i18n.t('Drag across the chart to pick a join wave and clean it up.')}</p>
                <JoinsChart bins={bins} now={now} onWave={onWave} />
            </section>
            <RecentJoins joins={joins} facts={facts} now={now} act={act} waveIds={waveIds} />
        </>
    );
    const posting = (
        <div className="rv-center">
            <RaidBubbles
                posters={posterList} frozen={frozen} onToggleFreeze={toggleFreeze} nameOf={nameOf} channelName={channelName}
                isSelected={(id) => selected.has(id)} isSelectable={(id) => isSelectable(id, selCtx)} red={isRed} amber={(id) => spamIds.has(id)}
                onOpen={(id) => { anchor.current = id; setFocusUser(id); }} onToggle={toggle}
                onBoxSelect={(ids, additive) => addToSelection(ids, !additive)} selectionVersion={selVersion}
            />
            <RaidFeed ref={searchRef} messages={messages} now={now} facts={facts} nameOf={nameOf} channelName={channelName}
                isSelected={(id) => selected.has(id)}
                onPerson={(id, e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) toggle(id); else { anchor.current = id; setFocusUser(id); } }} />
        </div>
    );
    const voice = (
        <>
            <ChannelsPanel channels={channels} rates={rates} />
            <VoicePanel rooms={rooms} since={voiceSince} now={now} act={act} canMute={canMute} canDisconnect={canDisconnect}
                muteState={(uid) => { const t = getServerVoiceModeration(serverId, uid); return { muted: t.mutedUntil > 0, deafened: t.deafenedUntil > 0 }; }}
                onMute={(r, u, on) => onMute(r, u, on, 'audio')} onDeafen={(r, u, on) => onMute(r, u, on, 'deafen')}
                onDisconnect={(room, uid) => setDialog({ kind: 'disconnect', room, uid })} />
        </>
    );
    const cleanup = (
        <>
            <CopyPasteGroups groups={groups} now={now} act={act} selCtx={selCtx}
                onSelect={(ids) => { const n = addToSelection(ids); toast.push({ kind: 'info', message: i18n.t('{n} selected', { n: plural(n, 'account') }) }); }}
                onRemoveAndBan={(_g: CopyPasteGroup, ids) => openBulk('ban', ids, i18n.t('Remove all and ban {count}?', { count: plural(ids.length, 'account') }))}
                onHide={s.hideGroup} />
            <BanByPhrase messages={messages} now={now} facts={facts} act={act} selCtx={selCtx} onBan={(ids) => openBulk('ban', ids)} />
            <WatchedWaves waves={waves} now={now} posting={coPostingMap} onSelect={(ids) => addToSelection(ids)} onForget={(id) => setWaves(removeWatchedWave(userId, serverId, id))} />
        </>
    );

    if (!allowed || s.phase === 'forbidden') {
        return (
            <section className="rv" ref={rootRef} aria-label={i18n.t('Live')} data-testid="raid-view">
                <div className="rv-state" role="alert"><AlertTriangle size={22} /><h3>{i18n.t('Not available')}</h3><p>{i18n.t('You need permission to kick, ban or manage messages to use the live view.')}</p></div>
            </section>
        );
    }

    return (
        <section className="rv" ref={rootRef} aria-label={i18n.t('Live, {serverName}', { serverName })} data-testid="raid-view" data-layout={wide ? 'wide' : 'tabs'} data-lockdown={lockdown.on ? 'on' : undefined}>
            <div className="rv-head" role="group" aria-label={i18n.t('Right now')}>
                <ThreatBadge level={shownThreat.level} />
                <div className="rv-nums" aria-label={i18n.t('Live numbers')}>
                    <span>{i18n.tx('<b>{msgsPerSec}</b> msg/s', { msgsPerSec: signals.msgsPerSec.toFixed(1) }, { b: (chunks) => <b>{chunks}</b> })}</span>
                    <span>{i18n.tx('<b>{joinsPerMin}</b> joins/min', { joinsPerMin: signals.joinsPerMin }, { b: (chunks) => <b>{chunks}</b> })}</span>
                    <span>{(signals.joins10m ? i18n.tx('<b>{round}%</b> new', { round: Math.round(signals.newShare * 100) }, { b: (chunks) => <b>{chunks}</b> }) : i18n.tx('<b>–</b> new', undefined, { b: (chunks) => <b>{chunks}</b> }))}</span>
                </div>
                <div className="rv-head-actions">
                    <button type="button" className="rv-btn" onClick={selectSuspects} title={i18n.t('Select suspects (S)')} data-testid="rv-suspects"><UserSearch size={14} /> {' '}{i18n.tx('Suspects <kbd>S</kbd>', undefined, { kbd: (chunks) => <kbd>{chunks}</kbd> })}</button>
                </div>
            </div>

            {coPosting.length > 0 && (
                <div className="rv-bar is-warn" role="alert" data-testid="rv-wave-warning">
                    <AlertTriangle size={14} aria-hidden="true" />
                    <span className="rv-grow">{i18n.t('A wave you are watching is posting together: {map}.', { map: coPosting.map(c => `${plural(c.posting.length, 'account')} from “${c.wave.label || 'join wave'}”`).join(', ') })}</span>
                    <button type="button" className="rv-btn is-sm" onClick={() => addToSelection([...coPostingIds])}>{i18n.t('Select them')}</button>
                </div>
            )}
            {s.phase === 'unsupported' && <div className="rv-bar is-info">{i18n.t('This server\'s API is older: account ages and join history are unavailable. Live messages still work.')}</div>}
            {s.phase === 'error' && <div className="rv-bar is-info"><span className="rv-grow">{i18n.t('Could not load recent joins.')}</span><button type="button" className="rv-btn is-sm" onClick={() => void s.refreshRoster()}>{i18n.t('Try again')}</button></div>}

            {selected.size > 0 && (
                <div className="rv-bar is-sel" data-testid="rv-selection-bar">
                    <span className="rv-grow" aria-live="polite">{i18n.t('{count} selected', { count: plural(selected.size, 'account') })}</span>
                    {canBan && <button type="button" className="rv-btn is-sm is-solid-danger" onClick={() => openBulk('ban')}><Ban size={12} /> {' '}{i18n.tx('Ban <kbd>B</kbd>', undefined, { kbd: (chunks) => <kbd>{chunks}</kbd> })}</button>}
                    {canKick && <button type="button" className="rv-btn is-sm" onClick={() => openBulk('kick')}><LogOut size={12} /> {' '}{i18n.tx('Kick <kbd>K</kbd>', undefined, { kbd: (chunks) => <kbd>{chunks}</kbd> })}</button>}
                    {canDelete && <button type="button" className="rv-btn is-sm" onClick={() => openBulk('delete')}><Trash2 size={12} /> {' '}{i18n.tx('Delete <kbd>Del</kbd>', undefined, { kbd: (chunks) => <kbd>{chunks}</kbd> })}</button>}
                    <button type="button" className="rv-btn is-sm" onClick={() => setSel(new Set())}>{i18n.tx('Clear <kbd>Esc</kbd>', undefined, { kbd: (chunks) => <kbd>{chunks}</kbd> })}</button>
                </div>
            )}
            {undo && (
                <div className="rv-bar is-undo" data-testid="rv-undo-bar">
                    <span className="rv-grow">{i18n.t('{count} banned. Every ban is also in the mod log, with its own undo.', { count: plural(undo.ids.length, 'account') })}</span>
                    <button type="button" className="rv-btn is-sm" onClick={() => void doUndo()}><Undo2 size={12} /> {' '}{i18n.t('Undo')}</button>
                </div>
            )}

            {!wide && (
                <div className="rv-tabs" role="tablist" aria-label={i18n.t('Panels')}>
                    {TABS.map(t => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`rv-tab${tab === t.id ? ' is-on' : ''}`} onClick={() => { setTab(t.id); setFocusUser(null); }}>{t.label}</button>)}
                </div>
            )}

            {wide ? (
                <div className="rv-body is-wide">
                    <div className="rv-col">{overview}</div>
                    {posting}
                    <div className="rv-col">{card ?? <>{voice}{cleanup}</>}</div>
                </div>
            ) : (
                <div className="rv-body is-tabs">
                    {card ? <div className="rv-col">{card}</div>
                        : tab === 'posting' ? posting
                            : <div className="rv-col"><div className="rv-flow">{tab === 'overview' ? overview : tab === 'voice' ? voice : cleanup}</div></div>}
                </div>
            )}

            {dialog?.kind === 'bulk' && (
                <BulkActionDialog mode={dialog.mode} ids={dialog.ids} title={dialog.title} nameOf={nameOf} busy={busy} progress={progress}
                    onConfirm={(o) => onBulkConfirm(dialog, o)} onClose={() => setDialog(null)} />
            )}
            {dialog?.kind === 'wave' && (
                <WaveDialog ids={dialog.ids} from={dialog.from} to={dialog.to} now={now} ageOf={s.ageOf} nameOf={nameOf} alsoBanDefault={dialog.alsoBanDefault} busy={busy} progress={progress}
                    onConfirm={(alsoBan) => onWaveConfirm(dialog, alsoBan)} onWatch={() => watchWave(dialog.ids, i18n.t('Wave of {count}', { count: dialog.ids.length }))} onClose={() => setDialog(null)} />
            )}
            {dialog?.kind === 'disconnect' && (() => {
                const copy = disconnectConfirmCopy(nameOf(dialog.uid));
                return (
                    <ClConfirm open danger title={copy.title} message={copy.message} confirmLabel={copy.confirmLabel} onClose={() => setDialog(null)}
                        onConfirm={() => {
                            const d = dialog;
                            setDialog(null);
                            if (!token) return;
                            requestDisconnect((u, b, c) => axios.post(u, b, c), API_BASE, token, d.room.target, d.uid).catch(err => toast.push(disconnectErrorToast(err)));
                        }} />
                );
            })()}
        </section>
    );
};
