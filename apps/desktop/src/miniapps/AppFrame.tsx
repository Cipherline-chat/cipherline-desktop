/**
 * One app frame (contract §4.1, §6.1): the sandboxed iframe, the MessagePort handshake and the bridge router bound to
 * this view's handlers. Rendered by the frame layer (FrameLayer.tsx), never inside the pane it appears over, so a
 * layout switch or a channel change moves the frame without reloading it.
 *
 *  - `sandbox="allow-scripts"` only, an `allow` that only refuses (§4.6), `referrerpolicy="no-referrer"`: an opaque origin with no storage, no
 *    devices and no way out (M2; the platform host adds the process split and the request guards).
 *  - The host posts `{cl:'hello', v:[1]}` with a port once the frame loads, then listens ONLY on that port. Window
 *    messages from the frame are ignored. No `hello_ack` within 10 s, or a second `load` (the frame navigated), and
 *    the frame is destroyed with a notice.
 *  - User activation is the HOST's observation: focus moving into this iframe means the member clicked inside it.
 */
import React, { useEffect, useRef } from 'react';
import { watchBoardUse } from './callsound/boardUse';
import { LIMITS, MiniappError, type MiniappManifest } from './contract';
import { createBridgeRouter, helloMessage, isHelloAck, type BridgeRouter } from './bridge/router';
import { createHostHandlers, type RuntimeDeps } from './runtime/handlers';
import { GRANTS_TTL_MS } from './runtime/grants';
import { watchActivation } from './bridge/activationWatch';
import { watchReconnect } from './sync/reconnect';
import { APP_FRAME_ALLOW, guardKeyboard } from './bridge/keyboardGuard';
import { comeBack, handOver, onKeyboardBack } from './bridge/keyboardHandover';
import { frameGone, frameKey, frameShown, useFrameShown } from './ui/frameBoot';
import { miniappsStore, type OpenView } from './store';
import { canFloat } from './mini/rules';
import { isOwnRelease, stripKeyFragments, type MiniappsPlatformHost } from './host';
import { miniappsApi, type InstallMe } from './api';
import { openEmojiPicker } from './emoji/pickerState';
import { readTheme } from './runtime/theme';
import { liveStateEvent } from './sync/eventReader';
import { SessionLog } from './sync/sessionLog';
import { onFilesChanged, onHerePush, onInboxPush, onInstallChanged, onRoomPush, onRoomsPush, onSessionEvents, onAbilityPush, onSessionsChanged, onTopicPush, watchVerify, type HerePush } from './runtime/wsBus';
import { watchSession } from './runtime/presence';
import { effectiveSettings } from './runtime/settingsTab';
import { mentionsLinks } from './mentions/host';
import { Miniapps } from '@cipherline/shared';
import { dropConfirm } from './verify/confirmState';
import { askForAppKey, frameSessions, openRecord, readAll, rowsToRecords } from './runtime/records';

/** How often an open app looks for events whose live push never came (see quietCatchUp). */
const QUIET_CATCH_UP_MS = 12_000;
import { callSoundHost } from './runtime/extensions';
import { onAbilitiesOff } from './abilities/off';
import { getLocale } from '../i18n';

