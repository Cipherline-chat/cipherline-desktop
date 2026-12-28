import { isOwnRelease } from '../host';
/**
 * The renderer host's answers to bridge requests (contract §6.3) for one open app view. The router (bridge/router.ts)
 * has already checked size, envelope, rate, capability, params and user activation before any of these run.
 *
 * `files.*` and `call.*` are in shelf.ts (P8's encoder and call-sound host plug in through runtime/extensions.ts).
 * `media.youtube.*` (P7 `media/`) comes in through `extraHandlers`.
 */
import { setFace } from './presence';
import { FACE_LABEL_TYPE } from './roomFaces';
import { joinMineWords } from '../mini/words';
import { canFloat } from '../mini/rules';
import { mediaSlotModule } from './extensions';
import { Miniapps } from '@cipherline/shared';
import { t } from '../../i18n';
import { LIMITS, MiniappError, type AppContext, type AppUserId, type HostEventName, type Layout, type MiniappManifest, type SessionInfo } from '../contract';
import { MiniappsApiError, type InstallMe, type miniappsApi as MiniappsApi } from '../api';
import type { MiniappsPlatformHost } from '../host';
import type { Handler } from '../bridge/router';
import { TokenBucket, wireBytes } from '../bridge/limits';
import { createRoomHandlers, type RoomRuntime } from './roomHandlers';
import { createMemberHandlers, type MemberRuntime } from './members';
import type { RoomInfo } from './rooms';
import type { HerePush } from './wsBus';
import { markCardDone } from '../cards/cardDone';
import { buildCardContent } from '../cards/cardModel';
import { sealHere, frameSessions, miniappsIdentity, readAll, rememberSelf, sealAndAppend, sealSnapshot, toAppUserIds, toUserIds, type RecordScope } from './records';
import { prefsGet, prefsSet } from './prefs';
import { createShelfHandlers } from './shelf';
import { createTopics, redactedMemory, type TopicPush } from './topics';
import { createInbox, type InboxPush } from './inbox';
import { createInboxDocs } from './inboxDocs';
import { peekRoster, refreshRoster, subscribeRoster } from '../../utils/serverRosterCache';
import { cancelSheetsOf, openInboxSheet } from '../inbox/sheetState';
import { createMemberGrants, type MemberGrants } from './grants';
import { saveFileFeature, saveFileHandlers } from './saveFile';
import { createEmojiHandlers, type EmojiHandlerDeps } from '../emoji/handlers';
import { closeEmojiPickerOf } from '../emoji/pickerState';
import { EventReader, HOST_TYPE_PREFIX, NOBODY, type OpenedEvent, type OpenResult, type SealedEvent } from '../sync/eventReader';
import { createMentionHandlers, type MentionsDeps } from '../mentions/host';
import { openMentionPicker } from '../mentions/pickerState';
import { mapApiErrors } from './apiErrors';
import { createVerifyHandlers } from '../verify/host';
import { confirmSetup } from '../verify/confirmState';
import { sendNews, sendNotice, type NotifyRequest } from '../notify/notices';
import { setLooking } from '../notify/looking';
import { setReminders, type OwnReminder } from '../notify/reminders';
import { createAutomationHandlers } from '../automations/host';
import { createSettingsTabHandlers, effectiveSettings, settingsTabFeatures, type AppSettingsTabName, type BridgeAccessView } from './settingsTab';
import { loadAccessView } from './accessView';
import { requestAppSettings } from '../ui/appSettingsRequest';
import { dropCardDialogOf, openCardDialog, type CardDialog } from '../cards/postDialogState';
import type { CardPage } from '../web/webController';
import { copyText as copyToClipboard } from '../../utils/clipboard';
import { createAbilities } from '../abilities/registry';
import type { AbilityPush } from '../abilities/types';

export interface ViewRef {
    installId: string; channelId: string; serverId: string; appId: string; releaseId: string; sessionId: string; layout: Layout;
}

