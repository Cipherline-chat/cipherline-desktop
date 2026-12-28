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
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw } from 'lucide-react';
import { ClButton } from '../../components/cl';
import { sessionChoices } from './sessionChoices';
import { AppHeader } from './AppHeader';
import { EmojiText } from '../emoji/EmojiText';
import { requestAppSettings } from './appSettingsRequest';
import { useNotifyLevel } from '../notify/useNotifyLevel';
import { AppsErrorBoundary } from './AppsErrorBoundary';
import { FrameSlot } from '../FrameLayer';
import { Miniapps } from '@cipherline/shared';
import { miniappsStore, useMiniapps, type OpenView, type StageApp } from '../store';
import { canFloat } from '../mini/rules';
import { appShapeChosen, shapeLayout, stagePlacement, switchableLayouts } from '../stage';
import { invalidateInstall, loadInstall, type InstallData } from '../runtime/installData';
import { IdentityNotice } from './IdentityNotice';
import { AppChatHeaderContext, useAppChatButton, useAppChatHost } from '../appChat';
import { openAppReport } from './reportApp';
import { useEscape } from '../../hooks/useEscape';
import { isWithdrawn, miniappsApi, MiniappsApiError, type SessionRow } from '../api';
import { withdrawnText } from './appErrText';
import { FirstOpenGate, HeaderTrust, TrustBlockedNotice } from './unreviewed';
import { firstOpenConsent, isTrustBlock } from './unreviewedRules';
import { miniappsIdentity } from '../runtime/records';
import { onInstallChanged, onSessionsChanged } from '../runtime/wsBus';
import { miniappsHost } from '../host';
import { mentionsLinks } from '../mentions/host';
import { t } from '../../i18n';
import { noteWayIn } from '../bridge/keyboardHandover';
import { frameKey, useFrameShown } from './frameBoot';
import { appRunsOnDesktop, installRunsHere, OtherDeviceScreen } from '../platforms';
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
    /** The member is on Direct messages or Group chats, where this pane still holds the last channel: the chat, as with no app open. */
    away?: boolean;
}> = ({ channel, serverId, token, chat, away }) => {
    const s = useMiniapps();
    const stage = s.stage && s.stage.serverId === serverId ? s.stage : null;
    const target = useCompanionTarget();
    const chats = useAppChatHost();
    // The app's own chat (contract §2.1) or a text channel somebody opened beside the app: the same pane, named for what it holds.
    const ownChat = !!channel && !!stage && channel.channel_id === stage.channelId && !!chats?.chats[channel.channel_id];
    const paneRef = useRef<HTMLDivElement>(null);
    // Opening it puts the keyboard in the message box.
    useEffect(() => {
        if (!ownChat || !target) return;
        let tries = 0;
        const timer = window.setInterval(() => {
            const box = paneRef.current?.querySelector<HTMLElement>('[contenteditable="true"], textarea');
            if (box) box.focus();
            if (box || ++tries > 20) window.clearInterval(timer);
        }, 50);
        return () => window.clearInterval(timer);
    }, [ownChat, target]);
    const closeChat = () => {
        if (ownChat) chats?.close(); else miniappsStore.hideCompanion();
        // The keyboard goes back to what opens it again: the app's chat button, or the channel's row.
        const back = ownChat ? '[data-app-chat]' : `[data-channel-id="${CSS.escape(channel?.channel_id ?? '')}"]`;
        window.setTimeout(() => document.querySelector<HTMLElement>(back)?.focus(), 0);
    };
    // Escape closes the chat window, after whatever the message box has open (a reply, an edit, suggestions).
    useEscape(closeChat, !!stage && !!token && !away && !!target && s.companion);
    // An app channel reached some other way (a restored last channel, a link): it opens as the app.
    const appInstall = channel && isAppChannel(channel) ? channel.miniapp_install_id! : null;
    useEffect(() => {
        if (!appInstall || !channel || miniappsStore.get().stage?.installId === appInstall) return;
        miniappsStore.openStage({ installId: appInstall, serverId: channel.server_id, channelId: channel.channel_id, appId: channel.miniapp_app_id ?? '' });
    }, [appInstall]); // eslint-disable-line react-hooks/exhaustive-deps
    if (!stage || !token || away) return chat ?? <div className="mapp-empty" />;
    const at = stagePlacement({ shape: stage.shape ?? 'text', companion: s.companion, callNeedsPanel: false });
    if (at.pane3 === 'chat') return chat ?? <div className="mapp-empty" />;
    return (
        <>
            <AppsErrorBoundary resetKey={stage.installId}><AppStage token={token} stage={stage} place="main" /></AppsErrorBoundary>
            {at.pane4 === 'chat' && chat && target && createPortal(
                <div className="mapp-companion" ref={paneRef} role="region" aria-label={t('{name} chat', { name: channel?.name ?? '' })}>
                    {/* One header row, the chat's own (ChatPane): the app's or the channel's icon and name, and the X. */}
                    <AppChatHeaderContext.Provider value={{ appId: ownChat ? stage.appId : null, name: channel?.name ?? '', close: closeChat }}>{chat}</AppChatHeaderContext.Provider>
                </div>,
                target,
            )}
        </>
    );
};

