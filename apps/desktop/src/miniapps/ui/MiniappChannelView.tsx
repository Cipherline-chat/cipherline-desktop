/* eslint-disable react-refresh/only-export-components -- small helpers live beside the components they serve; hot reload of this file is not needed */
/**
 * The chat pane's side of an open app (owner 2026-12-12; placement rules in ../stage.ts). Dashboard wraps its channel
 * ChatPane in `MiniappChannelView`; with no app open in this server it returns the chat unchanged.
 *
 *   text / full app   the app fills this pane (`AppStage`); a channel opened with a single click shows its chat in the
 *                     right-hand panel beside the app (portalled into the companion slot MiniappRightPanel draws)
 *   panel app         this pane shows the chat as usual; the app is in the right-hand panel
 *
 * An app opens with a click on its row, and closes with a second click on its row or its X (AppChannelRow; owner
 * 2026-12-13). It stays open while the member moves between channels.
 */
import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, X } from 'lucide-react';
import { ClButton } from '../../components/cl';
import { AppHeader } from './AppHeader';
import { useNotifyLevel } from '../notify/useNotifyLevel';
import { AppsErrorBoundary } from './AppsErrorBoundary';
import { FrameSlot } from '../FrameLayer';
import { miniappsStore, useMiniapps, type OpenView, type StageApp } from '../store';
import { appShapeOf, shapeLayout, stagePlacement } from '../stage';
import { loadInstall, type InstallData } from '../runtime/installData';
import { miniappsApi, MiniappsApiError, type SessionRow } from '../api';
import { FirstOpenGate, HeaderTrust, TrustBlockedNotice } from './unreviewed';
import { firstOpenConsent, isTrustBlock } from './unreviewedRules';
import { miniappsIdentity } from '../runtime/records';
import { onSessionsChanged } from '../runtime/wsBus';
import { miniappsHost } from '../host';
import { t } from '../../i18n';
import type { SessionChoice } from './AppHeader';
import './miniapps.css';

export interface AppChannelLike {
    channel_id: string;
    server_id: string;
    kind: string;
    name: string;
    miniapp_install_id?: string | null;
    miniapp_app_id?: string | null;
}

export const isAppChannel = (c: { kind?: string; miniapp_install_id?: string | null } | null | undefined): boolean =>
    !!c && c.kind === 'app' && typeof c.miniapp_install_id === 'string' && c.miniapp_install_id.length > 0;

// ── companion slot ─────────────────────────────────────────────────────────
// MiniappRightPanel draws an empty box in the right-hand panel when the chat goes beside the app; the chat is
// portalled into it from here, so ChatPane keeps its place in Dashboard's tree (its props stay where they are).
let companionEl: HTMLElement | null = null;
const companionListeners = new Set<() => void>();
export function setCompanionTarget(el: HTMLElement | null): void {
    if (companionEl === el) return;
    companionEl = el;
    for (const l of companionListeners) l();
}
function useCompanionTarget(): HTMLElement | null {
    return useSyncExternalStore((l) => { companionListeners.add(l); return () => { companionListeners.delete(l); }; }, () => companionEl, () => companionEl);
}

/** The open app in `serverId`, or null. */
export function useStageIn(serverId: string | null | undefined): StageApp | null {
    const s = useMiniapps();
    return s.stage && serverId && s.stage.serverId === serverId ? s.stage : null;
}

export const MiniappChannelView: React.FC<{
    /** The channel whose chat this is (null: none picked yet in this server). */
    channel: AppChannelLike | null;
    serverId: string;
    token: string | null;
    chat: React.ReactElement | null;
}> = ({ channel, serverId, token, chat }) => {
    const s = useMiniapps();
    const stage = s.stage && s.stage.serverId === serverId ? s.stage : null;
    const target = useCompanionTarget();
    // An app channel reached some other way (a restored last channel, a link): it opens as the app.
    const appInstall = channel && isAppChannel(channel) ? channel.miniapp_install_id! : null;
    useEffect(() => {
        if (!appInstall || !channel || miniappsStore.get().stage?.installId === appInstall) return;
        miniappsStore.openStage({ installId: appInstall, serverId: channel.server_id, channelId: channel.channel_id, appId: channel.miniapp_app_id ?? '' });
    }, [appInstall]); // eslint-disable-line react-hooks/exhaustive-deps
    if (!stage || !token) return chat ?? <div className="mapp-empty" />;
    const at = stagePlacement({ shape: stage.shape ?? 'text', companion: s.companion, callNeedsPanel: false });
    if (at.pane3 === 'chat') return chat ?? <div className="mapp-empty" />;
    return (
        <>
            <AppsErrorBoundary resetKey={stage.installId}><AppStage token={token} stage={stage} place="main" /></AppsErrorBoundary>
            {at.pane4 === 'chat' && chat && target && createPortal(
                <div className="mapp-companion">
                    <div className="mapp-companion-bar">
                        <span className="mapp-ellipsis">{t('Chat beside the app')}</span>
                        <button type="button" className="mapp-icon-btn" aria-label={t('Close this chat')} title={t('Close this chat')} onClick={() => miniappsStore.hideCompanion()}>
                            <X size={15} aria-hidden="true" />
                        </button>
                    </div>
                    <div className="mapp-companion-body">{chat}</div>
                </div>,
                target,
            )}
        </>
    );
};