export interface RuntimeDeps {
    view: ViewRef;
    manifest: MiniappManifest;
    me: InstallMe;
    settings: Record<string, boolean | number | string>;
    token: string;
    host: MiniappsPlatformHost;
    api: typeof MiniappsApi;
    locale: string;
    theme: () => AppContext['theme'];
    /** API clock offset in ms (server = local + offset). */
    serverOffsetMs: () => number;
    /** Display name for a member of this server, from the roster the member list already holds. */
    memberName: (userId: string) => string | null;
    /** Member ids of this server's roster the client already holds (for `members.list`). */
    rosterIds: () => string[];
    sendCard: (content: ReturnType<typeof buildCardContent>) => Promise<string>;
    newId: () => string;
    ui: {
        setTitle: (t: string) => void;
        toast: (t: string) => void;
        setBadge: (t: string | null) => void;
        requestFullscreen: () => void;
        exitFullscreen: () => void;
        /** `ui.mini` (§23): the app is worth keeping in sight, and what waits for the member. */
        setMini?: (on: boolean, need: 'turn' | 'again' | 'ready' | undefined) => void;
        /** `openPayload`: delivered once as the new frame's `open` event (contract §19.3). */
        openSession: (sessionId: string, openPayload?: string | null) => void;
    };
    now?: () => number;
    /** `state.load` answered up to this seq; live delivery continues after it. */
    onLoaded?: (headSeq: number) => void;
    /** The app said `app.ready` (the host stops showing its own "Opening …" a moment later). */
    onReady?: () => void;
    extraHandlers?: Record<string, Handler>;
    /** Tests swap the host picker (default: the dialog in mentions/MentionPicker). */
    pickMention?: MentionsDeps['pickFromHost'];
    /** Tests swap the "let this app email you" question (default: the host's consent sheet). */
    askEmail?: () => Promise<boolean>;
    /** Opens one sealed record (tests swap the platform crypto). */
    openRecord: (r: SealedEvent, kind?: 'event' | 'snapshot') => Promise<OpenResult>;
    /** §5.5: this frame is the app's own tab in App Settings (sent as `ctx.surface` to apps with `settings_page`). */
    surface?: 'settings';
    /** §5.5: App Settings on a tab. Default: the channel list opens it (ui/appSettingsRequest). */
    openAppSettings?: (tab: AppSettingsTabName, action?: string) => void;
    /** `ui.unsaved` (§5.5): only the settings page has something to guard. */
    setUnsaved?: (unsaved: boolean) => void;
    /** `ui.ownSettings` (§5.5): the settings page draws the declared settings itself. */
    ownSettings?: () => void;
    /** §9.5: the host's card dialog; resolves once it is open (tests swap it). */
    openCardDialog?: (d: CardDialog) => Promise<void>;
    /** §27: the web slot's picture of a listed page, for `chat.postCard` with `web_page`. */
    cardPage?: (url: string, within: string | undefined, dark: boolean) => Promise<CardPage | null>;
    /** §5.5 `access.get` (tests swap it). */
    loadAccess?: () => Promise<BridgeAccessView>;
    /** §9.5 `chat.copyLink` (tests swap it). */
    copyText?: (text: string) => Promise<boolean>;
    /** §21: opens the emoji picker over this frame. Absent = `ui.pickEmoji` is not offered. `owner` closes it with the view. */
    pickEmoji?: (owner: object, at?: Parameters<NonNullable<EmojiHandlerDeps['pick']>>[0]) => Promise<string | null>;
    /** Events the host sends on its own (`members.changed`, when a picture arrived late). */
    emit?: (ev: HostEventName, p: unknown) => void;
    /** The accepted friends the client already holds (pictures, contract §20.3). */
    friends?: () => ReadonlyArray<{ userId: string; avatarId: string | null }>;
    /** The avatar attachment the server roster holds for a member. */
    memberAvatar?: (userId: string) => string | null;
    /** Abilities (§31): whether the member pressed inside the frame a moment ago. */
    pressed?: () => boolean;
    /** A key the member set for this app went down. */
    press?: () => void;
    /** §42: the keyboard is in this frame (game controllers are passed on only then). */
    hasKeyboard?: () => boolean;
    /** Tests move to another session at once. */
    defer?: (fn: () => void) => void;
}

/** What `state.load` answers and `state.reset` carries (contract §6.3, §6.4). */
export interface LoadedState { snapshot?: { seq: number; state: unknown }; events: OpenedEvent[]; head_seq: number }

export interface HostHandlers {
    handlers: Record<string, Handler>;
    scope: () => RecordScope;
    session: () => SessionInfo;
    grants: MemberGrants;
    /** The one reader of this view: live delivery must use it too, or a repeat could slip in between. */
    reader: EventReader;
    loadState: () => Promise<LoadedState>;
    /** Rooms (contract §19); null for an app or a server without them. */
    rooms: RoomRuntime | null;
    /** `miniapp:here` → `session.here` with app user ids; null when this app is not told. */
    onHere: (p: HerePush) => Promise<Array<[HostEventName, unknown]>>;
    /** A topic or inbox push for this install → the events to send the frame (empty without the capability). */
    onTopicPush: (p: TopicPush) => Promise<Array<[HostEventName, unknown]>>;
    onInboxPush: (p: InboxPush) => Array<[HostEventName, unknown]>;
    /** §31: a server push for one of this app's abilities → the events to send the frame. */
    onAbilityPush: (p: AbilityPush) => Promise<Array<[HostEventName, unknown]>>;
    /** §31: `AppContext.features` as it stands now, when an ability went off or came back (only after `app.ready`). */
    features: () => string[];
    /** The view is closing: any sheet it opened goes with it. */
    dispose: () => void;
}

