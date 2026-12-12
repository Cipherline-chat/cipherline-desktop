import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Check, Copy, Link, RefreshCw, Users } from 'lucide-react';
import { ClButton } from '../../cl';
import { apiUrl } from '../../../utils/apiPath';
import { writeToClipboard } from '../../../utils/clipboard';
import { refreshRoster } from '../../../utils/serverRosterCache';
import { useAuth } from '../../../contexts/AuthContext';
import { useToast } from '../../../contexts/ToastContext';
import { bringMembersAnnouncement, joinedLine, pickLastingInvite, type BringInvite } from './bringMembersModel';
import '../../../styles/dialog-server.css';
import * as i18n from '../../../i18n';

/**
 * "Bring your members", on the import's done screen (marketing plan 2026-12-10,
 * section 5: imported servers bring a median of ONE member, because the admin
 * moves and the members don't). Three things, all from data the app already has:
 *
 *  - a ready-to-paste announcement for the old Discord server, with the link in it;
 *  - the server's invite link, with a Copy button. It reuses a still-usable invite
 *    that never expires and has no use cap (an announcement stays pinned for
 *    weeks), or makes one: the same POST /servers/:id/invites the Invite People
 *    dialog uses (CREATE_INVITE, rate-limited server-side). The card says the link
 *    doesn't expire and where to turn it off;
 *  - "N of M members have joined": N is the server's member list (the roster the
 *    member pane already loads) minus you; M is the Discord member list the import
 *    already read, minus bots and minus you. Nothing new is recorded or sent
 *    anywhere: it is two counts this device already holds, shown side by side.
 *    N counts anyone who joined, so on an older server it can include people who
 *    weren't in the Discord one; the line then drops the "of M".
 */
export interface BringMembersCardProps {
    serverId: string;
    /** Non-bot people in the Discord member list (the snapshot's counts.people). */
    discordPeople?: number;
    discordPeopleCapped?: boolean;
}