function useSessions(token: string, installId: string) {
    const [sessions, setSessions] = useState<SessionRow[]>([]);
    const load = useCallback(() => {
        miniappsApi.sessions(token, installId).then(r => setSessions(r.sessions)).catch(() => { /* the picker just shows Shared */ });
    }, [token, installId]);
    useEffect(() => { load(); return onSessionsChanged(id => { if (id === installId) load(); }); }, [load, installId]);
    return sessions;
}

/** `meId` is the member's own user id (session rows carry member ids; only the frame sees AppUserIds). */
export function sessionChoices(sessions: SessionRow[], installId: string, meId: string | null): SessionChoice[] {
    const out: SessionChoice[] = [{ id: installId, label: t('Shared'), detail: t('Everyone in this channel') }];
    for (const s of sessions) {
        if (s.session_id === installId || s.mode !== 'private') continue;
        const mine = !!meId && s.players.includes(meId);
        out.push({
            id: s.session_id,
            label: mine ? t('Your game') : t('A game'),
            detail: t('{count, plural, one {# player} other {# players}}', { count: s.players.length }) + (mine ? '' : ` · ${t('watching')}`),
            mine,
        });
    }
    return out;
}

/**
 * The open app itself: the host header (tile, name, APP tag, session picker, full screen, X) over the frame's slot.
 * `place` is where Dashboard put it: the chat pane (`main`, text and full apps) or the right-hand panel (`panel`).
 */
