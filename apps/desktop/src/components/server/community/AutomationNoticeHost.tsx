import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { X } from 'lucide-react';
import { apiUrl } from '../../../utils/apiPath';
import { AUTOMATION_NOTICE_EVENT, type AutomationNoticeDetail } from '../../../utils/modEvents';
import { NoticeDeduper, actorIsOther, buildNoticeVars, resolveNotice, serverCardGate, type ResolvedNotice } from '../../../utils/automationNotices';
import { loadServerTemplate } from '../../../utils/serverTemplatesIo';
import '../../../styles/mod-build3b.css';
import * as i18n from '../../../i18n';

interface Shown extends ResolvedNotice { key: number; serverId: string }

const AUTO_CLOSE_MS = 30_000;
const MAX_SHOWN = 3;
/** The app's own level-up celebration is full screen; a server card that is ready while it is up waits (up to a minute) for it to close. */
const waitForCelebration = async (): Promise<void> => {
    for (let i = 0; i < 60 && typeof document !== 'undefined' && document.querySelector('[data-testid="level-up"]'); i++) await new Promise(r => setTimeout(r, 1000));
};
/**
 * A card that arrives while a dialog is open waits (up to five minutes) for it to close. The welcome lands the moment a newcomer accepts the rules, which is
 * exactly when the join questions open: it used to sit dimmed and blurred behind that dialog and close itself before the member could read it.
 */
const MODAL_WAIT_S = 300;
const waitForDialogs = async (): Promise<void> => {
    for (let i = 0; i < MODAL_WAIT_S && typeof document !== 'undefined' && document.querySelector('[aria-modal="true"]'); i++) await new Promise(r => setTimeout(r, 1000));
};

export interface AutomationNoticeHostProps {
    token: string | null;
    userId: string | null;
    username: string | null;
    serverName: (serverId: string) => string | undefined;
}

/**
 * Draws the notices a server sends as ids only (welcome, level up, a role you got, a call ping): the words are the moderator's end-to-end encrypted
 * template read and decrypted HERE, or a plain default. Mounted once. Cards are dismissible, stack at most three, and close themselves after 30 seconds.
 */
export const AutomationNoticeHost: React.FC<AutomationNoticeHostProps> = ({ token, userId, username, serverName }) => {
    const [shown, setShown] = useState<Shown[]>([]);
    const seq = useRef(0);
    const dedupe = useRef(new NoticeDeduper());
    // What the server named by id, read once per server and kept: channels (name + kind), roles, and members (only when somebody else is the actor).
    const channelNames = useRef(new Map<string, Map<string, { name: string; kind: string }>>());
    const roleNames = useRef(new Map<string, Map<string, string>>());
    const memberNames = useRef(new Map<string, Map<string, string>>());
    const latest = useRef({ token, userId, username, serverName });
    useEffect(() => { latest.current = { token, userId, username, serverName }; }, [token, userId, username, serverName]);

    const cached = useCallback(async <T,>(store: Map<string, Map<string, T>>, serverId: string, path: string, pick: (row: Record<string, unknown>) => [string, T] | null): Promise<Map<string, T> | undefined> => {
        const t = latest.current.token;
        if (!t) return undefined;
        let m = store.get(serverId);
        if (!m) {
            try {
                const r = await axios.get<Array<Record<string, unknown>>>(apiUrl`/servers/${serverId}/${path}`, { headers: { Authorization: `Bearer ${t}` } });
                m = new Map((Array.isArray(r.data) ? r.data : []).map(pick).filter((x): x is [string, T] => !!x));
                store.set(serverId, m);
            } catch { return undefined; }
        }
        return m;
    }, []);

    const channelOf = useCallback(async (serverId: string, channelId: string | null) => {
        if (!channelId) return undefined;
        const m = await cached(channelNames.current, serverId, 'channels', r => (typeof r.channel_id === 'string' && typeof r.name === 'string' ? [r.channel_id.toLowerCase(), { name: r.name, kind: String(r.kind ?? 'text') }] : null));
        const hit = m?.get(channelId.toLowerCase());
        if (!hit) channelNames.current.delete(serverId); // a channel made since the list was read: read it again next time
        return hit;
    }, [cached]);
    const roleOf = useCallback(async (serverId: string, roleId: string | null) => {
        if (!roleId) return undefined;
        const m = await cached(roleNames.current, serverId, 'roles', r => (typeof r.role_id === 'string' && typeof r.name === 'string' ? [r.role_id.toLowerCase(), r.name] : null));
        const hit = m?.get(roleId.toLowerCase());
        if (!hit) roleNames.current.delete(serverId);
        return hit;
    }, [cached]);
    const memberOf = useCallback(async (serverId: string, userId: string | null) => {
        if (!userId) return undefined;
        const m = await cached(memberNames.current, serverId, 'members', r => {
            if (typeof r.user_id !== 'string') return null;
            const name = typeof r.nickname === 'string' && r.nickname.trim() ? r.nickname : typeof r.username === 'string' ? r.username : '';
            return name ? [r.user_id.toLowerCase(), name] : null;
        });
        const hit = m?.get(userId.toLowerCase());
        if (!hit) memberNames.current.delete(serverId);
        return hit;
    }, [cached]);

    useEffect(() => {
        const on = (e: Event) => {
            const d = (e as CustomEvent<AutomationNoticeDetail>).detail;
            const me = latest.current;
            if (!d || !me.userId || !dedupe.current.shouldShow(d)) return;
            const release = serverCardGate.hold();
            void (async () => {
                try {
                const vars = buildNoticeVars(d, {
                    me: { id: me.userId as string, username: me.username },
                    serverName: me.serverName(d.server_id),
                    channel: (await channelOf(d.server_id, d.channel_id)) ?? null,
                    roleName: await roleOf(d.server_id, d.role_id),
                    actorName: actorIsOther(d, me.userId as string) ? await memberOf(d.server_id, d.actor_user_id) : undefined,
                });
                const r = await resolveNotice(d, me.userId as string, vars, (id, kind) => loadServerTemplate(d.server_id, id, kind));
                if (!r) return;
                await waitForCelebration();
                await waitForDialogs();
                const key = ++seq.current;
                setShown(s => [...s, { ...r, key, serverId: d.server_id }].slice(-MAX_SHOWN));
                window.setTimeout(() => setShown(s => s.filter(x => x.key !== key)), AUTO_CLOSE_MS);
                } finally { release(); }
            })();
        };
        window.addEventListener(AUTOMATION_NOTICE_EVENT, on);
        return () => window.removeEventListener(AUTOMATION_NOTICE_EVENT, on);
    }, [channelOf, roleOf, memberOf]);

    if (shown.length === 0) return null;
    return (
        <div className="anh" role="region" aria-label={i18n.t('Notices from your servers')} data-testid="anh">
            {shown.map(n => (
                <div key={n.key} className="anh-card" role="status" data-testid="anh-card">
                    <p className="anh-title">{n.title}</p>
                    <p className="anh-body">{n.text}</p>
                    <div className="anh-foot">
                        <button type="button" className="mk-iconbtn" aria-label={i18n.t('Dismiss: {nTitle}', { nTitle: n.title })} onClick={() => setShown(s => s.filter(x => x.key !== n.key))}><X size={15} /></button>
                    </div>
                </div>
            ))}
        </div>
    );
};

export default AutomationNoticeHost;
