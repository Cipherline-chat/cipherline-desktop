/**
 * The always-mounted listener for the member experience, rendered once by Dashboard (SPEC section 9). It keeps the member-state store
 * (utils/modState/memberStateStore.ts) in step with the server and speaks the milestones to a screen reader:
 *
 *   - `member:actioned` / `member:warned` (window events published by useRealtime): start or end a pause, show the private notice,
 *     record a removal, raise an OS notification when the window is not in front;
 *   - `GET servers/:id/me` for the server on screen (the server's own answer wins over any event), and each server's `restriction`
 *     from `GET servers`;
 *   - at the end of a timeout, the pause resolves ITSELF locally, then the server is asked once to confirm;
 *   - `GET /v1/me/mod-notices` at start and after every event (the durable "From your servers" list).
 *
 * UX only: nothing here grants or refuses anything. The only visible output is one polite live region (the milestone sentences).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { MEMBER_ACTIONED_EVENT, MEMBER_WARNED_EVENT, parseRestriction, removesMe, restrictionActive, type MemberActioned, type MemberWarned } from '../../utils/modState/memberState';
import {
    memberStateStore, reduceActioned, reduceExpired, reduceWarned, setNotices, setRestriction, setRestrictions, clearRemoved,
} from '../../utils/modState/memberStateStore';
import { fetchModNotices, fetchMyRestriction } from '../../utils/modState/api';
import * as copy from '../../utils/modState/copy';
import { useMemberState } from '../../hooks/useMemberState';
import { osNoticeText } from '../../utils/modState/osNotice';
import { waitingStore } from '../../utils/modState/waitingStore';

export interface HostServer { server_id: string; name: string; restriction?: unknown }

export function MemberStateHost({ token, userId, servers, activeServerId, serverRemovedEvent, onOsNotice }: {
    token: string | null;
    userId: string | null;
    servers: readonly HostServer[];
    activeServerId: string | null;
    /** The realtime event object itself (stable until the next one): a copy made per render would re-record a removal the member just left. */
    serverRemovedEvent: { server_id: string; reason: 'kick' | 'ban' | 'deleted' } | null;
    /** Raise an OS notification (obeys the user's notification settings). Optional: tests and the harness omit it. */
    onOsNotice?: (title: string, text: string, serverId: string) => void;
}) {
    const state = useMemberState();
    const [announce, setAnnounce] = useState('');
    const serversRef = useRef(servers);
    useEffect(() => { serversRef.current = servers; });
    const nameOf = useCallback((id: string) => serversRef.current.find(s => s.server_id === id)?.name ?? 'this server', []);
    const tokenRef = useRef(token);
    useEffect(() => { tokenRef.current = token; });

    // Sign-out / account switch: nothing of the previous account may linger.
    useEffect(() => { if (!token || !userId) { memberStateStore.reset(); waitingStore.reset(); } return () => { /* keep: the next account resets above */ }; }, [token, userId]);

    const loadNotices = useCallback(async () => {
        const t = tokenRef.current;
        if (!t) return;
        const r = await fetchModNotices(t);
        if (r) memberStateStore.update(s => setNotices(s, r.notices));
    }, []);
    useEffect(() => { if (token) void loadNotices(); }, [token, loadNotices]);

    // Each server's `restriction` from GET servers (a cheap seed; the open server is confirmed below).
    useEffect(() => {
        memberStateStore.update(s => setRestrictions(s, servers.map(sv => ({ serverId: sv.server_id, restriction: parseRestriction(sv.restriction) }))));
    }, [servers]);

    const confirm = useCallback(async (serverId: string) => {
        const t = tokenRef.current;
        if (!t) return;
        const r = await fetchMyRestriction(t, serverId);
        if (r !== undefined) memberStateStore.update(s => setRestriction(s, serverId, r));
    }, []);
    useEffect(() => { if (activeServerId && token) void confirm(activeServerId); }, [activeServerId, token, confirm]);

    const activeServerIdRef = useRef(activeServerId);
    useEffect(() => { activeServerIdRef.current = activeServerId; });

    // Live events.
    useEffect(() => {
        const onActioned = (ev: Event) => {
            const e = (ev as CustomEvent<MemberActioned | undefined>).detail;
            if (!e) return;
            const now = Date.now();
            const name = nameOf(e.serverId);
            memberStateStore.update(s => reduceActioned(s, e, { serverName: name, now, wasOpen: e.serverId === activeServerIdRef.current }));
            // The server's own answer wins: confirm what a start / end event just said, and pick up the stored notice.
            if (!removesMe(e)) void confirm(e.serverId);
            setTimeout(() => { void loadNotices(); }, 1200);
            const text = osNoticeText(e, name);
            if (text && (document.visibilityState === 'hidden' || !document.hasFocus() || e.serverId !== activeServerIdRef.current)) onOsNotice?.(name, text, e.serverId);
            if (e.action === 'timeout' && e.expiresAt !== null) setAnnounce(copy.announceStart(name, e.expiresAt, now));
            else if (e.action === 'untimeout' || e.action === 'release') setAnnounce(copy.announceEnd(null));
            else if (e.action === 'hold') setAnnounce(copy.HOLD_TITLE);
            else if (e.action === 'appeal_accepted') setAnnounce(copy.APPEAL_ACCEPTED_TITLE);
            else if (e.action === 'appeal_rejected') setAnnounce(copy.APPEAL_REJECTED_TITLE);
        };
        const onWarned = (ev: Event) => {
            const w = (ev as CustomEvent<MemberWarned | undefined>).detail;
            if (!w) return;
            const now = Date.now();
            const name = nameOf(w.serverId);
            memberStateStore.update(s => reduceWarned(s, w, { serverName: name, now }));
            setTimeout(() => { void loadNotices(); }, 1200);
            if (document.visibilityState === 'hidden' || !document.hasFocus() || w.serverId !== activeServerIdRef.current) {
                onOsNotice?.(name, `${name}: a warning from the moderators`, w.serverId);
            }
            setAnnounce(copy.warnTitle(name));
        };
        window.addEventListener(MEMBER_ACTIONED_EVENT, onActioned);
        window.addEventListener(MEMBER_WARNED_EVENT, onWarned);
        return () => {
            window.removeEventListener(MEMBER_ACTIONED_EVENT, onActioned);
            window.removeEventListener(MEMBER_WARNED_EVENT, onWarned);
        };
    }, [confirm, loadNotices, nameOf, onOsNotice]);
    // `server:removed` carries the reason even if `member:actioned` is late or missed: the page can still draw.
    useEffect(() => {
        if (!serverRemovedEvent || serverRemovedEvent.reason === 'deleted') return;
        const { server_id, reason } = serverRemovedEvent;
        const now = Date.now();
        memberStateStore.update(s => {
            if (s.removed[server_id]) return s;
            return reduceActioned(s, {
                serverId: server_id, action: reason, reasonPublic: null, expiresAt: null, caseNumber: null, automatic: false, appealable: false,
            }, { serverName: nameOf(server_id), now, wasOpen: server_id === activeServerIdRef.current });
        });
        setTimeout(() => { void loadNotices(); }, 1200);
    }, [serverRemovedEvent, nameOf, loadNotices]);

    // Rejoined (an invite, or an accepted appeal): a server that left the list and is back is not "removed" any more. It has to
    // leave first, because the list still holds it for a moment after the removal arrives.
    const leftList = useRef(new Set<string>());
    useEffect(() => {
        for (const id of Object.keys(state.removed)) {
            if (!servers.some(s => s.server_id === id)) leftList.current.add(id);
            else if (leftList.current.delete(id)) memberStateStore.update(s => clearRemoved(s, id));
        }
        for (const id of leftList.current) if (!state.removed[id]) leftList.current.delete(id);
    }, [servers, state.removed]);

    // The earliest pause that ends by the clock: resolve it locally, then confirm once. One minute before, tell a typist (SR only).
    useEffect(() => {
        const now = Date.now();
        const ends = Object.entries(state.restrictions)
            .filter(([, r]) => r && r.until !== null && restrictionActive(r, now))
            .map(([id, r]) => [id, r!.until as number] as const)
            .sort((a, b) => a[1] - b[1]);
        if (!ends.length) return undefined;
        const [sid, at] = ends[0];
        const timers: ReturnType<typeof setTimeout>[] = [];
        timers.push(setTimeout(() => {
            memberStateStore.update(s => reduceExpired(s, sid, { serverName: nameOf(sid), now: Date.now() }));
            setAnnounce(copy.announceEnd(null));
            void confirm(sid);
        }, Math.max(0, at - now) + 50));
        const minuteBefore = at - 60_000 - now;
        if (minuteBefore > 0) {
            timers.push(setTimeout(() => {
                // Only if the composer has focus: a person who is not typing is not interrupted.
                if (document.activeElement?.closest?.('.cl-composer')) setAnnounce(copy.announceOneMinute);
            }, minuteBefore));
        }
        return () => timers.forEach(clearTimeout);
    }, [state.restrictions, confirm, nameOf]);

    // Open Home's card = "seen" is handled by the card itself; leaving the removed page is `clearRemoved` (Dashboard).
    return (
        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="mod-announce" style={SR_ONLY}>{announce}</div>
    );
}

const SR_ONLY: React.CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };
