/**
 * The sound apps in a server call, drawn like members (miniapps/callsound/callApps.ts): a row with the APP tag that
 * lights up while it plays, and a member's menu: volume, mute (for me) and, for a moderator, server mute.
 */
import React, { useSyncExternalStore } from 'react';
import ReactDOM from 'react-dom';
import axios from 'axios';
import { RoomEvent, type Room } from 'livekit-client';
import { useMaybeRoomContext } from '@livekit/components-react';
import { Flag, MicOff, Settings, VolumeX } from 'lucide-react';
import { ParticipantRowShell } from './ParticipantCard';
import { ActionRow, CheckRow, DisconnectRow, PerUserVolumeSlider, calcPopoverPos } from './PopoverMenu';
import { useCallServerCtx } from '../../contexts/CallServerCtx';
import { useAppInFront } from './popout/useAppInFront';
import { openAppReport } from '../../miniapps/ui/reportApp';
import { requestAppSettings } from '../../miniapps/ui/appSettingsRequest';
import { AppAvatar } from '../apps/AppIdentity';
import {
    appMixVersion, appsInCall, getAppVolume, isAppMuted, serverMutedApps, setAppMuted, setAppVolume, subscribeAppMix,
    type CallApp,
} from '../../miniapps/callsound/callApps';
import { useDismissOnOutsideClick } from '../../hooks/useDismissOnOutsideClick';
import { useViewWindow } from '../../contexts/ViewWindowContext';
import { apiUrl } from '../../utils/apiPath';
import { portalEventWall } from './portalEventWall';
import { t } from '../../i18n';

interface Props {
    token: string;
    /** The server whose call this is. */
    serverId: string;
    /** MODERATE_CALL_MEDIA here (UX only: the API checks it again). */
    canServerMute?: boolean;
    isLocalDeafened: boolean;
    className?: string;
}

const EVENTS = [RoomEvent.ParticipantAttributesChanged, RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected,
    RoomEvent.RoomMetadataChanged, RoomEvent.Connected, RoomEvent.Reconnected] as const;

/** One string for everything the rows draw, so an attribute change elsewhere in the call re-renders nothing. */
function useCallApps(room: Room | undefined): { apps: CallApp[]; playing: ReadonlySet<string>; serverMuted: ReadonlySet<string> } {
    const subscribe = React.useCallback((fn: () => void) => {
        for (const e of EVENTS) room?.on(e, fn);
        return () => { for (const e of EVENTS) room?.off(e, fn); };
    }, [room]);
    const read = () => {
        if (!room) return '';
        const { apps, playing } = appsInCall([room.localParticipant, ...room.remoteParticipants.values()]);
        return apps.length ? JSON.stringify([apps, [...playing], room.metadata ?? '']) : '';
    };
    const key = useSyncExternalStore(subscribe, read, read);
    return React.useMemo(() => {
        const [apps, playing, metadata] = key ? JSON.parse(key) as [CallApp[], string[], string] : [[], [], ''];
        return { apps, playing: new Set(playing), serverMuted: serverMutedApps(metadata) };
    }, [key]);
}

export const CallAppCards: React.FC<Props> = ({ token, serverId, canServerMute, isLocalDeafened, className }) => {
    const room = useMaybeRoomContext() as Room | undefined;
    const { apps, playing, serverMuted } = useCallApps(room);
    useSyncExternalStore(subscribeAppMix, appMixVersion, appMixVersion);
    const callServer = useCallServerCtx();
    if (!apps.length) return null;
    const post = (path: string, body: Record<string, unknown>) => {
        axios.patch(apiUrl`/servers/${serverId}/${path}`, { room_name: room!.name, ...body }, { headers: { Authorization: `Bearer ${token}` } })
            .catch(err => console.error(`[call] ${path} failed:`, err?.response?.data ?? err.message));
    };
    const disconnect = callServer?.canManageCallMembers && room
        ? (appId: string) => post('call-app-disconnect', { app_id: appId })
        : undefined;
    const serverMute = canServerMute && room
        ? (appId: string, muted: boolean) => post('call-app-mute', { app_id: appId, muted })
        : undefined;
    return (
        <div className={className ?? 'flex flex-col w-full'} data-call-apps="">
            {apps.map(app => (
                <AppRow key={app.id} app={app} token={token} playing={playing.has(app.id)}
                    serverMuted={serverMuted.has(app.id)} deafened={isLocalDeafened} serverId={serverId}
                    onServerMute={serverMute} onDisconnect={disconnect} />
            ))}
        </div>
    );
};

interface Moderation {
    onServerMute?: (appId: string, muted: boolean) => void;
    onDisconnect?: (appId: string) => void;
}

