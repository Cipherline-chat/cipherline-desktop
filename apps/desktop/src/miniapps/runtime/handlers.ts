/**
 * The renderer host's answers to bridge requests (contract §6.3) for one open app view. The router (bridge/router.ts)
 * has already checked size, envelope, rate, capability, params and user activation before any of these run.
 *
 * `files.*` and `call.*` are in shelf.ts (P8's encoder and call-sound host plug in through runtime/extensions.ts).
 * `media.youtube.*` (P7 `media/`) comes in through `extraHandlers`.
 */
import { Miniapps } from '@cipherline/shared';
import { t } from '../../i18n';
import { LIMITS, MiniappError, type AppContext, type AppUserId, type HostEventName, type Layout, type MiniappManifest, type SessionInfo } from '../contract';
import { MiniappsApiError, type InstallMe, type miniappsApi as MiniappsApi } from '../api';
import type { MiniappsPlatformHost } from '../host';
import type { Handler } from '../bridge/router';
import { TokenBucket, wireBytes } from '../bridge/limits';
import { buildCardContent } from '../cards/cardModel';
import { frameSessions, miniappsIdentity, readAll, rememberSelf, sealAndAppend, sealSnapshot, toAppUserIds, toUserIds, type RecordScope } from './records';
import { prefsGet, prefsSet } from './prefs';
import { createShelfHandlers } from './shelf';
import { createTopics, redactedMemory, type TopicPush } from './topics';
import { createInbox, type InboxPush } from './inbox';
import { cancelSheetsOf, openInboxSheet } from '../inbox/sheetState';
import { createMemberGrants, type MemberGrants } from './grants';
import { saveFileFeature, saveFileHandlers } from './saveFile';
import { EventReader, HOST_TYPE_PREFIX, NOBODY, type OpenedEvent, type OpenResult, type SealedEvent } from '../sync/eventReader';
import { createMentionHandlers, type MentionsDeps } from '../mentions/host';
import { openMentionPicker } from '../mentions/pickerState';
import { mapApiErrors } from './apiErrors';
import { createVerifyHandlers } from '../verify/host';
import { confirmSetup } from '../verify/confirmState';
import { sendNotice, type NotifyRequest } from '../notify/notices';
import { createAutomationHandlers } from '../automations/host';
import { createSettingsTabHandlers, settingsTabFeatures, type AppSettingsTabName, type BridgeAccessView } from './settingsTab';
import { loadAccessView } from './accessView';
import { requestAppSettings } from '../ui/appSettingsRequest';
import { dropCardDialogOf, openCardDialog, type CardDialog } from '../cards/postDialogState';
import { copyText as copyToClipboard } from '../../utils/clipboard';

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
        openSession: (sessionId: string) => void;
    };
    now?: () => number;
    /** `state.load` answered up to this seq; live delivery continues after it. */
    onLoaded?: (headSeq: number) => void;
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
    /** §9.5: the host's card dialog; resolves once it is open (tests swap it). */
    openCardDialog?: (d: CardDialog) => Promise<void>;
    /** §5.5 `access.get` (tests swap it). */
    loadAccess?: () => Promise<BridgeAccessView>;
    /** §9.5 `chat.copyLink` (tests swap it). */
    copyText?: (text: string) => Promise<boolean>;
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
    /** A topic or inbox push for this install → the events to send the frame (empty without the capability). */
    onTopicPush: (p: TopicPush) => Promise<Array<[HostEventName, unknown]>>;
    onInboxPush: (p: InboxPush) => Array<[HostEventName, unknown]>;
    /** The view is closing: any sheet it opened goes with it. */
    dispose: () => void;
}

/** The shared session is the install itself (contract §7.6). */
export function sharedSession(installId: string, me: AppUserId): SessionInfo {
    return { id: installId, mode: 'shared', players: [], spectators: true, created_by: me };
}

