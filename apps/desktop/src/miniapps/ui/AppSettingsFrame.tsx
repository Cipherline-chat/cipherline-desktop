/**
 * The app's own page on its tab in App Settings (contract §5.5, owner 2026-12-15: "a tab where every app can have its
 * own settings menu with its own screen"). The SAME frame as the app's normal view: same bundle, same `clapp://` origin,
 * same sandbox, same bridge and limits (AppFrame); the app is told `surface: "settings"` and draws its settings screen.
 * It lives while the dialog is open (kept, hidden, on the other tabs) and closes with it.
 *
 * A Not reviewed app the member has not opened yet waits for that first open (the warning lives on the app itself).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ClButton } from '../../components/cl';
import { useToast } from '../../contexts/ToastContext';
import { peekRoster } from '../../utils/serverRosterCache';
import { AppFrame } from '../AppFrame';
import { miniappsHost } from '../host';
import { loadInstall, type InstallData } from '../runtime/installData';
import { sendCard } from '../cards/sendCard';
import { miniappsStore, type OpenView } from '../store';
import { miniappsApi } from '../api';
import { onAppOff, onWebSitesChanged } from '../runtime/wsBus';
import { isWithdrawn } from '../api';
import { withdrawnText } from './appErrText';
import { WebController, WEB_METHODS } from '../web';
import type { AppSettingsTabName } from '../runtime/settingsTab';
import { firstOpenConsent } from './unreviewedRules';
import { downloadAllowed, downloadArgs } from './hostConsentRules';
import { t } from '../../i18n';
import { EmojiText } from '../emoji/EmojiText';

interface Props {
    token: string;
    serverId: string;
    installId: string;
    visible: boolean;
    /** `ui.openPermissions` / `ui.openSettings` from the page: switch the dialog's tab. */
    onOpenTab: (tab: AppSettingsTabName, action?: string) => void;
    /** `ui.unsaved` from the page. */
    onUnsaved: (unsaved: boolean) => void;
    /** `ui.ownSettings` from the page (true), or it will not come: the page cannot be shown (false). */
    onOwnSettings: (own: boolean) => void;
}