export const BringMembersCard: React.FC<BringMembersCardProps> = ({ serverId, discordPeople, discordPeopleCapped }) => {
    const { token, userId } = useAuth();
    const toast = useToast();
    const [invite, setInvite] = useState<BringInvite | null>(null);
    const [linkStateRaw, setLinkState] = useState<'loading' | 'ready' | 'failed'>('loading');
    const [joined, setJoined] = useState<number | null>(null);
    const [refreshing, setRefreshing] = useState(false);
    const [copied, setCopied] = useState<'text' | 'link' | null>(null);
    const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // The link: reuse a lasting invite, else make one. Mount-only (one POST at most).
    useEffect(() => {
        if (!token) return;
        let cancelled = false;
        const auth = { headers: { Authorization: `Bearer ${token}` } };
        (async () => {
            let found: BringInvite | null = null;
            try {
                const res = await axios.get(apiUrl`/servers/${serverId}/invites`, auth);
                found = pickLastingInvite<BringInvite>(Array.isArray(res.data) ? res.data : []);
            } catch { /* 403 without MANAGE_SERVER, or offline: try to make one */ }
            if (!found) {
                try {
                    // No expires_in_seconds, no max_uses = never expires, unlimited uses (CreateInviteDto).
                    const res = await axios.post(apiUrl`/servers/${serverId}/invites`, {}, auth);
                    found = res.data as BringInvite;
                } catch { /* shown as "couldn't make a link" */ }
            }
            if (cancelled) return;
            setInvite(found);
            setLinkState(found ? 'ready' : 'failed');
        })();
        return () => { cancelled = true; };
    }, [token, serverId]);

    // N: the server's member list (the roster the member pane loads) minus you.
    const fetchJoined = useCallback(
        () => refreshRoster(serverId, token, { force: true }).then(r => (r ? r.members.filter(m => m.user_id !== userId).length : null)),
        [serverId, token, userId],
    );
    useEffect(() => {
        let cancelled = false;
        fetchJoined().then(n => { if (!cancelled && n !== null) setJoined(n); }).catch(() => { /* the line stays on "Counting…"; Refresh retries */ });
        return () => { cancelled = true; };
    }, [fetchJoined]);
    const onRefresh = () => {
        setRefreshing(true);
        fetchJoined().then(n => { if (n !== null) setJoined(n); }).catch(() => { /* kept as it was */ }).finally(() => setRefreshing(false));
    };
    useEffect(() => () => { if (copiedTimer.current) clearTimeout(copiedTimer.current); }, []);

    // Signed out (never on this screen in practice): no link can be made.
    const linkState = token ? linkStateRaw : 'failed';
    const inviteUrl = invite ? `https://cipherline.chat/invite/${invite.code}` : '';
    const announcement = bringMembersAnnouncement(inviteUrl || i18n.t('[invite link]'));

    const copy = (what: 'text' | 'link') => {
        if (!inviteUrl) return;
        writeToClipboard(what === 'text' ? announcement : inviteUrl).then(() => {
            setCopied(what);
            if (copiedTimer.current) clearTimeout(copiedTimer.current);
            copiedTimer.current = setTimeout(() => setCopied(null), 2000);
        }).catch(() => {
            toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') });
        });
    };

    // Discord's list includes you (you ran the import from your own Discord account).
    const others = discordPeople != null ? Math.max(0, discordPeople - 1) : null;
    const line = joinedLine(joined, others, !!discordPeopleCapped);

    return (
        <section className="dlg-bring" aria-labelledby="bring-members-title" data-testid="bring-members">
            <div className="dlg-bring-head">
                <span className="dlg-bring-icon" aria-hidden="true"><Users size={16} strokeWidth={2.2} /></span>
                <div className="min-w-0">
                    <h3 id="bring-members-title" className="dlg-bring-title">{i18n.t('Bring your members')}</h3>
                    <div className="dlg-bring-sub">{i18n.t('Nobody is moved over automatically. Post this in your Discord server so people know where to go.')}</div>
                </div>
            </div>

            <div className="dlg-bring-text" data-testid="bring-members-text">{announcement}</div>
            <div className="dlg-bring-actions">
                <ClButton type="button" size="sm" onClick={() => copy('text')} disabled={linkState !== 'ready'}>
                    {copied === 'text' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                    {' '}{copied === 'text' ? i18n.t('Copied') : i18n.t('Copy announcement')}
                </ClButton>
            </div>

            <div className="dlg-linkbox">
                <div className="dlg-linkbox-label"><Link size={12} className="shrink-0" aria-hidden="true" /> {' '}{i18n.t('Invite link')}</div>
                <div className={`dlg-linkbox-url${linkState === 'ready' ? '' : ' dlg-linkbox-url--idle'}`} aria-live="polite" data-testid="bring-members-link">
                    {linkState === 'loading' ? i18n.t('Creating a link…') : linkState === 'failed' ? i18n.t('Couldn’t make a link. Use Invite People in the server’s menu.') : inviteUrl}
                </div>
            </div>
            <div className="dlg-bring-actions">
                <ClButton type="button" size="sm" variant="ghost" onClick={() => copy('link')} disabled={linkState !== 'ready'}>
                    {copied === 'link' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                    {' '}{copied === 'link' ? i18n.t('Copied') : i18n.t('Copy link')}
                </ClButton>
                {linkState === 'ready' && <span className="dlg-help">{i18n.t('This link doesn’t expire. You can turn it off in Server Settings → Invites.')}</span>}
            </div>

            <div className="dlg-bring-count" role="status" data-testid="bring-members-count">
                <span>{line}</span>
                <button type="button" className="dlg-linkbtn" onClick={onRefresh} disabled={refreshing}>
                    <RefreshCw size={13} aria-hidden="true" className={refreshing ? 'animate-spin' : undefined} />{' '}{i18n.t('Refresh')}
                </button>
            </div>
        </section>
    );
};