function useSessions(token: string, installId: string, off: boolean) {
    const [sessions, setSessions] = useState<SessionRow[]>([]);
    const load = useCallback(() => {
        if (off) return;
        miniappsApi.sessions(token, installId).then(r => setSessions(r.sessions)).catch(() => { /* the picker just shows Shared */ });
    }, [token, installId, off]);
    useEffect(() => { load(); return onSessionsChanged(id => { if (id === installId) load(); }); }, [load, installId]);
    return sessions;
}

/**
 * The open app itself: the host header (tile, name, APP tag, session picker, full screen, X) over the frame's slot.
 * `place` is where Dashboard put it: the chat pane (`main`, text and full apps) or the right-hand panel (`panel`).
 */
export const AppStage: React.FC<{ token: string; stage: StageApp; place: 'main' | 'panel' }> = ({ token, stage, place }) => {
    const s = useMiniapps();
    const installId = stage.installId;
    // Kept with the install it belongs to: right after switching apps the old app's data must not open (or name)
    // the new one, or the header shows the previous app's tile for as long as the view stays open.
    const [loaded, setLoaded] = useState<{ id: string; d: InstallData } | null>(null);
    const data = loaded?.id === installId ? loaded.d : null;
    const setData = useCallback((d: InstallData | null) => setLoaded(d ? { id: installId, d } : null), [installId]);
    const [failed, setFailed] = useState(false);
    /** The server refused to open it for this member (owner switch off, adults only, key changed): S5. */
    const [blocked, setBlocked] = useState<string | null>(null);
    /** The member clicked Open on the Not reviewed warning without "Don't ask again" (this view only). */
    const [okOnce, setOkOnce] = useState<string | null>(null);
    const [tooMany, setTooMany] = useState(false);
    /** The installed version was taken back: it opens again once an admin approves the waiting one. */
    const [withdrawn, setWithdrawn] = useState(false);
    // Made for phones only: nothing of it is loaded here (the channel list says so before anything is read; the signed
    // manifest says it again once the install is known, for a list that is behind an update).
    const elsewhere = !installRunsHere(installId) || (!!data && !appRunsOnDesktop(data.release.manifest.platforms));
    const sessions = useSessions(token, installId, elsewhere);
    const view: OpenView | undefined = s.views[installId];
    const shown = useFrameShown(frameKey(installId, view?.sessionId ?? ''));
    const notify = useNotifyLevel(token, installId, !!data?.release.manifest.capabilities.includes('notify'));
    const chat = useAppChatButton(stage.channelId);

    useEffect(() => {
        let live = true;
        setFailed(false); setBlocked(null); setWithdrawn(false);
        if (!installRunsHere(installId)) return;
        loadInstall(token, installId).then(d => {
            if (!live) return;
            setData(d);
            miniappsStore.setStageShape(installId, appShapeChosen(d.release.manifest, miniappsStore.savedLayout(installId)));
        }).catch((e: unknown) => {
            if (!live) return;
            const code = e instanceof MiniappsApiError ? e.code : null;
            if (isTrustBlock(code)) setBlocked(code); else if (isWithdrawn(e)) setWithdrawn(true); else setFailed(true);
        });
        return () => { live = false; };
    }, [token, installId, setData]);

    // Someone changed the app while it is open here (a new version, or who may do what): read it again, spread out so a big
    // server does not ask all at once. The running app is left alone; the header offers the new version.
    useEffect(() => {
        let live = true; let timer = 0;
        const off = onInstallChanged(id => {
            if (id !== installId) return;
            window.clearTimeout(timer);
            timer = window.setTimeout(() => { void loadInstall(token, installId).then(d => { if (live) { setWithdrawn(false); setData(d); } }).catch(() => { /* the running app says so itself */ }); }, Math.random() * 3000);
        });
        return () => { live = false; window.clearTimeout(timer); off(); };
    }, [token, installId, setData]);

    // Pressing the app in the list or Open on a card mounts this: the keyboard goes along (contract §4.6).
    useEffect(() => { noteWayIn(installId); }, [installId]);

    const openView = useCallback((d: InstallData) => {
        const q = miniappsStore.takeQueuedOpen(installId);
        const res = miniappsStore.open({
            installId, channelId: stage.channelId, serverId: stage.serverId, appId: d.me.app_id, releaseId: d.me.release_id,
            // Where the member was (their table, their game), also after the frame was unloaded; a room that has since
            // closed sends them to the lobby and says so (runtime/roomHandlers.ts).
            sessionId: q?.sessionId ?? miniappsStore.get().views[installId]?.sessionId ?? (miniappsStore.get().stage?.installId === installId ? miniappsStore.get().stage!.sessionId : undefined) ?? miniappsStore.roomBeforeReload(installId) ?? installId,
            layout: shapeLayout(appShapeChosen(d.release.manifest, miniappsStore.savedLayout(installId))),
            name: d.release.manifest.name, roomy: canFloat(d.me) && d.me.rooms === true && Miniapps.hasRooms(d.release.manifest),
            ...(q?.payload ? { openPayload: q.payload } : {}),
        });
        setTooMany(res === 'too_many');
    }, [installId, stage.channelId, stage.serverId]);

    // A Not reviewed app waits for the member's "Open app" (render 05): the frame does not even load before it.
    const consent = data ? firstOpenConsent(data.me.trust, data.me.release_id) : null;
    const gated = !!data && !!consent && okOnce !== consent && !miniappsStore.hasConsent(installId, consent) && !view;

    // Opening the app opens its frame (unless it is already open, e.g. hidden while the member was in another server).
    useEffect(() => {
        if (data && !gated && !elsewhere && !miniappsStore.get().views[installId]) openView(data);
    }, [data, gated, elsewhere, installId, openView, view]);
    // An update made it a phone app while it was open: its frame goes.
    useEffect(() => { if (elsewhere && view) miniappsStore.dropView(installId); }, [elsewhere, view, installId]);

    const withRooms = !!data && data.me.rooms === true && Miniapps.hasRooms(data.release.manifest);
    const only = withRooms ? view?.sessionId ?? installId : undefined;
    const choices = useMemo(() => sessionChoices(sessions, installId, miniappsIdentity()?.userId ?? null, only), [sessions, installId, only]);
    const wrap = (node: React.ReactNode) => <div className={`mapp-view mapp-view--${place}`} data-testid={`mapp-stage-${place}`}>{node}</div>;
    const close = () => miniappsStore.closeStage();

    if (elsewhere) {
        const at = mentionsLinks()?.findApp?.(installId);
        const appId = data?.me.app_id ?? stage.appId;
        const name = data?.release.manifest.name ?? at?.name ?? t('App');
        return wrap(
            <>
                <AppHeader
                    compact={place === 'panel'} appId={appId} name={name} status={t('Phone only')} live={false}
                    badge={data ? <HeaderTrust trust={data.me.trust} compact={place === 'panel'} /> : null} trust={data?.me.trust}
                    layout="center" layouts={['center']} onLayout={() => { /* nothing is open */ }}
                    sessions={[]} sessionId={installId} onSession={() => { /* nothing is open */ }}
                    talk={null} onFullscreen={null} onClose={close} chat={chat}
                />
                <OtherDeviceScreen appId={appId} name={name} chat={chat} />
            </>,
        );
    }
    if (blocked) return wrap(<TrustBlockedNotice code={blocked} onClose={close} />);
    if (withdrawn) return wrap(<Notice title={t('This app could not be opened')} body={withdrawnText()} action={{ label: t('Try again'), run: () => { setWithdrawn(false); setData(null); void loadInstall(token, installId).then(setData).catch((e: unknown) => { if (isWithdrawn(e)) setWithdrawn(true); else setFailed(true); }); } }} onClose={close} />);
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
                    badge={<HeaderTrust trust={data.me.trust} compact={place === 'panel'} />} trust={data.me.trust}
                    layout="center" layouts={['center']} onLayout={() => { /* not open yet */ }}
                    sessions={[]} sessionId={installId} onSession={() => { /* not open yet */ }}
                    talk={null} onFullscreen={null} onClose={close}
                />
                <div className="mapp-body">
                    <FirstOpenGate appId={data.me.app_id} name={name} trust={data.me.trust} capabilities={data.me.capabilities}
                        onOpen={(remember) => { if (remember) miniappsStore.giveConsent(installId, consent!); setOkOnce(consent); }}
                        onNotNow={close} />
                </div>
            </>,
        );
    }
    if (tooMany && !view) return wrap(<Notice title={t('Close an app to open another')} body={t('You can have up to four apps open at once.')} action={{ label: t('Try again'), run: () => openView(data) }} onClose={close} />);
    const name = data.release.manifest.name;
    if (!view) return wrap(<div className="mapp-loading" role="status" aria-live="polite"><span className="mapp-spinner" aria-hidden="true" />{t('Opening {app}…', { app: name })}</div>);
    const current = choices.find(c => c.id === view.sessionId);
    const given = miniappsStore.get().titles[installId];
    const appTitle = given && given !== name ? given : null;
    const status = view.sessionId === installId ? t('For everyone here') : (current?.label ?? (Miniapps.hasRooms(data.release.manifest) && data.me.rooms ? t('For the people in this room') : t('Private game')));
    return wrap(
        <>
            <AppHeader
                compact={place === 'panel'}
                appId={view.appId} name={name} status={status} live={false}
                title={appTitle ? <EmojiText text={appTitle} serverId={stage.serverId} /> : undefined}
                badge={<HeaderTrust trust={data.me.trust} compact={place === 'panel'} />} trust={data.me.trust}
                layout={view.layout} layouts={switchableLayouts(data.release.manifest)}
                onLayout={(l) => { miniappsStore.setLayout(installId, l); miniappsStore.setStageShape(installId, appShapeChosen(data.release.manifest, l)); }}
                sessions={choices} sessionId={view.sessionId} onSession={(id) => miniappsStore.setSession(installId, id)}
                talk={null}
                onFullscreen={() => miniappsStore.setFullscreen(installId)}
                onClose={() => miniappsStore.dismissStage()}
                onUpdate={data.me.can_manage && data.me.pending_release_id ? () => requestAppSettings({ serverId: stage.serverId, installId, tab: 'overview' }) : null}
                onReload={!view.stopped && data.me.release_id !== view.releaseId ? () => { miniappsStore.setStageShape(installId, appShapeChosen(data.release.manifest, miniappsStore.savedLayout(installId))); miniappsStore.moveToRelease(installId, data.me.release_id); } : null}
                notify={notify}
                chat={chat}
                onReport={data ? () => openAppReport(installId, data.release.manifest.name) : undefined}
            />
            <IdentityNotice
                key={installId}
                data={data}
                onSettings={() => requestAppSettings({ serverId: stage.serverId, installId, tab: 'overview' })}
                onAgain={() => { invalidateInstall(installId); miniappsStore.dropView(installId); setData(null); void loadInstall(token, installId).then(setData).catch(() => setFailed(true)); }}
            />
            {view.busy && !view.stopped && (
                <div className="mapp-idstrip" role="status">
                    <span className="mapp-idstrip-text">{t('{app} is using a lot of your computer.', { app: name })}</span>
                    <button type="button" className="mapp-idstrip-why" onClick={() => miniappsStore.dropView(installId)}>{t('Close app')}</button>
                    <button type="button" onClick={() => miniappsStore.setBusy(installId, false)}>{t('Keep going')}</button>
                </div>
            )}
            <div className="mapp-body">
                <FrameSlot installId={installId} className="mapp-main-slot" label={t('{app} app', { app: name })}>
                    {view.stopped ? <StoppedNotice view={view} name={name} onReopen={() => {
                        miniappsStore.dropView(installId);
                        // A version taken back is never opened again: read what the server is on now.
                        if (view.stopped === 'withdrawn') { invalidateInstall(installId); setData(null); void loadInstall(token, installId).then(setData).catch((e: unknown) => { if (isWithdrawn(e)) setWithdrawn(true); else setFailed(true); }); }
                        else openView(data);
                    }} />
                        : !shown && <div className="mapp-loading" role="status" aria-live="polite"><span className="mapp-spinner" aria-hidden="true" />{t('Opening {app}…', { app: name })}</div>}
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
        withdrawn: withdrawnText(),
        older: t('{app} was not opened: the server offered an older version than you already used', { app: name }),
        failed: t('{app} did not start', { app: name }),
        unavailable: t('This version of Cipherline can\'t open apps yet'),
        declined: t('{app} was not downloaded', { app: name }),
    };
    // A turned-off app can be turned on again, so it may be asked for again: the server still says no while it is off.
    const canReopen = view.stopped !== 'unavailable';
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
