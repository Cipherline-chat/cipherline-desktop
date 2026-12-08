import React, { useEffect, useRef, useState } from 'react';
import { Lock, ShieldAlert, X } from 'lucide-react';
import { ModInbox } from '../modinbox/ModInbox';
import { RaidView } from '../modmode/RaidView';
import { canLockdown } from '../modinbox/modInboxModel';
import { openLockdownDialog } from '../server/lockdown/lockdownBus';
import { isLockdownActive, useLockdownState } from '../server/lockdown/lockdownModStore';
import { ModerationLockdownBar } from './ModerationLockdownBar';
import { MODERATION_TABS, badgeText, openingTab, tabAfterKey, type ModerationTab } from './moderationModel';
import '../../styles/moderation-screen.css';
import * as i18n from '../../i18n';

/**
 * The Moderation screen (owner's UX round 2026-12-02, marks 30 / 38 / 39): the Mod inbox and Lockdown mode merged into ONE full pane over
 * the open server's channel list and chat, with two tabs.
 *
 *   Inbox  reports, appeals, flagged messages, join requests and this session's safety alerts (components/modinbox/ModInbox)
 *   Live   who is joining and posting right now, the threat level, channels and voice, clean-up (components/modmode/RaidView)
 *
 * While the server is locked down a bar across the top of BOTH tabs says what is locked and who locked it, with Extend and End lockdown;
 * otherwise the header offers Lock down. Opened from the one shield in the server header (and Ctrl/Cmd+Shift+M, the raid card, the chat's
 * lockdown bar). A tab is mounted the first time it is shown and then kept, so switching back never loses the Live view's feed or an
 * inbox selection; only the visible tab listens to the keyboard and to Escape. Stacks above the channel composer (z-index in
 * moderation-screen.css), so the message box no longer shows through the Live view.
 *
 * Who sees it: the same audience as before (owner, ADMINISTRATOR, or KICK / BAN / MANAGE_MESSAGES; the host checks). UX only: the API
 * re-checks every read and action. Privacy is unchanged: the Live tab reads only what this window already decrypted, in memory.
 */
export interface ModerationScreenProps {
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
    /** The header shield's number (needs-attention), shown on the Inbox tab. */
    inboxCount?: number;
    /** "Moderators must give a reason", passed through to the Moderate dialog. */
    requireReason?: boolean;
    /** Ask for a tab: when the screen opens, or later while it is open (a new nonce switches). */
    tabRequest?: { tab: ModerationTab; nonce: number } | null;
    onClose: () => void;
    onJumpToChannel?: (channelId: string, messageId: string | null) => void;
    onOpenHistory?: (memberId: string) => void;
    onOpenSafetySettings?: () => void;
}

