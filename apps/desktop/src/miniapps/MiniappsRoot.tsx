/**
 * Mounted once by Dashboard: ties the in-chat apps runtime to the signed-in session (the account the UI store is
 * keyed by, this device's ids for sealing, the card sender's credentials and local-append callback, how a card
 * button reaches its app channel) and draws the frame layer and the member's first-use consent sheet.
 */
import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { miniappsStore } from './store';
import { miniappsHost } from './host';
import { createNoticeInbox, type NoticeInbox, type NoticeShown } from './notify/notices';
import { startReminderClock } from './notify/reminders';
import { miniappsApi, appIconFeed } from './api';
import { setAppIconFeed } from './appIcons';
import { onAppOff, onNews, onNotice as onNoticePush } from './runtime/wsBus';
import { withdrawnText } from './ui/appErrText';
import { useToast } from '../contexts/ToastContext';
import { t } from '../i18n';
import { appMarks, refreshAppMarks } from './marks/store';
import { appInFront, lookingAt, verdict, type NoticeAbout } from './notify/looking';
import { hasRecentInput } from '../utils/inputRecency';
import { useMiniappsUsable } from './usable';
import { HandOverSheetHost } from './abilities/message/HandOverSheet';
import { dropPending } from './abilities/message/handover';
import { dropAsk } from './abilities/message/sheetState';
import { RuleSheetHost } from './abilities/scoped/RuleSheet';
import { dropRuleSheet } from './abilities/scoped/sheetState';
import { registerMiniappCardSender, type CardSenderSession } from './cards/sendCard';
import { openMiniapp, registerMiniappNavigator } from './cards/openMiniapp';
import { joinAndOpenRoom, roomInviteOf } from './cards/roomStore';
import { setStatusViewer } from './abilities/status/view';
import { setMiniappsIdentity, registerAppChannelKeyEnsurer } from './runtime/records';
import { MemberConsentHost } from './ui/consent';
import { HostConsentHost } from './ui/hostConsent';
import { AbilityAskHost } from './abilities/status/askHost';
import { AccountSheetHost } from './abilities/account/AccountSheet';
import { AppsErrorBoundary } from './ui/AppsErrorBoundary';
import { MiniappFrameLayer } from './FrameLayer';
import { FilesHost } from './abilities/files/FilesHost';
import { registerShelfEncoder, registerCallSoundHost, registerMediaSlot, type MediaSlotModule } from './runtime/extensions';
import { encodeForShelf } from './encode';
import { callSoundHost } from './callsound';
import { mentionsLinks, registerMentionsLinks, type MentionsLinks } from './mentions/host';
import { MentionPickerHost } from './mentions/MentionPicker';
import { EmojiChooserHost } from './emoji/EmojiChooser';
import { OneTableDialog } from './rooms/OneTableDialog';
import { InviteDialogHost } from './cards/InviteDialog';
import { ReportAppDialog } from './ui/ReportAppDialog';
import { JoinCallDialogHost } from './ui/JoinCallDialog';
import { SetupConfirmHost } from './verify/SetupConfirm';
import { dropConfirm } from './verify/confirmState';
import { currentSheet, dropSheet, subscribeSheet } from './automations/sheetState';
import { InboxSheetHost } from './inbox/InboxSheets';
import { currentManage, currentRisky, subscribeHelperAsks } from './abilities/helper/asks';
import { registerLiveValueSource } from './abilities/small/liveValue';
import { helperLiveSource } from './abilities/small/helperSource';
import { LinkDialogHost } from './abilities/links/LinkDialog';
import { createMediaSlot, MediaSlot, MEDIA_METHODS } from './media';

// The sheet behind `automations.edit` brings the whole automation builder, so it is loaded when an app first asks for it.
const AutomationSheetHost = React.lazy(() => import('./automations/AutomationSheet').then(m => ({ default: m.AutomationSheetHost })));
const AutomationSheetSlot: React.FC = () => {
    const open = useSyncExternalStore(subscribeSheet, currentSheet, currentSheet);
    return open ? <React.Suspense fallback={null}><AutomationSheetHost /></React.Suspense> : null;
};

// §37's two windows are listening from the start (a risky call with nobody to ask is a no); their code comes when first needed.
const HelperAsksHost = React.lazy(() => import('./ui/helper/HelperAsksHost').then(m => ({ default: m.HelperAsksHost })));
const HelperAsksSlot: React.FC<{ token: string | null }> = ({ token }) => {
    const risky = useSyncExternalStore(subscribeHelperAsks, currentRisky, currentRisky);
    const managing = useSyncExternalStore(subscribeHelperAsks, currentManage, currentManage);
    return risky || managing ? <React.Suspense fallback={null}><HelperAsksHost token={token} /></React.Suspense> : null;
};