export interface AppFrameProps {
    view: OpenView;
    frameSrc: string;
    manifest: MiniappManifest;
    me: InstallMe;
    token: string;
    host: MiniappsPlatformHost;
    visible: boolean;
    title: string;
    memberName: (userId: string) => string | null;
    rosterIds: () => string[];
    /** The member's avatar attachment id, from the same roster. */
    memberAvatar?: (userId: string) => string | null;
    /** Handlers another package adds (P7 media.youtube.*). */
    extraHandlers?: RuntimeDeps['extraHandlers'];
    /** The web slot's picture of a listed page, for a card (contract §27). */
    cardPage?: RuntimeDeps['cardPage'];
    /** P7's media slot state changes, forwarded to the app as `media.state`. */
    subscribeMedia?: (fn: (ev: unknown) => void) => () => void;
    /** The web slot's `web.state` and `web.sites` (contract §9.7). */
    subscribeWeb?: (fn: (ev: 'web.state' | 'web.sites', payload: unknown) => void) => () => void;
    sendCard: RuntimeDeps['sendCard'];
    ui: Omit<RuntimeDeps['ui'], 'openSession'>;
    /**
     * §5.5: 'settings' = the app's own tab in App Settings. Same frame, origin, sandbox and bridge; it takes no card
     * payloads and switches no sessions, and a stop is reported to `onStop` instead of stopping the app's open view.
     */
    surface?: 'settings';
    onStop?: (reason: 'navigated' | 'failed' | 'keyboard') => void;
    /** Drawn small in the floating window (contract §23): seen, but not in front. No keyboard, no click counts. */
    small?: boolean;
    /** The app moved on to another session: this page is unhooked from the host and only its picture stays (FrameLayer). */
    leaving?: boolean;
    openAppSettings?: RuntimeDeps['openAppSettings'];
    setUnsaved?: RuntimeDeps['setUnsaved'];
    ownSettings?: RuntimeDeps['ownSettings'];
}

/** How long to wait between two looks for a missing key. */
const KEY_WAIT_MS = [2_000, 5_000, 15_000, 60_000];

