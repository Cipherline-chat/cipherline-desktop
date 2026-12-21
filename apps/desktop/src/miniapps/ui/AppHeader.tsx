/**
 * The host header strip every app layout keeps (contract §4.3, §9.1; M6): the app's tile, name and APP tag, the
 * session picker, who is here, the layout switch, Talk (centre layout), full screen and Close. Drawn by the host,
 * outside the frame, so an app can never hide or fake it.
 *
 * Narrow panes (the chat column is ~440 px at 1000x720 with both lists open): the status line and the session label
 * truncate first, then the layout switch folds into the "More" menu. Nothing wraps or leaves the strip.
 */
import React, { useRef, useState } from 'react';
import { ChevronDown, Columns2, Maximize2, MessageSquare, MoreHorizontal, PanelRight, Square, X } from 'lucide-react';
import { ClMenu, ClMenuItem, ClMenuLabel, ClMenuSeparator } from '../../components/cl';
import type { NotifyLevel } from '../api';
import { AppTile, MiniAppTag } from './AppIdentity';
import type { HostLayout } from '../store';
import type { Layout } from '../contract';
import { t } from '../../i18n';

export interface SessionChoice { id: string; label: string; detail?: string; mine?: boolean }

export interface AppHeaderProps {
    appId: string;
    name: string;
    /** "Shared · 4 here", "Game with Mira · your turn" … */
    status: string;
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
    /** Beside the APP tag: who stands behind the app ("Not reviewed", apps-store S5). */
    badge?: React.ReactNode;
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

export const AppHeader: React.FC<AppHeaderProps> = (p) => {
    const [sessOpen, setSessOpen] = useState(false);
    const [moreOpen, setMoreOpen] = useState(false);
    const sessRef = useRef<HTMLButtonElement>(null);
    const moreRef = useRef<HTMLButtonElement>(null);
    // Centre is always allowed (the host can always fill the pane); the others only when the app supports them.
    const allowed = LAYOUTS.filter(l => l.id === 'center' || p.layouts.includes(l.id));
    const current = p.sessions.find(s => s.id === p.sessionId);
    return (
        <div className={`mapp-head${p.compact ? ' mapp-head--compact' : ''}`} role="toolbar" aria-label={t('{app} app controls', { app: p.name })}>
            <AppTile appId={p.appId} name={p.name} size={p.compact ? 26 : 32} className="mapp-head-tile" />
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
                            <span className="mapp-ellipsis">{current?.label ?? p.status}</span>
                            <ChevronDown size={13} aria-hidden="true" />
                        </button>
                        <ClMenu open={sessOpen} onClose={() => setSessOpen(false)} anchorRef={sessRef} role="listbox" label={t('Sessions')} focusFirst>
                            {p.sessions.map(s => (
                                <ClMenuItem key={s.id} role="option" checked={s.id === p.sessionId} description={s.detail}
                                    onSelect={() => { setSessOpen(false); p.onSession(s.id); }}>{s.label}</ClMenuItem>
                            ))}
                        </ClMenu>
                    </>
                ) : (
                    <div className="mapp-head-status">
                        {p.live && <span className="mapp-live-dot" aria-hidden="true" />}
                        <span className="mapp-ellipsis">{p.status}</span>
                    </div>
                )}
            </div>
            <div className="mapp-head-actions">
                {!p.compact && allowed.length > 1 && (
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
                <button ref={moreRef} type="button" className="mapp-icon-btn" aria-label={t('More')} aria-haspopup="menu" aria-expanded={moreOpen}
                    onClick={() => setMoreOpen(o => !o)}><MoreHorizontal size={16} aria-hidden="true" /></button>
                <ClMenu open={moreOpen} onClose={() => setMoreOpen(false)} anchorRef={moreRef} align="end" label={t('App options')} focusFirst contentWidth={230}>
                    {allowed.length > 1 && allowed.filter(l => l.id !== p.layout).map(l => (
                        <ClMenuItem key={l.id} icon={l.icon} onSelect={() => { setMoreOpen(false); p.onLayout(l.id); }}>{l.label()}</ClMenuItem>
                    ))}
                    {allowed.length > 1 && <ClMenuSeparator />}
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
                    <ClMenuItem icon={<X size={15} />} onSelect={() => { setMoreOpen(false); p.onClose(); }}>{t('Close app')}</ClMenuItem>
                </ClMenu>
                <button type="button" className="mapp-icon-btn" aria-label={t('Close {app}', { app: p.name })} onClick={p.onClose}><X size={16} aria-hidden="true" /></button>
            </div>
        </div>
    );
};