const AppRow: React.FC<Moderation & {
    app: CallApp; token: string; playing: boolean; serverMuted: boolean; deafened: boolean; serverId: string;
}> = ({ app, token, playing, serverMuted, deafened, serverId, onServerMute, onDisconnect }) => {
    const [at, setAt] = React.useState<{ top: number; left: number } | null>(null);
    const muted = isAppMuted(app.id);
    const open = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        window.dispatchEvent(new Event('close-all-popovers'));
        setAt(calcPopoverPos((e.currentTarget as HTMLElement).getBoundingClientRect()));
    };
    const close = React.useCallback(() => setAt(null), []);
    return (
        <ParticipantRowShell
            tag={<span className="app-tag app-tag--app">{t('APP')}</span>}
            userId={app.id}
            displayName={app.name}
            avatarId={null}
            avatar={<AppAvatar id={app.id} name={app.name} size={32} />}
            token={token}
            speaking={playing && !muted && !serverMuted && !deafened}
            silenced={muted || serverMuted}
            onClick={open}
            onContextMenu={open}
            badges={<>
                {serverMuted && <span title={t('Server muted')} className="inline-flex"><MicOff className="w-3.5 h-3.5 text-red-500" aria-label={t('Server muted')} /></span>}
                {!serverMuted && muted && <VolumeX className="w-3.5 h-3.5 text-pure-white/30" aria-label={t('Muted for you')} />}
            </>}
        >
            {at && <AppMenu app={app} at={at} muted={muted} serverMuted={serverMuted} serverId={serverId}
                onServerMute={onServerMute} onDisconnect={onDisconnect} onClose={close} />}
        </ParticipantRowShell>
    );
};

/** A member's menu, for an app: what a person has and an app can have. */
const AppMenu: React.FC<Moderation & {
    app: CallApp; at: { top: number; left: number }; muted: boolean; serverMuted: boolean; serverId: string; onClose: () => void;
}> = ({ app, at, muted, serverMuted, serverId, onServerMute, onDisconnect, onClose }) => {
    const ref = React.useRef<HTMLDivElement>(null);
    const view = useViewWindow();
    const appInFront = useAppInFront();
    useDismissOnOutsideClick(ref, true, onClose);
    React.useEffect(() => {
        window.addEventListener('close-all-popovers', onClose);
        return () => window.removeEventListener('close-all-popovers', onClose);
    }, [onClose]);
    // Keep the whole menu in the window (it is taller than the estimate calcPopoverPos uses).
    const fit = React.useCallback((el: HTMLDivElement | null) => {
        ref.current = el;
        if (!el) return;
        const room = el.ownerDocument.defaultView!.innerHeight - 8 - el.offsetHeight;
        if (parseFloat(el.style.top) > room) el.style.top = `${Math.max(8, room)}px`;
    }, []);
    return ReactDOM.createPortal(
        <div className="cl-kit" {...portalEventWall}>
            <div ref={fit} role="menu" aria-orientation="vertical" className="ctxm"
                style={{ ...at, position: 'fixed', width: 200, maxWidth: '90vw', maxHeight: 'calc(100vh - 16px)', overflowY: 'auto', zIndex: 9999 }}
                onContextMenu={e => e.preventDefault()} onClick={e => e.stopPropagation()}>
                <div className="ctxm-title" aria-hidden="true">{app.name}</div>
                <div className="flex flex-col gap-1 px-[11px] mb-2.5">
                    <PerUserVolumeSlider label={t('Volume')} value={getAppVolume(app.id)} onChange={v => setAppVolume(app.id, v)} />
                </div>
                <div className="ctxm-sep" />
                <CheckRow icon={<VolumeX size={15} />} label={t('Mute')} checked={muted} onChange={v => setAppMuted(app.id, v)} />
                {app.install && (
                    <ActionRow icon={<Settings size={15} />} label={t('App Settings')}
                        onClick={() => { appInFront(); requestAppSettings({ serverId, installId: app.install!, tab: 'overview' }); onClose(); }} />
                )}
                {onServerMute && (
                    <>
                        <div className="ctxm-sep" />
                        <CheckRow mod icon={<MicOff size={15} />} label={t('Server Mute')} checked={serverMuted}
                            onChange={v => { onServerMute(app.id, v); onClose(); }} />
                    </>
                )}
                {onDisconnect && (
                    <>
                        <div className="ctxm-sep" />
                        <DisconnectRow displayName={app.name} onConfirm={() => { onDisconnect(app.id); onClose(); }} />
                    </>
                )}
                {app.install && (
                    <>
                        <div className="ctxm-sep" />
                        <ActionRow danger icon={<Flag size={15} />} label={t('Report App')}
                            onClick={() => { window.dispatchEvent(new Event('close-all-popovers')); appInFront(); openAppReport(app.install!, app.name); }} />
                    </>
                )}
            </div>
        </div>,
        view.document.body,
    );
};