export const AppFrame: React.FC<AppFrameProps> = (props) => {
    const { view, frameSrc, visible, leaving } = props;
    const ref = useRef<HTMLIFrameElement>(null);
    const portRef = useRef<MessagePort | null>(null);
    const routerRef = useRef<BridgeRouter | null>(null);
    /** Sends a waiting card payload once the app has answered the handshake. */
    const deliverOpenRef = useRef<(() => void) | null>(null);
    const handedOverAt = useRef(-Infinity);
    const latest = useRef(props);
    latest.current = props;

    useEffect(() => {
        const frame = ref.current;
        if (!frame || leaving) return; // leaving: the clean-up below has run, nothing is set up again
        let loads = 0;
        let acked = false;
        let ackTimer: ReturnType<typeof setTimeout> | null = null;
        let disposed = false;
        let unsubEvents: (() => void) | null = null;
        const p = latest.current;

        // eslint-disable-next-line prefer-const -- assigned below, read by the handlers' load callback
        let log: SessionLog;
        let settings = p.me.settings;
        deliverOpenRef.current = () => {
            if (!acked || disposed || p.surface === 'settings') return;
            const payload = miniappsStore.takeOpenPayload(view.installId);
            // A room invite is Cipherline's own business (cards/roomStore.ts joins and opens it): never an app's `open`.
            if (payload === null || Miniapps.parseRoomInvite(payload)) return;
            // A card's button payload, kept as its JSON text in the message (contract §9.5).
            let value: unknown = null;
            try { value = JSON.parse(payload); } catch { /* the card validator already refused non-JSON */ }
            void sendEvent('open', { payload: value });
        };
        const bootKey = frameKey(view.installId, view.sessionId);
        frameGone(bootKey);
        let bootTimer: ReturnType<typeof setTimeout> | null = null;
        const { handlers, scope, grants, reader, loadState, ...data } = createHostHandlers({
            // An app that keeps no state draws its first screen right after ready.
            onReady: () => { bootTimer ??= setTimeout(() => frameShown(bootKey), 1500); },
            openRecord: (r, kind) => openRecord(scope(), r, kind),
            // Live pushes start once the app has loaded the log, so nothing arrives twice or ahead of the load.
            onLoaded: (head) => {
                frameShown(bootKey);
                sendHere(); // an app that started listening after `app.ready` hears who is here now
                log?.advanceTo(head);
                unsubEvents ??= onSessionEvents(view.sessionId, (push) => {
                    void rowsToRecords(scope(), [push.row]).then(r => log.push(r)).then(watchKey).catch(() => { /* the next push finds the gap */ });
                });
            },
            view: { installId: view.installId, channelId: view.channelId, serverId: view.serverId, appId: view.appId, releaseId: view.releaseId, sessionId: view.sessionId, layout: view.layout },
            manifest: p.manifest, me: p.me, get settings() { return settings; }, token: p.token, host: p.host, api: miniappsApi,
            locale: getLocale(), theme: () => readTheme(), serverOffsetMs: () => 0,
            memberName: (uid) => latest.current.memberName(uid),
            rosterIds: () => latest.current.rosterIds(),
            ...(p.extraHandlers ? { extraHandlers: p.extraHandlers } : {}),
            sendCard: (c) => latest.current.sendCard(c),
            ...(p.cardPage ? { cardPage: p.cardPage } : {}),
            newId: () => crypto.randomUUID(),
            ui: {
                setTitle: (t) => latest.current.ui.setTitle(t),
                toast: (t) => { if (!disposed) latest.current.ui.toast(t); },
                setBadge: (t) => latest.current.ui.setBadge(t),
                requestFullscreen: () => {
                    if (latest.current.small) throw new MiniappError('MINIAPP_UNSUPPORTED', 'ui.requestFullscreen does nothing in the small floating window', 'not_here');
                    latest.current.ui.requestFullscreen();
                },
                exitFullscreen: () => latest.current.ui.exitFullscreen(),
                setMini: (on, need) => {
                    // Only our own apps float (mini/rules); the settings page and a page on its way out never do.
                    if (p.surface === 'settings' || latest.current.leaving || !canFloat(p.me)) return;
                    miniappsStore.setMini(view.installId, view.sessionId, { on, need });
                },
                openSession: (sid, payload) => { if (!disposed && p.surface !== 'settings') miniappsStore.requestOpen(view.installId, sid, payload ?? null); },
            },
            emit: (ev, body) => { if (acked) void sendEvent(ev, body); },
            pressed: () => routerRef.current?.activation.within(Date.now(), LIMITS.cardActivationMs) ?? false,
            press: () => routerRef.current?.activation.note(Date.now()),
            hasKeyboard: () => !latest.current.small && document.activeElement === frame && document.hasFocus(),
            friends: () => mentionsLinks()?.friends?.() ?? [],
            memberAvatar: (uid) => latest.current.memberAvatar?.(uid) ?? null,
            // §21: the picker opens beside the app's button, and the keyboard goes back there without counting as a click.
            pickEmoji: (owner, at) => openEmojiPicker({
                owner, serverId: view.serverId, frame, at,
                giveBack: () => { handedOverAt.current = Date.now(); frame.focus({ preventScroll: true }); },
            }),
            ...(p.surface ? { surface: p.surface } : {}),
            ...(p.setUnsaved ? { setUnsaved: (v) => latest.current.setUnsaved?.(v) } : {}),
            ...(p.ownSettings ? { ownSettings: () => latest.current.ownSettings?.() } : {}),
            ...(p.openAppSettings ? { openAppSettings: (tab, action) => latest.current.openAppSettings?.(tab, action) } : {}),
        });
        let watch: ReturnType<typeof watchActivation> | null = null;
        const router = createBridgeRouter({ capabilities: p.me.capabilities, handlers, stripKeyFragments, lookAgain: () => watch?.settle() });
        routerRef.current = router;

        const send = (msg: unknown) => { try { portRef.current?.postMessage(msg); } catch { /* port closed */ } };
        const sendEvent = async (ev: Parameters<BridgeRouter['event']>[0], payload?: unknown) => {
            const e = await router.event(ev, payload);
            if (e && !disposed) send(e);
        };

        // Who has this session open (contract §20.1). Every frame watches (a large server pushes to watchers only); an app
        // with rooms is also told. The first answer can come before the app is ready, so the newest one is held.
        const unwatch = p.surface === 'settings' ? null : watchSession(view.installId, view.sessionId);
        let readied = false;
        let lastHere: HerePush | null = null;
        /** `empty_since` goes to the app once, with the first one this frame passes on. */
        let emptySince: string | null | undefined;
        let sinceSent = false;
        let hereQueue: Promise<void> = Promise.resolve();
        function sendHere(): void {
            const push = lastHere;
            if (!readied || disposed || !push) return;
            hereQueue = hereQueue.then(async () => {
                const { empty_since: _since, ...rest } = push;
                void _since;
                const first = !sinceSent && emptySince !== undefined;
                for (const [ev, body] of await data.onHere(first ? { ...rest, empty_since: emptySince } : rest)) {
                    if (disposed) return;
                    if (first) sinceSent = true;
                    await sendEvent(ev, body);
                }
            }).catch(() => { /* the next one says the same */ });
        }
        const unsubHere = onHerePush((push) => {
            if (push.install_id !== view.installId || push.session_id !== view.sessionId) return;
            lastHere = push;
            if (emptySince === undefined) emptySince = push.empty_since;
            sendHere();
        });
        // Rooms (contract §19.3): `room.changed`, `rooms.changed`, and back to the lobby when this room is over for us.
        let roomQueue: Promise<void> = Promise.resolve();
        const roomEvents = (get: () => Promise<Awaited<ReturnType<NonNullable<typeof data.rooms>['recheck']>>>) => {
            roomQueue = roomQueue.then(async () => {
                for (const [ev, body] of await get()) if (!disposed && acked) await sendEvent(ev, body);
            }).catch(() => { /* the next push or reconnect reads it */ });
        };
        const rooms = data.rooms;
        const unsubRoom = rooms ? onRoomPush((push) => { if (acked && !miniappsStore.leavingRoom(view.installId)) roomEvents(() => rooms.onPush(push)); }) : null;
        const unsubRooms = rooms ? onRoomsPush((installId) => { if (installId === view.installId && acked) roomEvents(async () => rooms.onRoomsPush()); }) : null;
        const onSocketBack = () => { if (rooms && acked && !disposed) roomEvents(() => rooms.recheck()); };
        window.addEventListener('cipherline:ws-connected', onSocketBack);

        // Live events for this session, opened by the platform host and delivered in order (M5).
        log = new SessionLog({
            read: (r) => reader.read(r),
            deliver: (e) => { void sendEvent('state.event', { event: liveStateEvent(e) }); },
            refetchAfter: (after) => {
                void readAll(scope(), after).then(r => log.fetched(r.records)).then(watchKey).catch(() => { /* next push retries */ });
            },
        });

        // A record this device has no key for yet was skipped (contract §7.3): ask for the key, and once it is here give the app the whole
        // log again. Until then the view goes on without that record and never saves a state for others.
        let keyTimer: ReturnType<typeof setTimeout> | null = null;
        let keyTries = 0;
        const watchKey = () => {
            if (disposed || keyTimer || !reader.locked) return;
            keyTimer = setTimeout(() => {
                void (async () => {
                    const locked = reader.locked;
                    if (disposed || !locked) return;
                    await askForAppKey(view.channelId);
                    const o = await openRecord(scope(), locked.rec, locked.kind);
                    if (o.ok || o.reason !== 'no_key') await sendEvent('state.reset', await loadState());
                })().catch(() => { /* tried again below */ }).finally(() => { keyTimer = null; watchKey(); });
            }, KEY_WAIT_MS[Math.min(keyTries++, KEY_WAIT_MS.length - 1)]);
        };

        const onLoad = () => {
            loads += 1;
            if (loads > 1) { stop('navigated'); return; }
            const ch = new MessageChannel();
            portRef.current = ch.port1;
            ch.port1.onmessage = async (ev: MessageEvent) => {
                if (disposed) return;
                if (!acked) {
                    if (isHelloAck(ev.data)) {
                        acked = true;
                        if (ackTimer) clearTimeout(ackTimer);
                        deliverOpenRef.current?.();
                        refreshActions();
                    }
                    return;
                }
                // The app cannot start: our own notice, with a way to open it again, instead of whatever it has left on screen.
                if ((ev.data as { cl?: unknown } | null)?.cl === 'start_failed') { stop('failed'); return; }
                const ready = (ev.data as { m?: unknown } | null)?.m === 'app.ready';
                send(await router.handle(ev.data));
                // The small window names the room it shows (contract §23).
                const title = data.rooms?.current()?.card?.title;
                if (title) miniappsStore.setRoomTitle(view.installId, view.sessionId, Miniapps.sanitizeOutbound(title).slice(0, 80));
                if (ready) { readied = true; sendHere(); }
                watchKey(); // loading the log may have met a record this device has no key for
            };
            ch.port1.start();
            // targetOrigin '*': the frame's origin is opaque, so no other value can match (contract §6.1).
            frame.contentWindow?.postMessage(helloMessage(), '*', [ch.port2]);
            ackTimer = setTimeout(() => { if (!acked) stop('failed'); }, LIMITS.handshakeMs);
        };
        const stop = (reason: 'navigated' | 'failed' | 'keyboard') => {
            if (disposed) return;
            if (latest.current.onStop) { latest.current.onStop(reason); return; }
            miniappsStore.stop(view.installId, reason);
        };

        // Activation (M6, M10): a click inside this frame as the host's own browser reports it (bridge/activationWatch.ts):
        // focus moving from the host window into the frame, or, with the pointer over it, the frame taking focus / the
        // host's user activation rising. Never from anything the app posts.
        const stopActivation = watch = watchActivation({ frame, doc: document, nav: navigator, pointerDown: p.host.onPointerDown, pressKey: p.host.onPressKey, frameKey: p.host.onFrameKey, handedOverAt: () => handedOverAt.current, note: (t) => { if (!latest.current.small) router.activation.note(t); } });
        // Contract §4.6: what the member types into Cipherline never ends up in an app.
        const stopGuard = guardKeyboard({ frame, doc: document, win: window, pointerDown: p.host.onPointerDown, touch: navigator.maxTouchPoints > 0, close: () => stop('keyboard') });
        // Leaving the frame with the pointer hands focus back to the host, so the NEXT click inside counts again and Cipherline's
        // shortcuts work. Not while the member is typing in the app: a mouse that drifts off a word game or a post being
        // written must not swallow the rest of it.
        let typing = false;
        const unsubTyping = p.host.onFrameKey?.(() => { if (document.activeElement === frame) typing = true; });
        const onHostFocus = () => { typing = false; };
        document.addEventListener('focusin', onHostFocus);
        const onLeave = () => {
            if (document.activeElement !== frame || typing || miniappsStore.get().fullscreen === view.installId) return;
            (frame.parentElement as HTMLElement | null)?.focus({ preventScroll: true });
            parked = true;
        };
        // Back over the app with the keyboard still where it was put down: the app has it again. Only where the main process
        // counts the clicks itself (`onPointerDown`); a host that watches the focus for them needs it to stay outside.
        let parked = false;
        const onEnter = () => {
            if (!parked) return;
            parked = false;
            if (!p.host.onPointerDown) return;
            const before = handedOverAt.current;
            handedOverAt.current = Date.now();
            if (!comeBack(frame, frame.parentElement)) handedOverAt.current = before;
        };

        frame.addEventListener('load', onLoad);
        frame.addEventListener('mouseleave', onLeave);
        frame.addEventListener('mouseenter', onEnter);
        // Call sound (contract §9.3): tell apps with `call.sound` when the member joins/leaves a call or loses SPEAK.
        const callHost = p.me.capabilities.includes('call.sound') ? callSoundHost() : null;
        const soundViewer = { installId: view.installId, appId: view.appId, appName: p.manifest.name, serverId: view.serverId, own: isOwnRelease(view.releaseId) };
        const unsubCall = callHost?.onChange(soundViewer, s => { if (acked) void sendEvent('call.changed', s); });
        // A soundboard is open and this member may play: the call gets its sound track ready before the first press.
        const playAction = p.manifest.files?.play_action;
        const releaseSound = p.surface !== 'settings' && (!playAction || p.me.actions.includes(playAction)) ? callHost?.hold?.(soundViewer) : undefined;
        const unsubMedia = p.subscribeMedia?.(ev => { if (acked) void sendEvent('media.state', ev); });
        // Topic and form pushes (contract §16): opened and filtered by the handlers, one at a time so their order holds.
        let topicQueue: Promise<void> = Promise.resolve();
        const unsubTopics = onTopicPush((installId, push) => {
            if (installId !== view.installId || !acked) return;
            topicQueue = topicQueue.then(async () => {
                for (const [ev, body] of await data.onTopicPush(push)) if (!disposed) await sendEvent(ev, body);
            }).catch(() => { /* the app loads the list again on its next look */ });
        });
        const unsubInbox = onInboxPush((installId, push) => {
            if (installId !== view.installId || !acked) return;
            for (const [ev, body] of data.onInboxPush(push)) void sendEvent(ev, body);
        });
        // §31: abilities. Server pushes go to the handlers; an app is told when what it may rely on changes.
        let abilityQueue: Promise<void> = Promise.resolve();
        const unsubAbility = onAbilityPush((push) => {
            if (push.install_id !== view.installId || !acked) return;
            abilityQueue = abilityQueue.then(async () => {
                for (const [ev, body] of await data.onAbilityPush(push)) if (!disposed) await sendEvent(ev, body);
            }).catch(() => { /* the app asks again on its next look */ });
        });
        let told = data.features().join();
        const unsubOff = onAbilitiesOff(() => {
            if (!acked || disposed) return;
            const features = data.features();
            if (features.join() === told) return;
            told = features.join();
            void sendEvent('features.changed', { features });
        });
        // A push can be missed while the socket is down: ask again when it is back, spread out.
        let offTimer: ReturnType<typeof setTimeout> | null = null;
        const onOffAgain = () => {
            offTimer ??= setTimeout(() => { offTimer = null; void miniappsApi.me(p.token, view.installId).catch(() => { /* the next reconnect */ }); }, 1_000 + Math.random() * 10_000);
        };
        window.addEventListener('cipherline:ws-connected', onOffAgain);
        const unsubReconnect = watchReconnect(window, {
            live: () => acked && !disposed,
            capabilities: p.me.capabilities,
            loadState,
            reset: (state) => sendEvent('state.reset', state),
            catchUp: async () => { if (unsubEvents) { log.fetched((await readAll(scope(), log.headSeq)).records); watchKey(); } },
        });
        // Safety net: a live push can go missing (a socket hiccup, a row that failed to open), and in a two-player game nothing later
        // arrives to show the gap, so both screens wait on each other until the app is reopened (Pruva rounds 5-7, 2026-12-21). While
        // the app is open and on screen, ask for anything newer now and then: one small read, empty when all is well.
        const quietCatchUp = setInterval(() => {
            if (!acked || disposed || !unsubEvents || document.hidden) return;
            void readAll(scope(), log.headSeq).then(r => log.fetched(r.records)).then(watchKey).catch(() => { /* next round */ });
        }, QUIET_CATCH_UP_MS);
        const unsubWeb = p.subscribeWeb?.((ev, payload) => { if (acked) void sendEvent(ev, payload); });
        // files.changed (contract §6.4): the shelf changed (someone added or removed a file); only apps holding `files` get it.
        const unsubFiles = p.me.capabilities.includes('files') ? onFilesChanged((installId) => { if (installId === view.installId && acked) void sendEvent('files.changed'); }) : null;
        const unsubVerify = p.me.capabilities.includes('verify') ? watchVerify(view.installId, () => { if (acked) void sendEvent('verify.changed', {}); }) : null;
        // settings.changed (contract §5.4): an admin saved the app's settings while it is open.
        let permsTimer: ReturnType<typeof setTimeout> | null = null;
        const unsubInstall = onInstallChanged((installId) => {
            if (installId !== view.installId || !acked) return;
            // Who may do what may have changed too: soon, not at the next minute, and not everybody in the same moment.
            if (!permsTimer) permsTimer = setTimeout(() => { permsTimer = null; refreshActions(); }, 200 + Math.random() * 2_800);
            void miniappsApi.me(p.token, view.installId).then(me => {
                if (disposed || JSON.stringify(me.settings) === JSON.stringify(settings)) return;
                settings = me.settings;
                void sendEvent('settings.changed', { values: effectiveSettings(p.manifest, settings) });
            }).catch(() => { /* the next push tries again; a removed app is closed elsewhere */ });
        });
        // session.changed (contract §14, P5 (3)): a session this member can see was created or changed.
        let known: Map<string, string> | null = null;
        const unsubSessions = onSessionsChanged((installId) => {
            if (installId !== view.installId || !acked) return;
            void (async () => {
                const { sessions } = await miniappsApi.sessions(p.token, view.installId);
                const infos = await frameSessions(p.token, view.installId, sessions, p.me.app_user_id);
                const next = new Map(infos.map(i => [i.id, JSON.stringify(i)]));
                if (known) for (const i of infos) if (known.get(i.id) !== next.get(i.id)) void sendEvent('session.changed', { session: i });
                known = next;
            })().catch(() => { /* the next push tries again */ });
        });
        void miniappsApi.sessions(p.token, view.installId)
            .then(r => frameSessions(p.token, view.installId, r.sessions, p.me.app_user_id))
            .then(infos => { known ??= new Map(infos.map(i => [i.id, JSON.stringify(i)])); })
            .catch(() => { /* first push fills it */ });
        // actions.changed (contract §5.2, §6.4): other members' rights change while the app is open. Re-read the API's member
        // table when the app is ready (also seeds the baseline) and every minute; send only the rows that changed, effective
        // after the newest event this frame has seen. Silent until the API serves the table.
        const refreshActions = () => {
            if (!acked || disposed) return;
            void grants.refresh().then(changes => {
                if (changes.length && !disposed) void sendEvent('actions.changed', { at_seq: log.headSeq, changes });
            }).catch(() => { /* the next tick tries again */ });
        };
        const actionsTimer = setInterval(refreshActions, GRANTS_TTL_MS);
        const themeObs = new MutationObserver(() => { if (acked) void sendEvent('theme.changed', { theme: readTheme() }); });
        themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme', 'data-scheme', 'data-contrast', 'data-custom-theme'] });

        return () => {
            if (acked) void sendEvent('host.closing', { reason: 'closed' });
            disposed = true;
            if (ackTimer) clearTimeout(ackTimer);
            if (keyTimer) clearTimeout(keyTimer);
            clearInterval(actionsTimer);
            if (permsTimer) clearTimeout(permsTimer);
            unwatch?.();
            unsubHere();
            unsubRoom?.();
            unsubRooms?.();
            window.removeEventListener('cipherline:ws-connected', onSocketBack);
            unsubEvents?.();
            unsubCall?.();
            unsubMedia?.();
            unsubWeb?.();
            unsubSessions();
            unsubInstall();
            unsubTopics();
            unsubReconnect();
            clearInterval(quietCatchUp);
            unsubInbox();
            unsubAbility();
            unsubOff();
            window.removeEventListener('cipherline:ws-connected', onOffAgain);
            if (offTimer) clearTimeout(offTimer);
            data.dispose(); // a sheet this app opened closes with it: nothing is sent for an app that is gone
            unsubFiles?.();
            unsubVerify?.();
            if (p.surface !== 'settings') dropConfirm(view.installId);
            callHost?.stop(soundViewer.installId); // a closing app's sound stops with it
            releaseSound?.();
            themeObs.disconnect();
            frame.removeEventListener('load', onLoad);
            frame.removeEventListener('mouseleave', onLeave);
            frame.removeEventListener('mouseenter', onEnter);
            unsubTyping?.();
            document.removeEventListener('focusin', onHostFocus);
            stopActivation();
            stopGuard();
            if (bootTimer) clearTimeout(bootTimer);
            frameGone(bootKey);
            try { portRef.current?.close(); } catch { /* already closed */ }
            portRef.current = null;
            routerRef.current = null;
        };
        // One frame per (install, session, source): a new session reloads it from the log.
    }, [view.installId, view.sessionId, view.channelId, view.serverId, view.appId, view.releaseId, frameSrc, leaving]); // eslint-disable-line react-hooks/exhaustive-deps

    // A card clicked while this app is already open on the same session.
    useEffect(() => { if (view.openPayload) deliverOpenRef.current?.(); }, [view.openPayload]);

    // The member came here with a press: the keyboard comes along, once the app shows its first screen (contract §4.6).
    const shown = useFrameShown(frameKey(view.installId, view.sessionId));
    const small = !!props.small;
    useEffect(() => {
        const frame = ref.current;
        if (!frame || !visible || !shown || leaving || small || props.surface === 'settings') return;
        const take = () => {
            handedOverAt.current = Date.now(); // before: the focus change is reported while it happens
            if (!handOver(view.installId, frame)) handedOverAt.current = -Infinity;
        };
        take();
        return onKeyboardBack(view.installId, take); // a window of Cipherline's over the app is gone
    }, [visible, shown, leaving, small, props.surface, view.installId]);

    // Gone small: a click made a moment ago no longer lets it open anything, and the keyboard is the host's.
    useEffect(() => {
        if (!small) return;
        routerRef.current?.activation.consume();
        if (ref.current && document.activeElement === ref.current) ref.current.blur();
    }, [small]);

    // Call sound (contract §9.3): the call's sound track is kept ready while the board is really on screen. All of this is
    // what the host sees by itself; the app is not asked.
    useEffect(() => {
        const sound = callSoundHost();
        if (leaving || props.surface === 'settings' || !sound) return;
        const id = view.installId;
        if (!visible || small) { sound.rest?.(id); return; }
        return watchBoardUse({ doc: document, api: window.electronAPI, use: () => sound.use?.(id), rest: () => sound.rest?.(id) });
    }, [visible, small, leaving, props.surface, view.installId]);

    // Visibility (contract §6.4) — the app pauses heavy work when hidden.
    useEffect(() => {
        const r = routerRef.current;
        if (!r) return;
        void r.event('visibility', { visible }).then(e => { if (e) try { portRef.current?.postMessage(e); } catch { /* closed */ } });
    }, [visible]);

    // The member switched full view / side panel: the running app is told (it is not reloaded).
    const layoutWas = useRef(view.layout);
    useEffect(() => {
        const r = routerRef.current;
        if (!r || layoutWas.current === view.layout) return;
        layoutWas.current = view.layout;
        void r.event('layout.changed', { layout: view.layout }).then(e => { if (e) try { portRef.current?.postMessage(e); } catch { /* closed */ } });
    }, [view.layout]);

    return (
        <iframe
            ref={ref}
            className="mapp-frame"
            title={props.title}
            src={frameSrc}
            sandbox="allow-scripts allow-pointer-lock"
            allow={APP_FRAME_ALLOW}
            referrerPolicy="no-referrer"
            data-mapp-frame={view.installId}
            {...(small ? { inert: true } : {})}
        />
    );
};
