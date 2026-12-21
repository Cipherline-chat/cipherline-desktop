/**
 * Mounted once by Dashboard: ties the in-chat apps runtime to the signed-in session (the account the UI store is
 * keyed by, this device's ids for sealing, the card sender's credentials and local-append callback, how a card
 * button reaches its app channel) and draws the frame layer and the member's first-use consent sheet.
 */
import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { miniappsStore } from './store';
import { miniappsHost } from './host';
import { createNoticeInbox, type NoticeInbox, type NoticeShown } from './notify/notices';
import { onNotice as onNoticePush } from './runtime/wsBus';
import { useMiniappsUsable } from './usable';
import { registerMiniappCardSender, type CardSenderSession } from './cards/sendCard';
import { registerMiniappNavigator } from './cards/MiniappCardView';
import { setMiniappsIdentity, registerAppChannelKeyEnsurer } from './runtime/records';
import { MemberConsentHost } from './ui/consent';
import { AppsErrorBoundary } from './ui/AppsErrorBoundary';
import { MiniappFrameLayer } from './FrameLayer';
import { registerShelfEncoder, registerCallSoundHost, registerMediaSlot, type MediaSlotModule } from './runtime/extensions';
import { encodeForShelf } from './encode';
import { callSoundHost } from './callsound';
import { registerMentionsLinks, type MentionsLinks } from './mentions/host';
import { MentionPickerHost } from './mentions/MentionPicker';
import { PostCardDialogHost } from './cards/PostCardDialog';
import { SetupConfirmHost } from './verify/SetupConfirm';
import { dropConfirm } from './verify/confirmState';
import { currentSheet, dropSheet, subscribeSheet } from './automations/sheetState';
import { InboxSheetHost } from './inbox/InboxSheets';
import { createMediaSlot, MediaSlot, MEDIA_METHODS } from './media';

// The sheet behind `automations.edit` brings the whole automation builder, so it is loaded when an app first asks for it.
const AutomationSheetHost = React.lazy(() => import('./automations/AutomationSheet').then(m => ({ default: m.AutomationSheetHost })));
const AutomationSheetSlot: React.FC = () => {
    const open = useSyncExternalStore(subscribeSheet, currentSheet, currentSheet);
    return open ? <React.Suspense fallback={null}><AutomationSheetHost /></React.Suspense> : null;
};

export const MiniappsRoot: React.FC<{
    token: string | null;
    userId: string | null;
    deviceId: string | null;
    onSent: CardSenderSession['onSent'];
    /** Select the app channel of `installId` in `serverId`; false when that channel isn't loaded or visible. */
    openInstall: (serverId: string, installId: string) => boolean;
    /** The channel list and navigation behind mentions in app text (contract §9.6). */
    mentionLinks: MentionsLinks;
    /** Fetches or mints the key of an app channel this device holds none for (Dashboard's channel key bootstrap). */
    ensureChannelKey: (channelId: string) => Promise<void>;
    /** Raises an opened app notification the way messages are raised (mute, Do Not Disturb, preview setting). */
    onNotice: (n: NoticeShown) => void;
}> = ({ token, userId, deviceId, onSent, openInstall, mentionLinks, ensureChannelKey, onNotice }) => {
    // App notifications (contract §17.1): look when told to, on start and when the network comes back.
    const usable = useMiniappsUsable(token);
    const inbox = useRef<NoticeInbox | null>(null);
    const latest = useRef({ token, onNotice, enabled: usable.enabled });
    useEffect(() => { latest.current = { token, onNotice, enabled: usable.enabled }; });
    useEffect(() => {
        const box = createNoticeInbox({
            token: () => latest.current.token,
            host: miniappsHost,
            show: n => latest.current.onNotice(n),
            watching: installId => {
                const v = miniappsStore.get().views[installId];
                return !!v && v.hiddenSince === null && document.hasFocus();
            },
        });
        inbox.current = box;
        const offPush = onNoticePush(() => { void box.refresh(); });
        const online = () => { if (latest.current.enabled) void box.refresh(true); };
        window.addEventListener('online', online);
        // A click on the toast opens the app's channel (Dashboard); the app then gets what the notification carried.
        const offClick = window.electronAPI?.onNotificationClicked?.(conversation => {
            const click = box.takeClick(conversation);
            if (click?.payload) miniappsStore.requestOpen(click.installId, null, click.payload);
        });
        return () => { inbox.current = null; offPush(); offClick?.(); window.removeEventListener('online', online); };
    }, [userId]);
    useEffect(() => { if (usable.enabled && deviceId) void inbox.current?.refresh(true); }, [usable.enabled, deviceId, userId]);

    useEffect(() => { miniappsStore.setAccount(userId); }, [userId]);
    // A sheet or question left open never survives a change of account.
    useEffect(() => () => { dropSheet(); dropConfirm(); }, [userId]);
    // Seams owned by P7 (media slot) and P8 (shelf encoder, call sound); see runtime/extensions.ts.
    useEffect(() => {
        registerShelfEncoder(encodeForShelf as never);
        registerCallSoundHost(callSoundHost as never);
        registerMediaSlot({ create: createMediaSlot as never, Slot: MediaSlot as never, methods: MEDIA_METHODS } as MediaSlotModule);
        return () => { registerShelfEncoder(null); registerCallSoundHost(null); registerMediaSlot(null); };
    }, []);
    useEffect(() => {
        setMiniappsIdentity(userId && deviceId ? { userId, deviceId } : null);
        return () => setMiniappsIdentity(null);
    }, [userId, deviceId]);
    useEffect(() => {
        registerMiniappCardSender(token && userId && deviceId ? { token, userId, deviceId, onSent } : null);
        return () => registerMiniappCardSender(null);
    }, [token, userId, deviceId, onSent]);
    useEffect(() => {
        registerMiniappNavigator(openInstall);
        return () => registerMiniappNavigator(null);
    }, [openInstall]);
    useEffect(() => {
        registerAppChannelKeyEnsurer(ensureChannelKey);
        return () => registerAppChannelKeyEnsurer(null);
    }, [ensureChannelKey]);
    useEffect(() => {
        registerMentionsLinks(mentionLinks);
        return () => registerMentionsLinks(null);
    }, [mentionLinks]);
    return (
        <>
            <AppsErrorBoundary quiet><MiniappFrameLayer token={token} /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><MemberConsentHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><MentionPickerHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><PostCardDialogHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><SetupConfirmHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><AutomationSheetSlot /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><InboxSheetHost /></AppsErrorBoundary>
        </>
    );
};
