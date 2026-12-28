/**
 * The host header strip every app layout keeps (contract §4.3, §9.1; M6): the app's tile, name and APP tag, the
 * session picker, who is here, the layout switch, Talk (centre layout), full screen and Close. Drawn by the host,
 * outside the frame, so an app can never hide or fake it.
 *
 * Narrow panes (the chat column is ~440 px at 1000x720 with both lists open): the status line and the session label
 * truncate first. The layout switch is always its own button, in the side panel too. Nothing wraps or leaves the strip.
 */
import { transferSlot } from '../abilities/files/slot';
import React, { useRef, useState } from 'react';
import { AlertTriangle, ArrowUpCircle, Bell, BellOff, ChevronDown, Columns2, Flag, Maximize2, MessageSquare, MoreHorizontal, PanelRight, RotateCw, Square, X } from 'lucide-react';
import { ClMenu, ClMenuItem, ClMenuLabel, ClMenuSeparator } from '../../components/cl';
import type { InstallTrust, NotifyLevel } from '../api';
import { AppTile, MiniAppTag } from './AppIdentity';
import { DomainList } from './unreviewed';
import type { HostLayout } from '../store';
import type { Layout } from '../contract';
import { t } from '../../i18n';

export interface SessionChoice { id: string; label: string; detail?: string; mine?: boolean }

export interface AppHeaderProps {
    appId: string;
    name: string;
    /** "Shared · 4 here", "Game with Mira · your turn" … */
    status: string;
    /** The app's own `ui.setTitle`. Under the name and the APP tag, which it never replaces. */
    title?: React.ReactNode;
    live?: boolean;
    layout: HostLayout;
    layouts: readonly Layout[];
    onLayout: (l: HostLayout) => void;
    sessions: SessionChoice[];
    sessionId: string;
    onSession: (id: string) => void;
    talk?: { open: boolean; onToggle: () => void } | null;
    onFullscreen?: (() => void) | null;
    onClose: () => void;
    /** Compact strip for the right-hand panel (no layout labels, no Talk). */
    compact?: boolean;
    /** Beside the APP tag: who stands behind the app ("Reviewed", apps-store S5). */
    badge?: React.ReactNode;
    /** For an app nobody reviewed: a small warning right of its icon, which opens the explanation under the header. */
    trust?: InstallTrust | null;
    /** A newer version is waiting for this member's yes (they manage the app): opens App Settings, where it is approved. */
    onUpdate?: (() => void) | null;
    /** The app moved to a newer version while it was open here: loads it. Nobody is thrown out of what they are doing. */
    onReload?: (() => void) | null;
    /** The app's own chat (contract §2.1), for apps whose maker gave them one. */
    chat?: { open: boolean; unread: number; toggle: () => void } | null;
    /** "Report this app" (the narrow header's More menu; the app's row menu has it everywhere). */
    onReport?: () => void;
    /** Set for apps that can notify: the member's choice for this one, drawn by the host so no app can change it. */
    notify?: { level: NotifyLevel; onChange: (l: NotifyLevel) => void } | null;
}

const NOTIFY_LEVELS: Array<{ id: NotifyLevel; label: () => string }> = [
    { id: 'all', label: () => t('All') },
    { id: 'direct', label: () => t('Only for me') },
    { id: 'none', label: () => t('None') },
];

const LAYOUTS: Array<{ id: HostLayout; icon: React.ReactNode; label: () => string }> = [
    { id: 'center', icon: <Square size={15} aria-hidden="true" />, label: () => t('Fill the view') },
    { id: 'split', icon: <Columns2 size={15} aria-hidden="true" />, label: () => t('Beside the chat') },
    { id: 'right_panel', icon: <PanelRight size={15} aria-hidden="true" />, label: () => t('In the side panel') },
];

/** The speech bubble: the app's chat beside the app, with how much of it is unread. */
export const AppChatToggle: React.FC<{ name: string; chat: NonNullable<AppHeaderProps['chat']>; className?: string }> = ({ name, chat, className = 'mapp-icon-btn' }) => {
    const label = t('{app} chat', { app: name });
    const count = chat.unread > 99 ? '99+' : String(chat.unread);
    return (
        <button type="button" className={`${className} mapp-chat-btn`} data-app-chat="" aria-pressed={chat.open} title={label} onClick={chat.toggle}
            aria-label={chat.unread ? `${label}, ${t('{count, plural, one {# unread message} other {# unread messages}}', { count: chat.unread })}` : label}>
            <MessageSquare size={15} aria-hidden="true" />
            {chat.unread > 0 && <span className="mapp-chat-count" aria-hidden="true">{count}</span>}
        </button>
    );
};