/** How long a notice waits before it sounds, for word that another device of mine has the app open. */
const HOLD_MS = 1_500;
/** And how long such a word holds. */
const ELSEWHERE_MS = 8_000;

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
    // Turned off while it was in the small window: that window is gone, so one sentence says why (contract §11.5).
    const toast = useToast();
    useEffect(() => onAppOff(off => { if (off.inSmallWindow) toast.push({ kind: 'info', message: off.releaseId ? withdrawnText() : t('Cipherline turned this app off.') }); }), [toast]);
    // App notifications (contract §17.1): look when told to, on start and when the network comes back.
    const usable = useMiniappsUsable(token);
    const inbox = useRef<NoticeInbox | null>(null);
    const latest = useRef({ token, deviceId, onNotice, enabled: usable.enabled });
    useEffect(() => { latest.current = { token, deviceId, onNotice, enabled: usable.enabled }; });
    useEffect(() => {
        // Under Settings an app is still open but nobody sees it: its notices come through.
        const inSight = () => document.hasFocus() && !document.querySelector('.sd-root');
        const judge = (installId: string, n: NoticeAbout) => verdict(installId, appInFront(miniappsStore.get(), installId, inSight()), n);
        const raise = (n: NoticeShown) => latest.current.onNotice({
            ...n,
            open: () => {
                const payload = box.takeClick(n.channelId)?.payload ?? null;
                const invite = roomInviteOf(payload);
                const token = latest.current.token;
                if (invite && token) void joinAndOpenRoom({ token, installId: n.installId, serverId: n.serverId, ...invite });
                else openMiniapp(n.serverId, n.installId, payload);
            },
        });
        const box: NoticeInbox = createNoticeInbox({
            token: () => latest.current.token,
            host: miniappsHost,
            show: raise,
            judge,
            // Somebody really is here: say so with the read cursor, which my other devices hear about.
            lookedAt: channelId => {
                const token = latest.current.token;
                if (token && hasRecentInput()) void miniappsApi.readChannel(token, channelId, latest.current.deviceId).catch(() => { /* the next look reads it */ });
            },
            readElsewhere: channelId => appMarks.readElsewhereWithin(channelId, ELSEWHERE_MS),
            holdMs: HOLD_MS,
        });
        inbox.current = box;
        // Reminders this member asked an app for (`notify.mine`): this device's own clock, no server.
        const stopClock = userId ? startReminderClock({
            uid: userId,
            // My own reminder of what is on screen is not needed; `tag` names its place.
            watching: (installId, tag) => judge(installId, { about: tag }) === 'seen',
            ready: installId => latest.current.enabled && !!mentionsLinks()?.findApp?.(installId),
            off: async installId => {
                const token = latest.current.token;
                return !!token && (await miniappsApi.notifyPrefs(token)).prefs.some(p => p.install_id === installId && p.level === 'none');
            },
            show: ({ installId, serverId, channelId, appName, reminder }) => {
                box.onClick(channelId, { installId, serverId, payload: reminder.open === undefined ? null : JSON.stringify(reminder.open) });
                // On screen but the app cannot say what page it is on: shown, without a sound.
                const view = appInFront(miniappsStore.get(), installId, inSight());
                const quiet = view && !lookingAt(installId, view.sessionId) ? { quiet: true as const } : {};
                raise({ installId, serverId, channelId, appName, senderUserId: '', senderName: '', text: reminder.text, direct: true, ...quiet });
            },
        }) : null;
        const marks = () => { const token = latest.current.token; if (token && latest.current.enabled) void refreshAppMarks(token); };
        const offPush = onNoticePush(() => { void box.refresh(); marks(); });
        const offNews = onNews(p => appMarks.add(p));
        const online = () => { if (latest.current.enabled) { void box.refresh(true); marks(); } };
        window.addEventListener('online', online);
        // A click on the toast opens the app's channel (Dashboard); the app then gets what the notification carried.
        const offClick = window.electronAPI?.onNotificationClicked?.(conversation => {
            const click = box.takeClick(conversation);
            if (!click?.payload) return;
            const invite = roomInviteOf(click.payload);
            const token = latest.current.token;
            // A room invite (§19.4): join, then open the app there. A refusal leaves the member at the app's channel.
            if (invite) { if (token) void joinAndOpenRoom({ token, installId: click.installId, serverId: null, ...invite }); return; }
            miniappsStore.requestOpen(click.installId, null, click.payload);
        });
        return () => { inbox.current = null; stopClock?.(); appMarks.reset(); offNews(); offPush(); offClick?.(); window.removeEventListener('online', online); };
    }, [userId]);
    useEffect(() => { if (usable.enabled && deviceId) void inbox.current?.refresh(true); }, [usable.enabled, deviceId, userId]);
    // App pictures: the tiles ask through this (appIcons.ts).
    useEffect(() => { setAppIconFeed(usable.enabled && token ? appIconFeed(token) : null); }, [usable.enabled, token]);
    useEffect(() => { if (usable.enabled && token) void refreshAppMarks(token); else if (!usable.enabled) appMarks.reset(); }, [usable.enabled, token, userId]);

    // §42: live cards read a helper's state as this member. Signing out or switching account drops what was read.
    useEffect(() => {
        if (!userId) return;
        registerLiveValueSource(helperLiveSource({ token: () => latest.current.token, host: miniappsHost }));
        return () => registerLiveValueSource(null);
    }, [userId]);
    useEffect(() => { miniappsStore.setAccount(userId); }, [userId]);
    // Signing out takes the window Dashboard drew with it: nothing of it is left open behind.
    useEffect(() => () => miniappsStore.setAccount(null), []);
    // A sheet or question left open never survives a change of account.
    useEffect(() => () => { dropSheet(); dropConfirm(); dropAsk(); dropRuleSheet(); dropPending(); }, [userId]);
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
        setStatusViewer(token ?? null);
        return () => setStatusViewer(null);
    }, [token]);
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
            <AppsErrorBoundary quiet><FilesHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><LinkDialogHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><MemberConsentHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><HostConsentHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><AbilityAskHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><AccountSheetHost token={token} userId={userId} /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><MentionPickerHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><EmojiChooserHost token={token} /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><OneTableDialog token={token} /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><ReportAppDialog token={token} /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><InviteDialogHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><JoinCallDialogHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><SetupConfirmHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><AutomationSheetSlot /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><InboxSheetHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><HelperAsksSlot token={token} /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><HandOverSheetHost /></AppsErrorBoundary>
            <AppsErrorBoundary quiet><RuleSheetHost token={token} /></AppsErrorBoundary>
        </>
    );
};
