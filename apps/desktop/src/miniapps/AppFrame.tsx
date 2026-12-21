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
import { LIMITS, type MiniappManifest } from './contract';
import { createBridgeRouter, helloMessage, isHelloAck, type BridgeRouter } from './bridge/router';
import { createHostHandlers, type RuntimeDeps } from './runtime/handlers';
import { GRANTS_TTL_MS } from './runtime/grants';
import { watchActivation } from './bridge/activationWatch';
import { watchReconnect } from './sync/reconnect';
import { APP_FRAME_ALLOW, guardKeyboard } from './bridge/keyboardGuard';
import { miniappsStore, type OpenView } from './store';
import { stripKeyFragments, type MiniappsPlatformHost } from './host';
import { miniappsApi, type InstallMe } from './api';
import { readTheme } from './runtime/theme';
import { SessionLog } from './sync/sessionLog';
import { onFilesChanged, onInboxPush, onInstallChanged, onSessionEvents, onSessionsChanged, onTopicPush, onVerifyChanged } from './runtime/wsBus';
import { dropConfirm } from './verify/confirmState';
import { askForAppKey, frameSessions, openRecord, readAll, rowsToRecords } from './runtime/records';
import { callSoundHost } from './runtime/extensions';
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
    /** Handlers another package adds (P7 media.youtube.*). */
    extraHandlers?: RuntimeDeps['extraHandlers'];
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
    openAppSettings?: RuntimeDeps['openAppSettings'];
}

/** How long to wait between two looks for a missing key. */
const KEY_WAIT_MS = [2_000, 5_000, 15_000, 60_000];