export const AppHeader: React.FC<AppHeaderProps> = (p) => {
    const [sessOpen, setSessOpen] = useState(false);
    const [moreOpen, setMoreOpen] = useState(false);
    const [whyFor, setWhyFor] = useState<string | null>(null);
    const unreviewed = p.trust?.tier === 'unreviewed' ? p.trust : null;
    const why = !!unreviewed && whyFor === p.appId;
    const sessRef = useRef<HTMLButtonElement>(null);
    const moreRef = useRef<HTMLButtonElement>(null);
    // Centre is always allowed (the host can always fill the pane); the others only when the app supports them.
    const allowed = LAYOUTS.filter(l => l.id === 'center' || p.layouts.includes(l.id));
    const current = p.sessions.find(s => s.id === p.sessionId);
    const appTitle = p.title ? <><bdi>{p.title}</bdi><span aria-hidden="true">{' · '}</span></> : null;
    return (
        <>
        <div className={`mapp-head${p.compact ? ' mapp-head--compact' : ''}`} role="toolbar" aria-label={t('{app} app controls', { app: p.name })}>
            <AppTile appId={p.appId} name={p.name} size={p.compact ? 26 : 32} className="mapp-head-tile" />
            {unreviewed && (
                <button type="button" className="mapp-warn-btn" aria-expanded={why} title={t('Not reviewed by Cipherline')} aria-label={t('Not reviewed by Cipherline')}
                    onClick={() => setWhyFor(why ? null : p.appId)}><AlertTriangle size={16} aria-hidden="true" /></button>
            )}
            <div className="mapp-head-text">
                <div className="mapp-head-title">
                    <span className="mapp-head-name">{p.name}</span>
                    <MiniAppTag compact={p.compact} />
                    {p.badge}
                </div>
                {p.sessions.length > 1 ? (
                    <>
                        <button ref={sessRef} type="button" className="mapp-head-status mapp-head-status--btn" aria-haspopup="listbox" aria-expanded={sessOpen}
                            onClick={() => setSessOpen(o => !o)}>
                            {p.live && <span className="mapp-live-dot" aria-hidden="true" />}
                            <span className="mapp-ellipsis">{current?.label ?? p.status}{p.title && <>{' · '}<bdi>{p.title}</bdi></>}</span>
                            <ChevronDown size={13} aria-hidden="true" />
                        </button>
                        <ClMenu open={sessOpen} onClose={() => setSessOpen(false)} anchorRef={sessRef} role="listbox" label={t('Sessions')} focusFirst contentWidth={230}>
                            {p.sessions.map(s => (
                                <ClMenuItem key={s.id} role="option" checked={s.id === p.sessionId} description={s.detail}
                                    onSelect={() => { setSessOpen(false); p.onSession(s.id); }}>{s.label}</ClMenuItem>
                            ))}
                        </ClMenu>
                    </>
                ) : (
                    <div className="mapp-head-status">
                        {p.live && <span className="mapp-live-dot" aria-hidden="true" />}
                        <span className="mapp-ellipsis">{appTitle}{p.status}</span>
                    </div>
                )}
            </div>
            <div className="mapp-head-actions">
                <span className="mapp-head-xfer" ref={transferSlot} />
                {p.onReload && (
                    <button type="button" className="mapp-update" onClick={p.onReload} title={t('{app} was updated. Reload to use the new version.', { app: p.name })}>
                        <RotateCw size={14} aria-hidden="true" />
                        <span>{t('Reload')}</span>
                    </button>
                )}
                {!p.onReload && p.onUpdate && (
                    <button type="button" className="mapp-update" onClick={p.onUpdate} title={t('A new version of {app} is waiting for your yes', { app: p.name })}>
                        <ArrowUpCircle size={15} aria-hidden="true" />
                        <span>{t('Update')}</span>
                    </button>
                )}
                {p.chat && <AppChatToggle name={p.name} chat={p.chat} />}
                {/* In the side panel too: the way back is one click, never behind "More" (owner 2026-12-28). */}
                {allowed.length > 1 && (
                    <div className="mapp-seg" role="radiogroup" aria-label={t('Layout')}>
                        {allowed.map(l => (
                            <button key={l.id} type="button" role="radio" aria-checked={p.layout === l.id} className="mapp-seg-btn"
                                title={l.label()} aria-label={l.label()} onClick={() => p.onLayout(l.id)}>{l.icon}</button>
                        ))}
                    </div>
                )}
                {p.talk && (
                    <button type="button" className="mapp-talk" aria-pressed={p.talk.open} onClick={p.talk.onToggle}>
                        <MessageSquare size={15} aria-hidden="true" />
                        <span className="mapp-talk-label">{t('Talk')}</span>
                    </button>
                )}
                {/* The app's own rooms have a "More" of their own just below: up here everything has its own button, so there is one menu, not two. */}
                {!p.compact && p.onFullscreen && (
                    <button type="button" className="mapp-icon-btn" title={t('Full screen')} aria-label={t('Full screen')} onClick={p.onFullscreen}><Maximize2 size={15} aria-hidden="true" /></button>
                )}
                {!p.compact && p.notify && (
                    <>
                        <button ref={moreRef} type="button" className="mapp-icon-btn" title={t('Notifications')} aria-label={t('Notifications')} aria-haspopup="menu" aria-expanded={moreOpen}
                            onClick={() => setMoreOpen(o => !o)}>{p.notify.level === 'none' ? <BellOff size={15} aria-hidden="true" /> : <Bell size={15} aria-hidden="true" />}</button>
                        <ClMenu open={moreOpen} onClose={() => setMoreOpen(false)} anchorRef={moreRef} align="end" label={t('Notifications')} focusFirst contentWidth={230}>
                            <ClMenuLabel>{t('Notifications')}</ClMenuLabel>
                            {NOTIFY_LEVELS.map(l => (
                                <ClMenuItem key={l.id} role="menuitemcheckbox" checked={p.notify!.level === l.id}
                                    onSelect={() => { setMoreOpen(false); p.notify!.onChange(l.id); }}>{l.label()}</ClMenuItem>
                            ))}
                        </ClMenu>
                    </>
                )}
                {p.compact && (
                    <>
                <button ref={moreRef} type="button" className="mapp-icon-btn" aria-label={t('More')} aria-haspopup="menu" aria-expanded={moreOpen}
                    onClick={() => setMoreOpen(o => !o)}><MoreHorizontal size={16} aria-hidden="true" /></button>
                <ClMenu open={moreOpen} onClose={() => setMoreOpen(false)} anchorRef={moreRef} align="end" label={t('App options')} focusFirst contentWidth={230}>
                    {p.onFullscreen && (
                        <ClMenuItem icon={<Maximize2 size={15} />} onSelect={() => { setMoreOpen(false); p.onFullscreen?.(); }}>{t('Full screen')}</ClMenuItem>
                    )}
                    {p.notify && (
                        <>
                            {p.onFullscreen && <ClMenuSeparator />}
                            <ClMenuLabel>{t('Notifications')}</ClMenuLabel>
                            {NOTIFY_LEVELS.map(l => (
                                <ClMenuItem key={l.id} role="menuitemcheckbox" checked={p.notify!.level === l.id}
                                    onSelect={() => { setMoreOpen(false); p.notify!.onChange(l.id); }}>{l.label()}</ClMenuItem>
                            ))}
                        </>
                    )}
                    <ClMenuSeparator />
                    {p.onReport && <ClMenuItem icon={<Flag size={15} />} onSelect={() => { setMoreOpen(false); p.onReport?.(); }}>{t('Report this app')}</ClMenuItem>}
                    <ClMenuItem icon={<X size={15} />} onSelect={() => { setMoreOpen(false); p.onClose(); }}>{t('Close app')}</ClMenuItem>
                </ClMenu>
                    </>
                )}
                <button type="button" className="mapp-icon-btn" aria-label={t('Close {app}', { app: p.name })} onClick={p.onClose}><X size={16} aria-hidden="true" /></button>
            </div>
        </div>
        {why && (
            <div className="mapp-warn-panel" role="status">
                <div className="mapp-warn-title">{t('Not reviewed by Cipherline')}</div>
                {unreviewed.developer_name && <div className="mapp-warn-dev">{t('from {dev}', { dev: unreviewed.developer_name })}</div>}
                <div>{t('Use it only if you trust who made it.')}</div>
                {unreviewed.approved_domains.length > 0 && (
                    <>
                        <div className="mapp-warn-dev">{t('Websites it reaches')}</div>
                        <DomainList domains={unreviewed.approved_domains} />
                    </>
                )}
            </div>
        )}
        </>
    );
};