/** The shared session is the install itself (contract §7.6). */
export function sharedSession(installId: string, me: AppUserId): SessionInfo {
    return { id: installId, mode: 'shared', players: [], spectators: true, created_by: me };
}

/** Payload keys starting with `$` are Cipherline's own (a room invite); an app may not send them (contract §19.4). */
function refuseHostKeys(payload: unknown): void {
    if (Miniapps.usesHostKey(payload)) throw new MiniappError('MINIAPP_BAD_REQUEST', 'keys starting with $ belong to Cipherline');
}

export function createHostHandlers(d: RuntimeDeps): HostHandlers {
    const now = d.now ?? (() => Date.now());
    const events = new TokenBucket(LIMITS.eventRatePerSec, LIMITS.eventBurst, now());
    // The frame is keyed by session (FrameLayer), so a frame lives in exactly one session for its whole life.
    let session: SessionInfo = sharedSession(d.view.installId, d.me.app_user_id);
    const scope = (): RecordScope => ({ token: d.token, host: d.host, installId: d.view.installId, channelId: d.view.channelId, sessionId: d.view.sessionId, self: d.me.app_user_id });
    const self = miniappsIdentity();
    if (self) rememberSelf(d.view.installId, self.userId, d.me.app_user_id);
    const owner = {};
    let gone = false;
    // Making an invite reads the room first: the app may have closed by then, and a dialog for it would have nobody to close it.
    const openCard = async (x: CardDialog): Promise<void> => {
        if (gone) throw new MiniappError('MINIAPP_INTERNAL', 'the app has closed');
        await (d.openCardDialog ?? openCardDialog)(x);
    };
    // §19: announced only to an app that has rooms, on a server that can keep them.
    const rooms = Miniapps.hasRooms(d.manifest) && d.me.rooms === true
        ? createRoomHandlers({
            view: d.view, manifest: d.manifest, me: d.me, token: d.token, api: d.api, scope, newId: d.newId, owner,
            toast: (x) => d.ui.toast(x), openSession: (sid, payload) => d.ui.openSession(sid, payload), openCardDialog: openCard,
            settingsSurface: d.surface === 'settings', ...(d.defer ? { defer: d.defer } : {}),
        })
        : null;
    let room: RoomInfo | null = null;
    const resolveSession = async () => {
        room = null;
        if (d.view.sessionId === d.view.installId) return;
        const { sessions } = await d.api.sessions(d.token, d.view.installId);
        const [s] = await frameSessions(d.token, d.view.installId, sessions.filter(x => x.session_id === d.view.sessionId), d.me.app_user_id);
        if (s) { session = s; return; }
        // A room is not in that list (§19.2).
        if (!rooms) throw new MiniappError('MINIAPP_NOT_FOUND', 'this session has ended');
        ({ session, room } = await rooms.resolve());
    };
    // Every member's actions (contract §5.2): the API's member table, cached; own actions only until it serves one.
    const grants = createMemberGrants({
        load: (users) => (users ? d.api.memberGrants(d.token, d.view.installId, users) : d.api.memberGrants(d.token, d.view.installId)),
        toUserIds: ids => toUserIds(d.token, d.view.installId, ids),
        toAppUserIds: ids => toAppUserIds(d.token, d.view.installId, ids),
        own: { appUserId: d.me.app_user_id, userId: () => miniappsIdentity()?.userId ?? null, actions: () => d.me.actions },
    });
    const uid = () => {
        const id = miniappsIdentity();
        if (!id) throw new MiniappError('MINIAPP_INTERNAL', 'not signed in');
        return id.userId;
    };

    const reader = new EventReader(r => d.openRecord(r));
    /** The newest point a saved state covers, as far as this view knows, and the last point this view tried to save. */
    let savedSeq = 0, triedSeq = 0;

    /** Newest snapshot (if it opens), then every event after it, one per number (M5: only what verifies is shown as it is). */
    const readState = async (): Promise<LoadedState> => {
        const { snapshot: row } = await d.api.snapshot(d.token, d.view.sessionId);
        let snapshot: LoadedState['snapshot'];
        if (row) {
            const author = (await toAppUserIds(d.token, d.view.installId, [row.author_user_id])).get(row.author_user_id) ?? null;
            const rec: SealedEvent = { seq: row.upto_seq, author, sealed: row };
            const o = await d.openRecord(rec, 'snapshot');
            // Its author is not shown to the app, so one this install no longer knows does not spoil it: the signature was checked.
            if (o.ok) snapshot = { seq: row.upto_seq, state: o.body };
            else if (!o.ok && o.reason === 'no_key') reader.locked = { rec, kind: 'snapshot' };
        }
        const all = await readAll(scope(), snapshot?.seq ?? 0);
        const first = all.records[0]?.seq ?? all.head_seq + 1;
        if (!snapshot && first > 1) {
            // The log starts later. With a saved state we cannot read, the entries it stood for are gone: half a state would be a wrong one.
            if (row) throw reader.locked ? new MiniappError('MINIAPP_OFFLINE', 'this channel\'s key has not arrived yet') : new MiniappError('MINIAPP_INTERNAL', 'this app\'s saved state can not be read on this device');
            // Without one the app was cleared: it starts fresh, at the number the log goes on from.
            snapshot = { seq: first - 1, state: { sv: 1 } };
        }
        savedSeq = snapshot?.seq ?? 0;
        const events: OpenedEvent[] = [];
        for (const r of all.records) events.push(await reader.read(r));
        d.onLoaded?.(all.head_seq);
        return { ...(snapshot ? { snapshot } : {}), events, head_seq: all.head_seq };
    };

    const loadState = async (): Promise<LoadedState> => {
        const failed = reader.restart();
        try { return await readState(); } catch (e) { failed(); throw e; }
    };

    // Topics and the private inbox (contract §16). Both exist only with their capability; the router also checks it.
    const topics = d.manifest.capabilities.includes('topics')
        ? createTopics({ scope, manifest: d.manifest, takeEvent: () => events.take(now()), redacted: redactedMemory(self?.userId ?? '', d.view.installId) })
        : null;
    const inbox = d.manifest.capabilities.includes('inbox')
        ? createInbox({ firstParty: () => isOwnRelease(d.view.releaseId),
            scope, manifest: d.manifest, me: d.me, memberName: d.memberName, newId: d.newId,
            sheet: (s) => openInboxSheet(s, owner),
            serverNow: () => now() + d.serverOffsetMs(),
        })
        : null;
    // §26: forms only some people may see. Same capability; the sheet is the host's, with the server's roles and members.
    const inboxDocs = inbox
        ? createInboxDocs({
            scope, manifest: d.manifest, me: d.me, serverId: d.view.serverId, token: d.token, newId: d.newId,
            roles: () => [...(peekRoster(d.view.serverId)?.roles ?? [])],
            loadRoster: () => refreshRoster(d.view.serverId, d.token),
            sheet: (s) => openInboxSheet(s, owner),
        })
        : null;
    // Somebody who loses a role must not keep reading a form that was for it: tell the app to ask again. ('f0' is no form.)
    let rolesWas: string | undefined;
    const offRoles = inboxDocs
        ? subscribeRoster(() => {
            const now = peekRoster(d.view.serverId)?.members.find((m) => m.user_id === self?.userId)?.role_ids.join();
            if (now === undefined) return;
            if (rolesWas !== undefined && now !== rolesWas) d.emit?.('inbox.changed', { box: 'f0', ids: [], what: 'config' });
            rolesWas = now;
        })
        : null;

    // Names and pictures (§20.3).
    const members: MemberRuntime = createMemberHandlers({
        installId: d.view.installId, token: d.token, memberName: d.memberName, rosterIds: d.rosterIds,
        ...(d.memberAvatar ? { memberAvatar: d.memberAvatar } : {}),
        ...(d.friends ? { friends: d.friends } : {}),
        changed: (ids) => d.emit?.('members.changed', { ids }),
    });

    const abilities = createAbilities({
        view: d.view, manifest: d.manifest, me: d.me, token: d.token, host: d.host, api: d.api, ui: d.ui, newId: d.newId, owner, scope,
        ...(d.surface ? { surface: d.surface } : {}),
        emit: (ev, p) => d.emit?.(ev, p), pressed: () => d.pressed?.() ?? false,
        press: () => d.press?.(),
        ...(d.hasKeyboard ? { hasKeyboard: d.hasKeyboard } : {}),
    });
    // What this frame may rely on. A function, because an ability can be switched off while the app is open (§31).
    const features = (): string[] => [...Miniapps.SESSION_FEATURES, ...(d.manifest.capabilities.includes('members.names') ? ['members.list'] : []),
        // The inbox only where this device can make and hold the keys; without it an app says answers are not possible here.
        ...Miniapps.ANNOUNCED_CAPABILITIES.filter(c => d.manifest.capabilities.includes(c) && (c !== 'inbox' || !!d.host.inbox)),
        ...(d.manifest.capabilities.includes('inbox') && d.host.inbox ? ['inbox.labels', Miniapps.INBOX_DOC_FEATURE] : []),
        ...(d.manifest.capabilities.includes('email') ? [Miniapps.EMAIL_WHY_FEATURE] : []),
        ...(d.manifest.capabilities.includes('notify') ? [...Miniapps.OWN_NOTICE_METHODS, ...Miniapps.NEWS_METHODS] : []),
        ...(d.manifest.capabilities.includes('chat.post_card') ? [Miniapps.CARD_DATA_FEATURE] : []),
        ...saveFileFeature(), ...settingsTabFeatures(d.manifest, d.surface),
        // §21
        ...Miniapps.EMOJI_METHODS.filter(f => f !== 'ui.pickEmoji' || !!d.pickEmoji), Miniapps.EMOJI_TEXT_FEATURE,
        ...(d.surface === 'settings' || !canFloat(d.me) ? [] : Miniapps.MINI_METHODS),
        // Told when the member switches full view / side panel.
        ...(d.manifest.layouts?.includes('center') && d.manifest.layouts.includes('right_panel') && d.surface !== 'settings' ? ['layout.changed'] : []),
        // §24: only where this build can draw a player at all.
        ...(d.manifest.capabilities.includes('media.youtube') && mediaSlotModule() ? [...Miniapps.YOUTUBE_METHODS, Miniapps.MEDIA_PROVIDERS_FEATURE, Miniapps.MEDIA_CUE_FEATURE] : []),
        // §27, only where this device has a web slot.
        ...(d.manifest.capabilities.includes('web.page') && d.host.web ? Miniapps.WEB_FEATURES.filter(f => f !== 'web.cardPicture' || d.manifest.capabilities.includes('chat.post_card')) : []),
        // §19, §20: `rooms` and `session.here` only with rooms; `members.look` wherever names are given.
        ...Miniapps.ROOM_FEATURES.filter(f => (f === 'members.look' ? d.manifest.capabilities.includes('members.names') : !!rooms)),
        ...(rooms && d.me.rooms_keep === true ? Miniapps.ROOM_KEEP_FEATURES : []),
        ...(rooms && d.surface !== 'settings' ? Miniapps.ROOM_LIVE_METHODS : []),
        ...(d.me.faces === true && d.surface !== 'settings' ? Miniapps.FACE_METHODS : []),
        ...abilities.features()];
    // Never "ok" for what would not happen (§12): say so, with why.
    const nothing = (m: string, why: string, reason: Miniapps.RefusalReason) => new MiniappError('MINIAPP_UNSUPPORTED', `${m} does nothing here: ${why}`, reason);
    const onPage = (m: string) => { if (d.surface === 'settings') throw nothing(m, 'not from the settings page', 'not_here'); };
    const handlers: Record<string, Handler> = {
        'app.ready': async () => {
            d.onReady?.();
            await resolveSession();
            const ctx: AppContext = {
                app: { id: d.manifest.id, version: d.manifest.version, release_id: d.view.releaseId },
                install_id: d.view.installId,
                session,
                // §5.5: only apps that declare their own settings page know these two fields (older ones check strictly).
                me: { id: d.me.app_user_id, actions: [...d.me.actions], ...(d.manifest.settings_page ? { can_manage: d.me.can_manage === true } : {}) },
                ...(d.manifest.settings_page && d.surface === 'settings' ? { surface: 'settings' as const } : {}),
                platform: 'desktop',
                layout: d.view.layout,
                locale: d.locale,
                theme: d.theme(),
                limits: { event_bytes: LIMITS.eventPlainBytes, snapshot_bytes: LIMITS.snapshotBytes, file_bytes: d.manifest.files?.max_bytes ?? 0 },
                features: features(),
                ...(room ? { room } : {}),
            };
            return ctx;
        },
        'prefs.get': async () => ({ value: prefsGet(uid(), d.view.installId) }),
        'prefs.set': async p => {
            if (wireBytes(p.value) > LIMITS.prefsBytes) throw new MiniappError('MINIAPP_TOO_LARGE', 'prefs are limited to 16 KB');
            prefsSet(uid(), d.view.installId, p.value);
        },
        'settings.get': async () => ({ values: effectiveSettings(d.manifest, d.settings) }),
        ...members.handlers,
        'members.actions': async p => {
            const ids = p.ids as AppUserId[];
            // Every asked member's current actions from the API's member table; an unknown id gets none (fails closed).
            const rows = await grants.actionsFor(ids.filter(id => id !== NOBODY));
            return ids.includes(NOBODY) ? [...rows, { id: NOBODY, actions: [] }] : rows;
        },
        'session.list': async p => {
            const { sessions } = await d.api.sessions(d.token, d.view.installId);
            return frameSessions(d.token, d.view.installId, sessions, d.me.app_user_id, p?.heads === true);
        },
        'session.create': async p => {
            if (!d.manifest.sessions.private) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'this app has no private sessions', 'no_capability');
            const players = p.players as AppUserId[];
            const { min, max } = d.manifest.sessions.private;
            const all = players.includes(d.me.app_user_id) ? players : [d.me.app_user_id, ...players];
            if (all.length < min || all.length > max) throw new MiniappError('MINIAPP_BAD_REQUEST', `needs ${min}-${max} players`);
            const map = await toUserIds(d.token, d.view.installId, all);
            if (map.size !== all.length) throw new MiniappError('MINIAPP_NOT_FOUND', 'a player is not in this channel');
            const spectators = p.spectators === true;
            const s = await d.api.createSession(d.token, d.view.installId, { players: all.map(a => map.get(a)!), spectators });
            const [info] = await frameSessions(d.token, d.view.installId, [s], d.me.app_user_id);
            if (!info) throw new MiniappError('MINIAPP_INTERNAL', 'session created but not readable');
            return info;
        },
        'session.open': async p => {
            // Only a session this member may see (the API's list is already filtered): never switch the frame to a ghost.
            const { sessions } = await d.api.sessions(d.token, d.view.installId);
            if (!sessions.some(x => x.session_id === p.session_id)) throw new MiniappError('MINIAPP_NOT_FOUND', 'no such session');
            onPage('session.open');
            d.ui.openSession(p.session_id as string);
        },
        'session.leave': async p => { await d.api.leaveSession(d.token, p.session_id as string); },
        'session.invite': async p => {
            const { sessions } = await d.api.sessions(d.token, d.view.installId);
            if (!sessions.some(x => x.session_id === p.session_id)) throw new MiniappError('MINIAPP_NOT_FOUND', 'no such session');
            // The host writes this card itself (the app only names the session), so its words are ours.
            const content = buildCardContent({
                clientMsgId: d.newId(), installId: d.view.installId, appId: d.manifest.id, sessionId: p.session_id as string,
                title: joinMineWords(d.manifest.id, d.manifest.name), body: '', button: { label: t('Join'), payload: '{}' },
            });
            // Owner 2026-12-20: the member picks where the invite goes, the channel they are in first. Posting it
            // straight into the app's own chat put it where nobody looks.
            const { client_msg_id: _cid, ...card } = content;
            void _cid;
            await openCard({ serverId: d.view.serverId, appChannelId: d.view.channelId, appName: d.manifest.name, card, link: null, owner });
        },
        'chat.postCard': async p => {
            const b = p.button as { label: string; payload: unknown };
            refuseHostKeys(b.payload);
            const data = p.data === undefined ? null : Miniapps.readCardData(p.data);
            if (p.data !== undefined && !data) throw new MiniappError('MINIAPP_BAD_REQUEST', 'card data is not one of the shapes Cipherline draws');
            const content = buildCardContent({
                ...(data ? { data } : {}),
                clientMsgId: d.newId(), installId: d.view.installId, appId: d.manifest.id,
                ...(session.mode === 'private' ? { sessionId: session.id } : {}),
                title: p.title as string, body: p.body as string, button: { label: b.label, payload: JSON.stringify(b.payload) },
                ...(typeof p.image_file_id === 'string' ? { image: p.image_file_id } : {}),
                ...(p.live && features().includes('card.live') ? { live: p.live as { helper?: string; name: string } } : {}),
            });
            // §9.5 (2026-12-15): the member picks where it goes (or copies a link) in Cipherline's own dialog. Answered as
            // soon as the dialog is open; the app is never told what the member picked.
            const { client_msg_id: _id, ...card } = content;
            void _id;
            // A link carries no session, so a private game's card is not offered as one.
            let link: string | null = null;
            if (!card.session_id) { try { link = Miniapps.buildAppLink(d.view.installId, card.title, b.payload); } catch { link = null; } }
            // §27: only an app that may show websites can have one pictured. The app is told nothing about the picture.
            const about = p.web_page as { url: string; within?: string; dark?: boolean } | undefined;
            if (about && !d.me.capabilities.includes('web.page')) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'capability not granted', 'no_capability');
            const page = about ? await d.cardPage?.(about.url, about.within, about.dark === true) ?? null : null;
            await openCard({ serverId: d.view.serverId, appChannelId: d.view.channelId, appName: d.manifest.name, card, link, owner, ...(page ? { page } : {}) });
        },
        'chat.cardDone': async p => { markCardDone(uid(), d.view.installId, p.day as number, p.lang as string); },
        'state.load': loadState,
        'state.append': async p => {
            if (!events.take(now())) throw new MiniappError('MINIAPP_RATE_LIMITED', 'too many events');
            if (wireBytes({ type: p.type, body: p.body }) > LIMITS.eventPlainBytes) throw new MiniappError('MINIAPP_TOO_LARGE', 'events are limited to 16 KB');
            if ((p.type as string).startsWith(HOST_TYPE_PREFIX)) throw new MiniappError('MINIAPP_BAD_REQUEST', `event types starting with ${HOST_TYPE_PREFIX} belong to Cipherline`);
            const rules = p.rules as string[] | undefined;
            if (rules && !d.manifest.capabilities.includes('access.scoped')) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'missing capability access.scoped', 'no_capability');
            return { seq: await sealAndAppend(scope(), p.type as string, p.body, p.client_event_id as string, rules) };
        },
        'state.snapshot': async p => {
            if (wireBytes(p.state) > LIMITS.snapshotBytes) throw new MiniappError('MINIAPP_TOO_LARGE', 'snapshots are limited to 1 MB');
            const upto = p.upto_seq as number;
            // A second snapshot for a point this view already saved is ignored by design (contract §7.4), not refused as too early.
            if (savedSeq && upto === savedSeq) return;
            // Others start from this state without seeing the entries behind it, so a view that could not read everything does not write one
            // (never while a key is missing; when an author is gone, only once nobody else has for a long time). The server holds everyone who
            // does not manage the app to that same long time; not asking before saves them the upload.
            const late = upto - savedSeq >= LIMITS.snapshotEventsLate || reader.bytes >= LIMITS.snapshotBytesLate;
            const soon = d.me.can_manage && session.mode === 'shared' && !reader.incomplete;
            if (reader.locked || !(soon || late) || (triedSeq && upto < triedSeq + LIMITS.snapshotEvents)) throw new MiniappError('MINIAPP_BAD_REQUEST', 'too early for a snapshot');
            triedSeq = upto;
            try { await sealSnapshot(scope(), upto, p.state, d.newId()); } catch (e) {
                // The first snapshot for a point wins and later ones are ignored by design (contract §7.4): losing the race is not an error.
                if (!(e instanceof MiniappsApiError && e.code === 'MINIAPP_SNAPSHOT_EXISTS')) throw e;
            }
            savedSeq = upto;
        },
        'notify.send': async p => {
            refuseHostKeys(p.open);
            // §21: a notification holds no picture, and not every reader of it knows the token: it says :name:.
            await sendNotice(scope(), { ...(p as unknown as NotifyRequest), text: Miniapps.plainEmojiText(p.text as string) });
        },
        'notify.looking': async p => {
            setLooking(d.view.installId, scope().sessionId, p.about as string[]);
        },
        'notify.news': async p => {
            await sendNews(scope(), p.to as string[] | undefined, p.box as string | undefined);
        },
        'notify.mine': async p => {
            const uid = miniappsIdentity()?.userId;
            if (!uid) throw new MiniappError('MINIAPP_UNSUPPORTED', 'reminders are not available', 'not_here');
            const list = p.list as OwnReminder[];
            for (const r of list) refuseHostKeys(r.open);
            // The app counts in the server's time, this device's clock shows them.
            const off = Math.round(d.serverOffsetMs());
            setReminders(uid, d.view.installId, { serverId: d.view.serverId, channelId: d.view.channelId, appName: d.manifest.name },
                list.map(r => ({ ...r, text: Miniapps.sanitizeOutbound(r.text), at: r.at - off, until: r.until - off })));
        },
        'email.status': async p => {
            const { why_not, ...s } = await d.api.emailStatus(d.token, d.view.installId, typeof p.box === 'string' ? p.box : undefined);
            return p.why === true && why_not && !s.available ? { ...s, why_not } : s;
        },
        'email.set': async p => {
            // Turning it on is the member's own yes, asked by Cipherline the first time; turning it off needs no question.
            const ask = d.askEmail ?? (async () => (await import('../ui/consent')).requestMemberConsent(d.view.installId, d.manifest.id, d.manifest.name, 'email'));
            if (p.on === true && !(await ask())) {
                const s = await d.api.emailStatus(d.token, d.view.installId);
                return { on: s.on, confirmed: s.confirmed };
            }
            return d.api.setEmail(d.token, d.view.installId, p.on === true);
        },
        'time.now': async () => ({ server_ms: Math.round(now() + d.serverOffsetMs()) }),
        'ui.setTitle': async p => { onPage('ui.setTitle'); d.ui.setTitle(p.title as string); },
        'ui.toast': async p => { d.ui.toast(p.message as string); },
        'ui.setBadge': async p => { onPage('ui.setBadge'); d.ui.setBadge(typeof p.count === 'number' && p.count > 0 ? String(p.count) : null); },
        'ui.requestFullscreen': async () => { onPage('ui.requestFullscreen'); d.ui.requestFullscreen(); },
        'ui.exitFullscreen': async () => { d.ui.exitFullscreen(); },
        'ui.mini': async p => {
            onPage('ui.mini');
            if (!canFloat(d.me)) throw nothing('ui.mini', 'an app that shows websites cannot float', 'not_here');
            d.ui.setMini?.(p.on === true, p.need as 'turn' | 'again' | 'ready' | undefined);
        },
        // §22: only for the shared session (a room shows its people by itself). The label is sealed like any record.
        'faces.set': async p => {
            if (d.surface === 'settings' || d.view.sessionId !== d.view.installId) throw new MiniappError('MINIAPP_BAD_REQUEST', 'faces.set is for the shared session');
            if (d.me.faces !== true) throw nothing('faces.set', 'this server shows no pictures beside apps yet', 'old_version');
            if (p.on !== true) { setFace(d.view.installId, d.view.sessionId, null); return {}; }
            const text = typeof p.label === 'string' ? Miniapps.plainEmojiText(p.label).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 60) : '';
            setFace(d.view.installId, d.view.sessionId, text ? { label: await sealHere(scope(), 'event', FACE_LABEL_TYPE, { text }, d.newId()) } : {});
            return {};
        },
        ...saveFileHandlers({ releaseId: d.view.releaseId, installId: d.view.installId, appName: d.manifest.name }),
        ...createEmojiHandlers({ serverId: d.view.serverId, token: d.token, now, ...(d.pickEmoji ? { pick: (at) => d.pickEmoji!(owner, at) } : {}) }),
        ...(d.manifest.capabilities.includes('mentions') ? createMentionHandlers({
            serverId: d.view.serverId,
            toUserIds: ids => toUserIds(d.token, d.view.installId, ids),
            toAppUserIds: ids => toAppUserIds(d.token, d.view.installId, ids),
            memberName: d.memberName,
            rosterIds: d.rosterIds,
            pickFromHost: d.pickMention ?? openMentionPicker(d.manifest.name),
        }) : {}),
        ...(d.manifest.capabilities.includes('verify') ? createVerifyHandlers({ token: d.token, installId: d.view.installId, confirm: confirmSetup(d.view.installId, d.manifest.name) }) : {}),
        ...(d.manifest.capabilities.includes('automations') ? createAutomationHandlers({
            serverId: d.view.serverId, installId: d.view.installId, appName: d.manifest.name, token: d.token,
            userId: () => miniappsIdentity()?.userId ?? null,
        }) : {}),
        ...createShelfHandlers({ scope, serverId: d.view.serverId, manifest: d.manifest, me: d.me, own: () => isOwnRelease(d.view.releaseId), ...(d.host.shelf ? { cache: d.host.shelf } : {}) }),
        ...topics?.handlers,
        ...inbox?.handlers,
        ...inboxDocs?.handlers,
        ...rooms?.handlers,
        ...createSettingsTabHandlers({
            installId: d.view.installId, serverId: d.view.serverId, manifest: d.manifest, me: d.me, token: d.token, api: d.api,
            settings: () => d.settings,
            setUnsaved: d.setUnsaved,
            ownSettings: d.ownSettings,
            openAppSettings: d.openAppSettings ?? ((tab, action) => requestAppSettings({ serverId: d.view.serverId, installId: d.view.installId, tab, ...(action ? { action } : {}) })),
            loadAccess: d.loadAccess ?? (() => loadAccessView({
                token: d.token, serverId: d.view.serverId, installId: d.view.installId, appName: d.manifest.name, declared: d.manifest.actions,
                toAppUserIds: ids => toAppUserIds(d.token, d.view.installId, ids), memberName: d.memberName,
            })),
            copyText: d.copyText ?? copyToClipboard,
            notice: () => d.ui.toast(t('Link copied. Paste it in any chat: people who can use {app} can open it.', { app: d.manifest.name })),
        }),
        // §32-§42: one folder per ability under `abilities/`.
        ...abilities.handlers,
        ...d.extraHandlers,
    };

    return {
        handlers: mapApiErrors(handlers), scope, session: () => session, grants, reader, loadState, rooms,
        onHere: async (p) => {
            if (!rooms || p.install_id !== d.view.installId || p.session_id !== d.view.sessionId) return [];
            const map = await toAppUserIds(d.token, d.view.installId, p.users);
            const users = p.users.map(u => map.get(u)).filter((x): x is AppUserId => !!x).slice(0, Miniapps.MiniappLimits.HERE_USERS_MAX);
            const since = p.empty_since === undefined ? {} : { empty_since_ms: p.empty_since === null ? null : Date.parse(p.empty_since) || null };
            return [['session.here', { users, count: p.count, ...since }]];
        },
        onTopicPush: async (p) => (topics ? topics.onPush(p) : []),
        onInboxPush: (p) => (inbox ? inbox.onPush(p) : []),
        onAbilityPush: (p) => abilities.onPush(p),
        features,
        dispose: () => { gone = true; abilities.dispose(); offRoles?.(); cancelSheetsOf(owner); dropCardDialogOf(owner); closeEmojiPickerOf(owner); },
    };
}