export function createHostHandlers(d: RuntimeDeps): HostHandlers {
    const now = d.now ?? (() => Date.now());
    const events = new TokenBucket(LIMITS.eventRatePerSec, LIMITS.eventBurst, now());
    // The frame is keyed by session (FrameLayer), so a frame lives in exactly one session for its whole life.
    let session: SessionInfo = sharedSession(d.view.installId, d.me.app_user_id);
    const scope = (): RecordScope => ({ token: d.token, host: d.host, installId: d.view.installId, channelId: d.view.channelId, sessionId: d.view.sessionId, self: d.me.app_user_id });
    const self = miniappsIdentity();
    if (self) rememberSelf(d.view.installId, self.userId, d.me.app_user_id);
    const resolveSession = async () => {
        if (d.view.sessionId === d.view.installId) return;
        const { sessions } = await d.api.sessions(d.token, d.view.installId);
        const [s] = await frameSessions(d.token, d.view.installId, sessions.filter(x => x.session_id === d.view.sessionId), d.me.app_user_id);
        if (!s) throw new MiniappError('MINIAPP_NOT_FOUND', 'this session has ended');
        session = s;
    };
    // Every member's actions (contract §5.2): the API's member table, cached; own actions only until it serves one.
    const grants = createMemberGrants({
        load: () => d.api.memberGrants(d.token, d.view.installId),
        toUserIds: ids => toUserIds(d.token, d.view.installId, ids),
        toAppUserIds: ids => toAppUserIds(d.token, d.view.installId, ids),
        own: { appUserId: d.me.app_user_id, userId: () => miniappsIdentity()?.userId ?? null, actions: () => d.me.actions },
    });
    const uid = () => {
        const id = miniappsIdentity();
        if (!id) throw new MiniappError('MINIAPP_OFFLINE', 'not signed in');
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
            if (row) throw new MiniappError(reader.locked ? 'MINIAPP_OFFLINE' : 'MINIAPP_INTERNAL', 'this app\'s saved state can not be read on this device');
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
    const owner = {};
    const topics = d.manifest.capabilities.includes('topics')
        ? createTopics({ scope, manifest: d.manifest, takeEvent: () => events.take(now()), redacted: redactedMemory(self?.userId ?? '', d.view.installId) })
        : null;
    const inbox = d.manifest.capabilities.includes('inbox')
        ? createInbox({
            scope, manifest: d.manifest, me: d.me, memberName: d.memberName, newId: d.newId,
            sheet: (s) => openInboxSheet(s, owner),
            serverNow: () => now() + d.serverOffsetMs(),
        })
        : null;

    const handlers: Record<string, Handler> = {
        'app.ready': async () => {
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
                features: [...Miniapps.SESSION_FEATURES, ...(d.manifest.capabilities.includes('members.names') ? ['members.list'] : []),
                    // The inbox only where this device can make and hold the keys; without it an app says answers are not possible here.
                    ...Miniapps.ANNOUNCED_CAPABILITIES.filter(c => d.manifest.capabilities.includes(c) && (c !== 'inbox' || !!d.host.inbox)),
                    ...(d.manifest.capabilities.includes('inbox') && d.host.inbox ? ['inbox.labels'] : []),
                    ...saveFileFeature(), ...settingsTabFeatures(d.manifest)],
            };
            return ctx;
        },
        'prefs.get': async () => ({ value: prefsGet(uid(), d.view.installId) }),
        'prefs.set': async p => {
            if (wireBytes(p.value) > LIMITS.prefsBytes) throw new MiniappError('MINIAPP_TOO_LARGE', 'prefs are limited to 16 KB');
            prefsSet(uid(), d.view.installId, p.value);
        },
        'settings.get': async () => ({ values: { ...d.settings } }),
        'members.get': async p => {
            const ids = (p.ids as AppUserId[]).filter(id => id !== NOBODY);
            if (!ids.length) return [];
            // The same map the events' authors went through, so a name is always that of the member who signed the event.
            const map = await toUserIds(d.token, d.view.installId, ids);
            return [...map].map(([id, uid]) => ({ id, name: d.memberName(uid) ?? '' }));
        },
        'members.list': async () => {
            // The roster we already hold, mapped by the API, which keeps only people who can view the app channel.
            const ids = d.rosterIds().slice(0, 1000);
            const map = await toAppUserIds(d.token, d.view.installId, ids);
            return [...map.entries()].slice(0, 500).map(([uid, id]) => ({ id, name: (d.memberName(uid) ?? '').slice(0, 64) }));
        },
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
            if (!d.manifest.sessions.private) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'this app has no private sessions');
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
            d.ui.openSession(p.session_id as string);
        },
        'session.leave': async p => { await d.api.leaveSession(d.token, p.session_id as string); },
        'session.invite': async p => {
            const { sessions } = await d.api.sessions(d.token, d.view.installId);
            if (!sessions.some(x => x.session_id === p.session_id)) throw new MiniappError('MINIAPP_NOT_FOUND', 'no such session');
            // The host writes this card itself (the app only names the session), so its words are ours.
            const content = buildCardContent({
                clientMsgId: d.newId(), installId: d.view.installId, appId: d.manifest.id, sessionId: p.session_id as string,
                title: t('Join my game in {app}', { app: d.manifest.name }), body: '', button: { label: t('Join'), payload: '{}' },
            });
            await d.sendCard(content);
        },
        'chat.postCard': async p => {
            const b = p.button as { label: string; payload: unknown };
            const content = buildCardContent({
                clientMsgId: d.newId(), installId: d.view.installId, appId: d.manifest.id,
                ...(session.mode === 'private' ? { sessionId: session.id } : {}),
                title: p.title as string, body: p.body as string, button: { label: b.label, payload: JSON.stringify(b.payload) },
                ...(typeof p.image_file_id === 'string' ? { image: p.image_file_id } : {}),
            });
            // §9.5 (2026-12-15): the member picks where it goes (or copies a link) in Cipherline's own dialog. Answered as
            // soon as the dialog is open; the app is never told what the member picked.
            const { client_msg_id: _id, ...card } = content;
            void _id;
            // A link carries no session, so a private game's card is not offered as one.
            let link: string | null = null;
            if (!card.session_id) { try { link = Miniapps.buildAppLink(d.view.installId, card.title, b.payload); } catch { link = null; } }
            await (d.openCardDialog ?? openCardDialog)({ serverId: d.view.serverId, appChannelId: d.view.channelId, appName: d.manifest.name, card, link, owner });
        },
        'state.load': loadState,
        'state.append': async p => {
            if (!events.take(now())) throw new MiniappError('MINIAPP_RATE_LIMITED', 'too many events');
            if (wireBytes({ type: p.type, body: p.body }) > LIMITS.eventPlainBytes) throw new MiniappError('MINIAPP_TOO_LARGE', 'events are limited to 16 KB');
            if ((p.type as string).startsWith(HOST_TYPE_PREFIX)) throw new MiniappError('MINIAPP_BAD_REQUEST', `event types starting with ${HOST_TYPE_PREFIX} belong to Cipherline`);
            return { seq: await sealAndAppend(scope(), p.type as string, p.body, p.client_event_id as string) };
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
        'notify.send': async p => { await sendNotice(scope(), p as unknown as NotifyRequest); },
        'email.status': async p => d.api.emailStatus(d.token, d.view.installId, typeof p.box === 'string' ? p.box : undefined),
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
        'ui.setTitle': async p => { d.ui.setTitle(p.title as string); },
        'ui.toast': async p => { d.ui.toast(p.message as string); },
        'ui.setBadge': async p => { d.ui.setBadge(typeof p.count === 'number' && p.count > 0 ? String(p.count) : null); },
        'ui.requestFullscreen': async () => { d.ui.requestFullscreen(); },
        'ui.exitFullscreen': async () => { d.ui.exitFullscreen(); },
        ...saveFileHandlers,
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
        ...createShelfHandlers({ scope, manifest: d.manifest, me: d.me, ...(d.host.shelf ? { cache: d.host.shelf } : {}) }),
        ...topics?.handlers,
        ...inbox?.handlers,
        ...createSettingsTabHandlers({
            installId: d.view.installId, serverId: d.view.serverId, manifest: d.manifest, me: d.me, token: d.token, api: d.api,
            settings: () => d.settings,
            openAppSettings: d.openAppSettings ?? ((tab, action) => requestAppSettings({ serverId: d.view.serverId, installId: d.view.installId, tab, ...(action ? { action } : {}) })),
            loadAccess: d.loadAccess ?? (() => loadAccessView({
                token: d.token, serverId: d.view.serverId, installId: d.view.installId, appName: d.manifest.name,
                toAppUserIds: ids => toAppUserIds(d.token, d.view.installId, ids), memberName: d.memberName,
            })),
            copyText: d.copyText ?? copyToClipboard,
            notice: () => d.ui.toast(t('Link copied. Paste it in any chat: people who can use {app} can open it.', { app: d.manifest.name })),
        }),
        ...d.extraHandlers,
    };

    return {
        handlers: mapApiErrors(handlers), scope, session: () => session, grants, reader, loadState,
        onTopicPush: async (p) => (topics ? topics.onPush(p) : []),
        onInboxPush: (p) => (inbox ? inbox.onPush(p) : []),
        dispose: () => { cancelSheetsOf(owner); dropCardDialogOf(owner); },
    };
}