export const AppFrame: React.FC<AppFrameProps> = (props) => {
    const { view, frameSrc, visible } = props;
    const ref = useRef<HTMLIFrameElement>(null);
    const portRef = useRef<MessagePort | null>(null);
    const routerRef = useRef<BridgeRouter | null>(null);
    /** Sends a waiting card payload once the app has answered the handshake. */
    const deliverOpenRef = useRef<(() => void) | null>(null);
    const latest = useRef(props);
    latest.current = props;

    useEffect(() => {
        const frame = ref.current;
        if (!frame) return;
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
            if (payload === null) return;
            // A card's button payload, kept as its JSON text in the message (contract §9.5).
            let value: unknown = null;
            try { value = JSON.parse(payload); } catch { /* the card validator already refused non-JSON */ }
            void sendEvent('open', { payload: value });
        };
        const { handlers, scope, grants, reader, loadState, ...data } = createHostHandlers({
            openRecord: (r, kind) => openRecord(scope(), r, kind),
            // Live pushes start once the app has loaded the log, so nothing arrives twice or ahead of the load.
            onLoaded: (head) => {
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
            newId: () => crypto.randomUUID(),
            ui: {
                setTitle: (t) => latest.current.ui.setTitle(t),
                toast: (t) => latest.current.ui.toast(t),
                setBadge: (t) => latest.current.ui.setBadge(t),
                requestFullscreen: () => latest.current.ui.requestFullscreen(),
                exitFullscreen: () => latest.current.ui.exitFullscreen(),
                openSession: (sid) => { if (p.surface !== 'settings') miniappsStore.setSession(view.installId, sid); },
            },
            ...(p.surface ? { surface: p.surface } : {}),
            ...(p.openAppSettings ? { openAppSettings: (tab, action) => latest.current.openAppSettings?.(tab, action) } : {}),
        });
        const router = createBridgeRouter({ capabilities: p.me.capabilities, handlers, stripKeyFragments });
        routerRef.current = router;

        const send = (msg: unknown) => { try { portRef.current?.postMessage(msg); } catch { /* port closed */ } };
        const sendEvent = async (ev: Parameters<BridgeRouter['event']>[0], payload?: unknown) => {
            const e = await router.event(ev, payload);
            if (e && !disposed) send(e);
        };

        // Live events for this session, opened by the platform host and delivered in order (M5).
        log = new SessionLog({
            read: (r) => reader.read(r),
            deliver: (e) => { void sendEvent('state.event', { event: { seq: e.seq, type: e.type, body: e.body, author: e.author, client_event_id: e.client_event_id } }); },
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
                send(await router.handle(ev.data));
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
        const stopActivation = watchActivation({ frame, doc: document, nav: navigator, pointerDown: p.host.onPointerDown, pressKey: p.host.onPressKey, frameKey: p.host.onFrameKey, note: (t) => router.activation.note(t) });
        // Contract §4.6: what the member types into Cipherline never ends up in an app.
        const stopGuard = guardKeyboard({ frame, doc: document, win: window, pointerDown: p.host.onPointerDown, touch: navigator.maxTouchPoints > 0, close: () => stop('keyboard') });
        // Leaving the frame with the pointer hands focus back to the host, so the NEXT click inside counts again.
        const onLeave = () => {
            if (document.activeElement === frame && miniappsStore.get().fullscreen !== view.installId) (frame.parentElement as HTMLElement | null)?.focus({ preventScroll: true });
        };

        frame.addEventListener('load', onLoad);
        frame.addEventListener('mouseleave', onLeave);
        // Call sound (contract §9.3): tell apps with `call.sound` when the member joins/leaves a call or loses SPEAK.
        const callHost = p.me.capabilities.includes('call.sound') ? callSoundHost() : null;
        const unsubCall = callHost?.onChange(s => { if (acked) void sendEvent('call.changed', s); });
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
        const unsubReconnect = watchReconnect(window, {
            live: () => acked && !disposed,
            capabilities: p.me.capabilities,
            loadState,
            reset: (state) => sendEvent('state.reset', state),
            catchUp: async () => { if (unsubEvents) { log.fetched((await readAll(scope(), log.headSeq)).records); watchKey(); } },
        });
        const unsubWeb = p.subscribeWeb?.((ev, payload) => { if (acked) void sendEvent(ev, payload); });
        // files.changed (contract §6.4): the shelf changed (someone added or removed a file); only apps holding `files` get it.
        const unsubFiles = p.me.capabilities.includes('files') ? onFilesChanged((installId) => { if (installId === view.installId && acked) void sendEvent('files.changed'); }) : null;
        const unsubVerify = p.me.capabilities.includes('verify') ? onVerifyChanged((installId) => { if (installId === view.installId && acked) void sendEvent('verify.changed', {}); }) : null;
        // settings.changed (contract §5.4): an admin saved the app's settings while it is open.
        const unsubInstall = onInstallChanged((installId) => {
            if (installId !== view.installId || !acked) return;
            void miniappsApi.me(p.token, view.installId).then(me => {
                if (disposed || JSON.stringify(me.settings) === JSON.stringify(settings)) return;
                settings = me.settings;
                void sendEvent('settings.changed', { values: { ...settings } });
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
            unsubEvents?.();
            unsubCall?.();
            unsubMedia?.();
            unsubWeb?.();
            unsubSessions();
            unsubInstall();
            unsubTopics();
            unsubReconnect();
            unsubInbox();
            data.dispose(); // a sheet this app opened closes with it: nothing is sent for an app that is gone
            unsubFiles?.();
            unsubVerify?.();
            if (p.surface !== 'settings') dropConfirm(view.installId);
            callHost?.stop(); // a closing app's sound stops with it
            themeObs.disconnect();
            frame.removeEventListener('load', onLoad);
            frame.removeEventListener('mouseleave', onLeave);
            stopActivation();
            stopGuard();
            try { portRef.current?.close(); } catch { /* already closed */ }
            portRef.current = null;
            routerRef.current = null;
        };
        // One frame per (install, session, source): a new session reloads it from the log.
    }, [view.installId, view.sessionId, view.channelId, view.serverId, view.appId, view.releaseId, frameSrc]); // eslint-disable-line react-hooks/exhaustive-deps

    // A card clicked while this app is already open on the same session.
    useEffect(() => { if (view.openPayload) deliverOpenRef.current?.(); }, [view.openPayload]);

    // Visibility (contract §6.4) — the app pauses heavy work when hidden.
    useEffect(() => {
        const r = routerRef.current;
        if (!r) return;
        void r.event('visibility', { visible }).then(e => { if (e) try { portRef.current?.postMessage(e); } catch { /* closed */ } });
    }, [visible]);

    return (
        <iframe
            ref={ref}
            className="mapp-frame"
            title={props.title}
            src={frameSrc}
            sandbox="allow-scripts"
            allow={APP_FRAME_ALLOW}
            referrerPolicy="no-referrer"
            data-mapp-frame={view.installId}
        />
    );
};