export const AppStage: React.FC<{ token: string; stage: StageApp; place: 'main' | 'panel' }> = ({ token, stage, place }) => {
    const s = useMiniapps();
    const installId = stage.installId;
    const [data, setData] = useState<InstallData | null>(null);
    const [failed, setFailed] = useState(false);
    /** The server refused to open it for this member (owner switch off, adults only, key changed): S5. */
    const [blocked, setBlocked] = useState<string | null>(null);
    /** The member clicked Open on the Not reviewed warning without "Don't ask again" (this view only). */
    const [okOnce, setOkOnce] = useState<string | null>(null);
    const [tooMany, setTooMany] = useState(false);
    const sessions = useSessions(token, installId);
    const view: OpenView | undefined = s.views[installId];
    const notify = useNotifyLevel(token, installId, !!data?.release.manifest.capabilities.includes('notify'));

    useEffect(() => {
        let live = true;
        setFailed(false); setBlocked(null);
        loadInstall(token, installId).then(d => {
            if (!live) return;
            setData(d);
            miniappsStore.setStageShape(installId, appShapeOf(d.release.manifest));
        }).catch((e: unknown) => {
            if (!live) return;
            const code = e instanceof MiniappsApiError ? e.code : null;
            if (isTrustBlock(code)) setBlocked(code); else setFailed(true);
        });
        return () => { live = false; };
    }, [token, installId]);

    const openView = useCallback((d: InstallData) => {
        const q = miniappsStore.takeQueuedOpen(installId);
        const res = miniappsStore.open({
            installId, channelId: stage.channelId, serverId: stage.serverId, appId: d.me.app_id, releaseId: d.me.release_id,
            sessionId: q?.sessionId ?? miniappsStore.get().views[installId]?.sessionId ?? installId,
            layout: shapeLayout(appShapeOf(d.release.manifest)),
            ...(q?.payload ? { openPayload: q.payload } : {}),
        });
        setTooMany(res === 'too_many');
    }, [installId, stage.channelId, stage.serverId]);

    // A Not reviewed app waits for the member's "Open app" (render 05): the frame does not even load before it.
    const consent = data ? firstOpenConsent(data.me.trust, data.me.release_id) : null;
    const gated = !!data && !!consent && okOnce !== consent && !miniappsStore.hasConsent(installId, consent) && !view;

    // Opening the app opens its frame (unless it is already open, e.g. hidden while the member was in another server).
    useEffect(() => {
        if (data && !gated && !miniappsStore.get().views[installId]) openView(data);
    }, [data, gated, installId, openView, view]);

    const choices = useMemo(() => sessionChoices(sessions, installId, miniappsIdentity()?.userId ?? null), [sessions, installId]);
    const wrap = (node: React.ReactNode) => <div className={`mapp-view mapp-view--${place}`} data-testid={`mapp-stage-${place}`}>{node}</div>;
    const close = () => miniappsStore.closeStage();

    if (blocked) return wrap(<TrustBlockedNotice code={blocked} onClose={close} />);
    if (failed) return wrap(<Notice title={t('This app could not be opened')} body={t('Check your connection, then try again.')} action={{ label: t('Try again'), run: () => { setFailed(false); setData(null); void loadInstall(token, installId).then(setData).catch(() => setFailed(true)); } }} onClose={close} />);
    if (!miniappsHost()) return wrap(<Notice title={t('This version of Cipherline can\'t open apps yet')} body={t('Update Cipherline to use apps.')} onClose={close} />);
    if (!data) return wrap(<div className="mapp-loading" role="status" aria-live="polite"><span className="mapp-spinner" aria-hidden="true" />{t('Opening the app…')}</div>);
    if (gated && data.me.trust) {
        const name = data.release.manifest.name;
        return wrap(
            <>
                <AppHeader
                    compact={place === 'panel'}
                    appId={data.me.app_id} name={name} status={data.me.trust.developer_name ? t('by {dev}', { dev: data.me.trust.developer_name }) : ''} live={false}
                    badge={<HeaderTrust trust={data.me.trust} compact={place === 'panel'} />}
                    layout="center" layouts={['center']} onLayout={() => { /* not open yet */ }}
                    sessions={[]} sessionId={installId} onSession={() => { /* not open yet */ }}
                    talk={null} onFullscreen={null} onClose={close}
                />
                <div className="mapp-body">
                    <FirstOpenGate appId={data.me.app_id} name={name} trust={data.me.trust}
                        onOpen={(remember) => { if (remember) miniappsStore.giveConsent(installId, consent!); setOkOnce(consent); }}
                        onNotNow={close} />
                </div>
            </>,
        );
    }
    if (tooMany && !view) return wrap(<Notice title={t('Close an app to open another')} body={t('You can have up to four apps open at once.')} action={{ label: t('Try again'), run: () => openView(data) }} onClose={close} />);
    if (!view) return wrap(null);

    const name = data.release.manifest.name;
    const current = choices.find(c => c.id === view.sessionId);
    const status = view.sessionId === installId ? t('Shared with this channel') : (current?.label ?? t('Private game'));
    return wrap(
        <>
            <AppHeader
                compact={place === 'panel'}
                appId={view.appId} name={name} status={status} live={false}
                badge={<HeaderTrust trust={data.me.trust} compact={place === 'panel'} />}
                layout={view.layout} layouts={['center']} onLayout={() => { /* the manifest's shape decides where an app goes */ }}
                sessions={choices} sessionId={view.sessionId} onSession={(id) => miniappsStore.setSession(installId, id)}
                talk={null}
                onFullscreen={() => miniappsStore.setFullscreen(installId)}
                onClose={close}
                notify={notify}
            />
            <div className="mapp-body">
                <FrameSlot installId={installId} className="mapp-main-slot" label={t('{app} app', { app: name })}>
                    {view.stopped && <StoppedNotice view={view} name={name} onReopen={() => { miniappsStore.dropView(installId); openView(data); }} />}
                </FrameSlot>
            </div>
        </>,
    );
};

export const StoppedNotice: React.FC<{ view: OpenView; name: string; onReopen: () => void }> = ({ view, name, onReopen }) => {
    const text: Record<NonNullable<OpenView['stopped']>, string> = {
        memory: t('This app was stopped because it used too much memory'),
        cpu: t('This app was stopped because it used too much processing power'),
        navigated: t('This app was closed because it tried to leave its page'),
        keyboard: t('This app was closed because it kept taking your keyboard'),
        disabled: t('Cipherline turned this app off'),
        older: t('{app} was not opened: the server offered an older version than you already used', { app: name }),
        failed: t('{app} did not start', { app: name }),
        unavailable: t('This version of Cipherline can\'t open apps yet'),
    };
    const canReopen = view.stopped !== 'disabled' && view.stopped !== 'unavailable';
    return (
        <div className="mapp-stopped" role="alert">
            <div className="mapp-stopped-title">{text[view.stopped!]}</div>
            {canReopen && <ClButton size="sm" onClick={onReopen}><RotateCcw size={14} aria-hidden="true" /> {t('Open again')}</ClButton>}
        </div>
    );
};

const Notice: React.FC<{ title: string; body: string; action?: { label: string; run: () => void }; onClose?: () => void }> = ({ title, body, action, onClose }) => (
    <div className="mapp-notice" role="status">
        <div className="mapp-notice-title">{title}</div>
        <div className="mapp-notice-body">{body}</div>
        <div className="mapp-notice-actions">
            {action && <ClButton size="sm" onClick={action.run}>{action.label}</ClButton>}
            {onClose && <ClButton size="sm" variant="ghost" onClick={onClose}>{t('Close app')}</ClButton>}
        </div>
    </div>
);