export const AppSettingsFrame: React.FC<Props> = ({ token, serverId, installId, visible, onOpenTab, onUnsaved, onOwnSettings }) => {
    const host = miniappsHost();
    const toast = useToast();
    const [data, setData] = useState<InstallData | null>(null);
    const [frame, setFrame] = useState<{ id: string; src: string } | null>(null);
    const [problem, setProblem] = useState<null | 'failed' | 'stopped' | 'off' | 'withdrawn' | 'consent' | 'no-host'>(host ? null : 'no-host');
    const [attempt, setAttempt] = useState(0);
    useEffect(() => { if (problem) onOwnSettings(false); }, [problem, onOwnSettings]);

    useEffect(() => {
        if (!host) return;
        let live = true;
        let opened: string | null = null;
        loadInstall(token, installId).then(async d => {
            if (!live) return;
            setData(d);
            const consent = firstOpenConsent(d.me.trust, d.me.release_id);
            if (consent && !miniappsStore.hasConsent(installId, consent)) { setProblem('consent'); return; }
            if (!downloadAllowed(installId, d.release)) { setProblem('consent'); return; }
            const f = await host.prepare({ release_id: d.me.release_id, token, trust: downloadArgs(installId, d) });
            opened = f.frame_id;
            if (live) setFrame({ id: f.frame_id, src: f.frame_src });
            else void host.closeFrame(f.frame_id).catch(() => { /* gone */ });
        }).catch((e: unknown) => {
            const code = (e as { code?: string })?.code ?? '';
            if (live) setProblem(isWithdrawn(e) || code.includes('REVOKED') ? 'withdrawn' : code.includes('DISABLED') ? 'off' : 'failed');
        });
        const offStopped = host.onFrameStopped(e => { if (e.frame_id === opened && live) setProblem('stopped'); });
        return () => {
            live = false;
            offStopped();
            if (opened) void host.closeFrame(opened).catch(() => { /* gone */ });
        };
    }, [host, token, installId, attempt]);

    // Turned off while this page is open: it goes, like every other place the app is shown (contract §11.5).
    useEffect(() => onAppOff(off => {
        if (data && off.appId === data.me.app_id && (off.releaseId === null || off.releaseId === data.me.release_id)) { setProblem(off.releaseId === null ? 'off' : 'withdrawn'); setFrame(null); }
    }), [data]);

    const view: OpenView | null = useMemo(() => (data ? {
        installId, channelId: data.me.channel_id, serverId, appId: data.me.app_id, releaseId: data.me.release_id,
        sessionId: installId, layout: 'center', hiddenSince: null, stopped: null,
    } : null), [data, installId, serverId]);

    // Kiosk-style apps keep their site list on this page (contract §5.5 + §9.7). The page reads and changes the list;
    // it never shows a website, so there is no web view host here and every other `web.*` method is refused.
    const wantsWeb = !!data && data.me.capabilities.includes('web.page');
    const webListeners = useRef(new Set<(ev: 'web.state' | 'web.sites', p: unknown) => void>());
    const web = useMemo(() => {
        if (!wantsWeb) return null;
        return new WebController({
            host: null,
            listOnly: true,
            list: () => miniappsApi.webSites(token, installId), add: (b) => miniappsApi.addWebSite(token, installId, b), remove: (h) => miniappsApi.removeWebSite(token, installId, h),
            report: async () => { throw new Error('not on the settings page'); },
            hasConsent: () => false, giveConsent: () => { /* nothing is shown here */ },
            emit: (ev, p) => { for (const l of webListeners.current) l(ev, p); },
            onEscape: () => { /* nothing is shown here */ },
            newId: () => crypto.randomUUID(),
        });
    }, [wantsWeb, token, installId]);
    useEffect(() => {
        if (!web) return;
        const off = onWebSitesChanged((id) => { if (id === installId) web.listChanged(); });
        const online = () => web.listChanged();
        window.addEventListener('online', online);
        return () => { off(); window.removeEventListener('online', online); web.dispose(); };
    }, [web, installId]);
    const webHandlers = useMemo(() => (web ? Object.fromEntries(WEB_METHODS.map((m) => [m, (p: Record<string, unknown>) => web.handle(m, p)])) : undefined), [web]);

    if (problem) {
        const text = problem === 'no-host' ? t('This version of Cipherline can\'t open apps yet.')
            : problem === 'consent' ? t('Open {app} once from its channel first. Its own settings page shows up here after that.', { app: data?.release.manifest.name ?? t('the app') })
            : problem === 'stopped' ? t('The settings page stopped.')
            : problem === 'off' ? t('Cipherline turned this app off.')
            : problem === 'withdrawn' ? withdrawnText()
            : t('The settings page could not be opened. Check your connection, then try again.');
        return (
            <div className="mapp-settings-frame mapp-settings-frame--notice" role="status">
                <div className="app-card-sub">{text}</div>
                {(problem === 'failed' || problem === 'stopped' || problem === 'off' || problem === 'withdrawn') && <ClButton size="sm" variant="ghost" onClick={() => { setProblem(null); setFrame(null); setAttempt(n => n + 1); }}>{t('Try again')}</ClButton>}
            </div>
        );
    }
    if (!data || !frame || !view || !host) {
        return (
            <div className="mapp-settings-frame mapp-settings-frame--notice" role="status" aria-label={t('Opening the app…')}>
                <Loader2 size={16} className="app-spin" aria-hidden="true" />
            </div>
        );
    }
    const name = data.release.manifest.name;
    return (
        <div className="mapp-settings-frame" data-testid="mapp-settings-frame">
            <AppFrame
                key={frame.id}
                view={view}
                frameSrc={frame.src}
                manifest={data.release.manifest}
                me={data.me}
                token={token}
                host={host}
                visible={visible}
                title={t('{app} settings (app)', { app: name })}
                surface="settings"
                onStop={() => setProblem('stopped')}
                openAppSettings={onOpenTab}
                setUnsaved={onUnsaved}
                ownSettings={() => onOwnSettings(true)}
                rosterIds={() => peekRoster(serverId)?.members.map(m => m.user_id) ?? []}
                memberName={(uid) => { const m = peekRoster(serverId)?.members.find(x => x.user_id === uid); return m ? (m.nickname || m.username) : null; }}
                memberAvatar={(uid) => peekRoster(serverId)?.members.find(x => x.user_id === uid)?.avatar_url ?? null}
                sendCard={(c) => sendCard(serverId, data.me.channel_id, c)}
                extraHandlers={webHandlers}
                subscribeWeb={web ? (fn) => { webListeners.current.add(fn); return () => { webListeners.current.delete(fn); }; } : undefined}
                ui={{
                    setTitle: () => { /* the dialog's title stays the app's name */ },
                    toast: (x) => toast.push({ kind: 'info', title: name, message: <EmojiText text={x} serverId={serverId} /> }),
                    setBadge: () => { /* not drawn */ },
                    requestFullscreen: () => { /* not on the settings tab */ },
                    exitFullscreen: () => { /* not on the settings tab */ },
                }}
            />
        </div>
    );
};
