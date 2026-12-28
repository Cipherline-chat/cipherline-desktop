/**
 * Bot platform T8: mounted once by Dashboard. Starts the apps client for the signed-in account (which decides whether
 * any bot UI shows), routes the bot WS events from useRealtime into it, drains replies held while offline on every
 * reconnect, and shows the two app-wide dialogs: a bot's form (modal) and the "this app changed its security key"
 * warning. Renders nothing at all when bots are off for this account or host.
 */
import React, { useEffect, useSyncExternalStore } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { APPS_WS_EVENT, type AppsWsDetail } from '../../utils/apps/appsEvents';
import { refreshMiniappsUsable } from '../../miniapps/usable';
import {
    acceptRootChange, appsUsable, dismissRootWarning, currentModal, drainPending, handleAppRowEvent, handleReply, invalidatePalette,
    listRootWarnings, startApps, stopApps,
} from '../../utils/apps/appsClient';
import { ClButton, ClConfirm, ClModal } from '../cl';
import { currentShare, subscribeShare } from '../../utils/apps/contextCommands';
import { DialogBody, DialogFooter, DialogHeader } from '../dialog/DialogFrame';
import { AppModal } from './AppModal';
import { activeAppDmId, handleAppDmDelete, handleAppDmEvent, handleAppDmUpdate, refreshAppDms } from '../../utils/apps/appDms';
import { useAppsVersion } from './useApps';
import { invalidateServerBots } from '../../utils/apps/serverBots';
import { t } from '../../i18n';
import './apps.css';

export const APPS_INSTALLS_CHANGED_EVENT = 'cipherline:apps-installs-changed';

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export const AppsHost: React.FC = () => {
    const auth = useAuth() as { token: string | null; userId: string | null; deviceId: string | null; user?: { age_status?: string } | null };
    const { token, userId, deviceId } = auth;
    const ageStatus = auth.user?.age_status ?? null;
    useAppsVersion();
    const share = useSyncExternalStore(subscribeShare, currentShare, currentShare);

    useEffect(() => {
        if (!token || !userId || !deviceId) { stopApps(); return; }
        void startApps({ token, userId, deviceId });
    }, [token, userId, deviceId]);

    // Answering the date-of-birth prompt can open adults-only parts (bot DMs, adding apps): ask the server again.
    const lastAge = React.useRef(ageStatus);
    useEffect(() => {
        if (lastAge.current === ageStatus) return;
        lastAge.current = ageStatus;
        if (token && userId && deviceId) void startApps({ token, userId, deviceId }, { recheck: true });
    }, [ageStatus, token, userId, deviceId]);

    useEffect(() => () => stopApps(), []);

    useEffect(() => {
        const onWs = (e: Event) => {
            const d = (e as CustomEvent<AppsWsDetail>).detail;
            if (!d || !appsUsable()) return;
            switch (d.event) {
                case 'app:interaction_reply': void handleReply(d.data); break;
                case 'channel:app_message':
                case 'channel:app_message_update':
                case 'channel:app_message_delete': handleAppRowEvent(d.event, d.data); break;
                case 'server:commands_updated': {
                    const sid = rec(d.data)?.server_id;
                    invalidatePalette(typeof sid === 'string' ? sid : null);
                    break;
                }
                case 'server:app_installed':
                case 'server:app_removed': {
                    const sid = rec(d.data)?.server_id;
                    invalidatePalette(typeof sid === 'string' ? sid : null);
                    invalidateServerBots(typeof sid === 'string' ? sid : null); // 9.5.f: member list bot rows
                    window.dispatchEvent(new CustomEvent(APPS_INSTALLS_CHANGED_EVENT, { detail: { server_id: typeof sid === 'string' ? sid : null } }));
                    break;
                }
                case 'app:dm_message':
                    // A bot wrote (or this member wrote from another device): open, check, keep (utils/apps/appDms.ts).
                    void handleAppDmEvent(d.data, activeAppDmId());
                    break;
                case 'app:dm_message_update':
                    void handleAppDmUpdate(d.data);
                    break;
                case 'app:dm_message_delete':
                    handleAppDmDelete(d.data);
                    break;
                case 'app:dm_read':
                    // Read on another of this member's devices: refresh the DM list so the unread badge clears here too.
                    void refreshAppDms();
                    break;
            }
        };
        const onConnected = () => { if (appsUsable()) { void drainPending(); void refreshAppDms(); } };
        window.addEventListener(APPS_WS_EVENT, onWs);
        window.addEventListener('cipherline:ws-connected', onConnected);
        return () => {
            window.removeEventListener(APPS_WS_EVENT, onWs);
            window.removeEventListener('cipherline:ws-connected', onConnected);
        };
    }, []);

    // The admin's apps switch moved: ask both access probes again, so a launch, a tester change
    // or a rollback shows up without a restart (a device offline during the flip asks at its next start; probes are per session).
    const sessionRef = React.useRef({ token, userId, deviceId });
    sessionRef.current = { token, userId, deviceId };
    useEffect(() => {
        const recheck = () => {
            const { token: t, userId: u, deviceId: d } = sessionRef.current;
            if (!t || !u || !d) return;
            void startApps({ token: t, userId: u, deviceId: d }, { recheck: true });
            void refreshMiniappsUsable(t);
        };
        window.addEventListener('cipherline:apps-access-changed', recheck);
        return () => {
            window.removeEventListener('cipherline:apps-access-changed', recheck);
        };
    }, []);

    if (!appsUsable()) return null;
    const modal = currentModal();
    const warning = listRootWarnings()[0] ?? null;
    return (
        <>
            {modal && <AppModal key={modal.interactionId} req={modal} />}
            <ClConfirm
                open={!!share}
                onClose={() => share?.cancel()}
                onConfirm={() => share?.confirm()}
                title={t('Send this message to {bot}?', { bot: share?.appName ?? '' })}
                message={t('The bot will be able to read it.')}
                confirmLabel={t('Send')}
                cancelLabel={t('Cancel')}
            />
            {warning && !modal && (
                <ClModal open onClose={() => dismissRootWarning(warning.appId)} closeOnOverlay={false} width={480} label={t('Security key changed')} cardClassName="dlg-card">
                    <DialogHeader tone="danger" icon={<ShieldAlert size={18} />} title={t('{app} changed its security key', { app: warning.appName })} subtitle={t('Nothing is sent to it or shown from it until you decide.')} />
                    <DialogBody>
                        <div className="app-root-warn">
                            <div>{t('This happens when the people who run a bot move it to a new server, or when someone else has taken it over. If you did not expect it, ask the bot\'s owner before you continue.')}</div>
                            <div className="app-root-fp"><span>{t('Before')}</span><code>{warning.pinnedFingerprint}</code></div>
                            <div className="app-root-fp"><span>{t('Now')}</span><code>{warning.offeredFingerprint}</code></div>
                        </div>
                    </DialogBody>
                    <DialogFooter hint={t('You can decide later: the bot stays blocked.')}>
                        <ClButton variant="ghost" size="sm" onClick={() => dismissRootWarning(warning.appId)}>{t('Keep blocked')}</ClButton>
                        <ClButton variant="danger" size="sm" onClick={() => void acceptRootChange(warning.appId)}>{t('Trust the new key')}</ClButton>
                    </DialogFooter>
                </ClModal>
            )}
        </>
    );
};

export default AppsHost;