export const ModerationScreen: React.FC<ModerationScreenProps> = (props) => {
    const { serverId, serverName, token, myPermissions, isOwner, onClose, tabRequest } = props;
    const lockdown = useLockdownState(serverId);
    const canLock = canLockdown({ perms: myPermissions, isOwner });

    const [tab, setTab] = useState<ModerationTab>(() => openingTab(tabRequest?.tab, isLockdownActive(serverId)));
    const [visited, setVisited] = useState<Readonly<Record<ModerationTab, boolean>>>(() => ({ inbox: tab === 'inbox', live: tab === 'live' }));
    // A later request (the raid card while the screen is already open) switches the tab. Adjusted during render, not in an effect.
    const [seenNonce, setSeenNonce] = useState<number | null>(tabRequest?.nonce ?? null);
    if (tabRequest && tabRequest.nonce !== seenNonce) {
        setSeenNonce(tabRequest.nonce);
        if (tabRequest.tab !== tab) setTab(tabRequest.tab);
    }
    if (!visited[tab]) setVisited(v => ({ ...v, [tab]: true }));

    // Focus: into the screen when it opens (the selected tab), back to whatever opened it when it closes with focus nowhere useful.
    const tabRefs = useRef<Partial<Record<ModerationTab, HTMLButtonElement | null>>>({});
    useEffect(() => {
        const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const t = requestAnimationFrame(() => {
            const active = document.activeElement;
            if (!active || active === document.body || active === opener) tabRefs.current[tab]?.focus();
        });
        return () => {
            cancelAnimationFrame(t);
            const now = document.activeElement;
            if (opener && opener.isConnected && (!now || now === document.body)) opener.focus();
        };
        // Once per open: the tab at that moment is the one to land on.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const onTabKey = (e: React.KeyboardEvent) => {
        const next = tabAfterKey(tab, e.key);
        if (!next) return;
        e.preventDefault();
        setTab(next);
        tabRefs.current[next]?.focus();
    };

    const count = props.inboxCount ?? 0;
    return (
        <section className="mod-screen" aria-label={i18n.t('Moderation, {serverName}', { serverName })} data-testid="moderation-screen" data-tab={tab} data-lockdown={lockdown.on ? 'on' : undefined}>
            <header className="mod-screen-head">
                <span className="mod-screen-ico" aria-hidden="true"><ShieldAlert size={16} /></span>
                <h2 className="mod-screen-title" title={serverName}>{i18n.tx('Moderation<span> · {serverName}</span>', { serverName }, { span: (chunks) => <span className="mod-screen-srv">{chunks}</span> })}</h2>
                <div className="mod-screen-tabs" role="tablist" aria-label={i18n.t('Moderation')} onKeyDown={onTabKey}>
                    {MODERATION_TABS.map(t => (
                        <button
                            key={t.id} ref={(el) => { tabRefs.current[t.id] = el; }} type="button" role="tab" id={`modscr-tab-${t.id}`}
                            aria-selected={tab === t.id} aria-controls={`modscr-panel-${t.id}`} tabIndex={tab === t.id ? 0 : -1}
                            className={`mod-screen-tab${tab === t.id ? ' is-on' : ''}`} onClick={() => setTab(t.id)} data-testid={`moderation-tab-${t.id}`}
                        >
                            {t.label}
                            {t.id === 'inbox' && count > 0 && <span className="mod-screen-count" aria-label={i18n.t('{count} waiting', { count })}>{badgeText(count)}</span>}
                            {t.id === 'live' && lockdown.on && <span className="mod-screen-dot" role="img" aria-label={i18n.t('locked down')} />}
                        </button>
                    ))}
                </div>
                <div className="mod-screen-actions">
                    {!lockdown.on && canLock && (
                        <button type="button" className="rv-btn is-danger" onClick={() => openLockdownDialog(serverId)} data-testid="moderation-lock-down" title={i18n.t('Lock down the server')}>
                            <Lock size={14} aria-hidden="true" /> {' '}{i18n.t('Lock down')}</button>
                    )}
                    <button type="button" className="mod-screen-x" onClick={onClose} aria-label={i18n.t('Close Moderation (Esc)')} title={i18n.t('Back to the server (Esc)')}><X size={16} /></button>
                </div>
            </header>

            <ModerationLockdownBar serverId={serverId} token={token} canLock={canLock} />

            <div className="mod-screen-body">
                {visited.inbox && (
                    <div className="mod-screen-panel" role="tabpanel" id="modscr-panel-inbox" aria-labelledby="modscr-tab-inbox" hidden={tab !== 'inbox'}>
                        <ModInbox
                            active={tab === 'inbox'} serverId={serverId} serverName={serverName} token={token} userId={props.userId} deviceId={props.deviceId}
                            myPermissions={myPermissions} isOwner={isOwner} channels={props.channels} requireReason={props.requireReason} onClose={onClose}
                            onJumpToChannel={props.onJumpToChannel} onOpenHistory={props.onOpenHistory} onOpenSafetySettings={props.onOpenSafetySettings}
                        />
                    </div>
                )}
                {visited.live && (
                    <div className="mod-screen-panel" role="tabpanel" id="modscr-panel-live" aria-labelledby="modscr-tab-live" hidden={tab !== 'live'}>
                        <RaidView
                            active={tab === 'live'} serverId={serverId} serverName={serverName} token={token} userId={props.userId} deviceId={props.deviceId}
                            myPermissions={myPermissions} isOwner={isOwner} channels={props.channels} voiceParticipants={props.voiceParticipants}
                            huddleCalls={props.huddleCalls} onClose={onClose} onOpenHistory={props.onOpenHistory}
                        />
                    </div>
                )}
            </div>
        </section>
    );
};
