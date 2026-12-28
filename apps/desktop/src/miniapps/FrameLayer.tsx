/**
 * The frame layer: every open app frame lives here, in one fixed layer over the window, and is laid over whichever
 * SLOT currently shows that app (the centre pane, the split, the right-hand panel, or the whole window in full
 * screen). Moving an iframe in the DOM reloads it, so frames never move: their slot does. A view with no slot on
 * screen is hidden (and unloaded after 60 s, contract §4.4); its session state survives in the log.
 *
 * The layer sits below every popover, menu and dialog (z-index 5) and frames only ever cover their slot's rectangle,
 * so an app can never draw over host UI (M6). In full screen the host keeps the APP badge and an exit button above it.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Minimize2 } from 'lucide-react';
import { AppFrame } from './AppFrame';
import { keepKeyboard } from './bridge/keyboardHandover';
import { appFrameKey, frameKey, isFrameShown, useFrameShown } from './ui/frameBoot';
import { nextPair, type FramePair } from './framePair';
import { miniappsStore, useMiniapps, type OpenView } from './store';
import { attachAppMedia } from './callsound';
import { MiniWindow } from './mini/MiniWindow';
import { miniPicture, noteAppSize, appSize, noteAppVideo } from './mini/picture';
import { fitInto } from './mini/geometry';
import { miniappsHost } from './host';
import { LIMITS, MiniappError, type MiniappErrorCode } from './contract';
import { mediaSlotModule } from './runtime/extensions';
import { appBox, mediaPlaces } from './stage';
import { useForThisSize } from './media/sizeMemory';
import { miniappsIdentity } from './runtime/records';
import { loadInstall, type InstallData } from './runtime/installData';
import { downloadArgs } from './ui/hostConsentRules';
import { allowDownload } from './ui/hostConsent';
import { useAppChatButton } from './appChat';
import { AppChatToggle } from './ui/AppHeader';
import { sendCard } from './cards/sendCard';
import { AppTile, MiniAppTag } from './ui/AppIdentity';
import { useToast } from '../contexts/ToastContext';
import { peekRoster } from '../utils/serverRosterCache';
import { miniappsApi } from './api';
import { onWebSitesChanged } from './runtime/wsBus';
import { WebController, WebSlot, WEB_METHODS, useWebSnapshot } from './web';
import { t } from '../i18n';
import { useEscape } from '../hooks/useEscape';
import { EmojiText } from './emoji/EmojiText';
import { Miniapps } from '@cipherline/shared';

// ── slots ──────────────────────────────────────────────────────────────────

const slots = new Map<string, HTMLElement>();
const slotListeners = new Set<() => void>();
let slotVersion = 0;
const bumpSlots = () => { slotVersion++; for (const l of slotListeners) l(); };

/** Where an app's frame should appear. Exactly one slot per install is live at a time (the newest mounted). */
export const FrameSlot: React.FC<{ installId: string; className?: string; children?: React.ReactNode; label: string }> = ({ installId, className, children, label }) => {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        slots.set(installId, el);
        bumpSlots();
        return () => { if (slots.get(installId) === el) { slots.delete(installId); bumpSlots(); } };
    }, [installId]);
    // tabIndex -1: the frame hands focus back here when the pointer leaves it (AppFrame onLeave).
    return <div ref={ref} className={`mapp-slot${className ? ` ${className}` : ''}`} data-mapp-slot={installId} tabIndex={-1} role="region" aria-label={label}>{children}</div>;
};

function useSlotVersion(): number {
    return useSyncExternalStore((l) => { slotListeners.add(l); return () => { slotListeners.delete(l); }; }, () => slotVersion, () => slotVersion);
}

// ── layer ──────────────────────────────────────────────────────────────────

/** frame id (from the platform host) → install id, for `onFrameStopped`. */
const frameOwners = new Map<string, string>();

export const MiniappFrameLayer: React.FC<{ token: string | null }> = ({ token }) => {
    const s = useMiniapps();
    useSlotVersion();
    // Unload frames hidden for 60 s.
    // Only while some frame is actually hidden (no app open = no timer wakeups).
    const anyHidden = Object.values(s.views).some(v => v.hiddenSince !== null);
    useEffect(() => {
        if (!anyHidden) return;
        const id = setInterval(() => miniappsStore.sweepHidden(), 5_000);
        return () => clearInterval(id);
    }, [anyHidden]);
    // The platform host stopped a frame (memory, CPU, navigation).
    useEffect(() => {
        const host = miniappsHost();
        if (!host) return;
        return host.onFrameStopped((e) => {
            const id = frameOwners.get(e.frame_id);
            if (!id) return;
            if (e.reason === 'busy') miniappsStore.setBusy(id, true);
            else miniappsStore.stop(id, e.reason);
        });
    }, []);
    if (!token) return null;
    return createPortal(
        <div className="mapp-layer">
            {Object.values(s.views).filter(v => !v.stopped).map(v => (
                // An app shown small is not in full screen over whatever the member went to; back in front, it is again.
                <ViewFrames key={v.installId} view={v} token={token} open={Object.keys(s.views).length}
                    fullscreen={s.fullscreen === v.installId && !miniappsStore.isSmall(v.installId)} />
            ))}
            <MiniWindow token={token} />
        </div>,
        document.body,
    );
};

/** A new room draws under the old screen: how long after its state is loaded its first picture (fonts, faces) is there. */
const DRAWN_MS = 240;
/** The old screen never stays longer than this; then the slot shows "Opening …". */
const LINGER_MS = 2_500;

/**
 * An app that moves between its lobby and a room (contract §19) starts again on a fresh page. Until that page has drawn,
 * the old screen stays where it is, unhooked and not clickable, so nobody sees a blank panel in between.
 */
const ViewFrames: React.FC<{ view: OpenView; token: string; fullscreen: boolean; open: number }> = ({ view, token, fullscreen, open }) => {
    const [pair, setPair] = useState<FramePair>({ n: 0, view, old: null });
    const shown = useFrameShown(frameKey(view.installId, view.sessionId));
    let now = pair;
    if (pair.view !== view) {
        if (pair.view.sessionId !== view.sessionId) keepKeyboard(view.installId); // before the old frame goes, and the keyboard with it
        now = nextPair(pair, view, { shown: isFrameShown(frameKey(pair.view.installId, pair.view.sessionId)), room: open < LIMITS.concurrentFrames && !hasHostPicture(view.installId) });
        setPair(now);
    }
    const old = now.old;
    const drop = !!old && shown;
    useEffect(() => {
        if (!old) return;
        const id = setTimeout(() => setPair(p => (p.old === old ? { ...p, old: null } : p)), drop ? DRAWN_MS : LINGER_MS);
        return () => clearTimeout(id);
    }, [old, drop]);
    return <>
        {old && <ViewFrame key={old.n} view={old.view} token={token} fullscreen={fullscreen} leaving />}
        <ViewFrame key={now.n} view={view} token={token} fullscreen={fullscreen} />
    </>;
};

/** A playing video or a website lies over the app in a slot of the host's own: that one closes at once. */
const hasHostPicture = (installId: string): boolean =>
    !!document.querySelector(`.mapp-positioned[data-mapp-view="${CSS.escape(installId)}"]:is([data-web], :has(> .cl-media-slot--video))`);

const ViewFrame: React.FC<{ view: OpenView; token: string; fullscreen: boolean; leaving?: boolean }> = ({ view, token, fullscreen, leaving = false }) => {
    const [data, setData] = useState<InstallData | null>(null);
    const [frame, setFrame] = useState<{ id: string; src: string; session: string } | null>(null);
    /** `scale`: drawn small in the floating window; `covered`: a menu or dialog lies where that window is. */
    const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number; scale?: number; covered?: boolean } | null>(null);
    const [title, setTitle] = useState<string | null>(null);
    const toast = useToast();
    const host = miniappsHost();

    // Watch Party style apps: the host's own YouTube slot sits above the frame, outside it (contract §9.2, P7 media/).
    const mediaMod = mediaSlotModule();
    const wantsMedia = !!data && !!mediaMod && data.me.capabilities.includes('media.youtube');
    const mediaListeners = useRef(new Set<(ev: unknown) => void>());
    const media = useMemo(() => {
        const uid = miniappsIdentity()?.userId;
        if (!wantsMedia || !mediaMod || !uid) return null;
        return mediaMod.create({ serverId: view.serverId, userId: uid, emit: (ev) => { for (const l of mediaListeners.current) l(ev); } });
    }, [wantsMedia, mediaMod, view.serverId, view.installId, view.sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => () => media?.dispose(), [media]);
    // An app with a player is in the call like a member while it plays (callsound `attachAppMedia`).
    const appName = data?.release.manifest.name;
    useEffect(() => media && appName
        ? attachAppMedia({ installId: view.installId, appId: view.appId, appName, serverId: view.serverId, own: false }, media)
        : undefined, [media, appName, view.installId, view.appId, view.serverId]);
    // A video on screen: shown small, the window is the player itself (YouTube: 200 px at least, never covered).
    const video = useSyncExternalStore(
        useMemo(() => (fn: () => void) => media?.subscribe?.(fn) ?? (() => { /* no player */ }), [media]),
        () => { const snap = media?.snapshot?.(); return !!snap?.video && snap.consent === 'granted'; },
    );
    // Twitch's player has a smallest size of its own; the other sites fit the usual boxes.
    const videoMin = useSyncExternalStore(
        (fn) => media?.subscribe?.(fn) ?? (() => undefined),
        () => media?.player?.()?.minSize ?? null,
    );
    useEffect(() => { noteAppVideo(view.installId, video, videoMin); return () => noteAppVideo(view.installId, false); }, [view.installId, video, videoMin]);
    useEffect(() => { miniappsStore.setPlaying(view.installId, video); return () => miniappsStore.setPlaying(view.installId, false); }, [view.installId, video]);
    const videoRef = useRef(video);
    videoRef.current = video;
    const mediaHandlers = useMemo(() => {
        if (!media || !mediaMod) return undefined;
        return Object.fromEntries(mediaMod.methods.map(m => [m, (p: Record<string, unknown>) => media.handle(m, p).catch((e: unknown) => {
            const code = (e as { code?: string })?.code;
            throw new MiniappError(code && /^MINIAPP_/.test(code) ? code as MiniappErrorCode : 'MINIAPP_INTERNAL', (e as Error)?.message ?? 'media error',
                code === 'MINIAPP_UNSUPPORTED' ? 'not_here' : undefined);
        })]));
    }, [media, mediaMod]);

    const roomy = useSyncExternalStore(
        useCallback((fn: () => void) => media?.subscribe?.(fn) ?? (() => {}), [media]),
        () => !!media?.snapshot?.().roomy,
    );
    // Both were measured by the app at one size of its box (media/sizeMemory.ts).
    const boxSize = rect && rect.scale === undefined ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : '';
    const needSaid = useSyncExternalStore(
        useCallback((fn: () => void) => media?.subscribe?.(fn) ?? (() => {}), [media]),
        () => media?.snapshot?.().need ?? 0,
    );
    const need = useForThisSize(needSaid, boxSize);
    // The app's own choice of where the video goes (`media.youtube.place`).
    const placedSaid = useSyncExternalStore(
        useCallback((fn: () => void) => media?.subscribe?.(fn) ?? (() => {}), [media]),
        () => media?.snapshot?.().placed ?? null,
    );
    const placed = useForThisSize(placedSaid, boxSize);
    // The app's number counts only when it measured with the video above it: beside the video its column is another width.
    const [stackNeed, setStackNeed] = useState(0);
    const sideRef = useRef(false);
    useEffect(() => { if (!sideRef.current) setStackNeed(need); }, [need]);

    // Kiosk style apps: a website an admin listed, in the host's own view (contract §9.7, web/).
    const wantsWeb = !!data && data.me.capabilities.includes('web.page');
    const webListeners = useRef(new Set<(ev: 'web.state' | 'web.sites', p: unknown) => void>());
    const web = useMemo(() => {
        if (!wantsWeb) return null;
        const id = view.installId;
        return new WebController({
            host: host?.web ?? null,
            list: () => miniappsApi.webSites(token, id), add: (b) => miniappsApi.addWebSite(token, id, b), remove: (h) => miniappsApi.removeWebSite(token, id, h), report: (h, why) => miniappsApi.reportWebSite(token, id, h, why),
            hasConsent: (h) => miniappsStore.hasConsent(id, `web:${h}`), giveConsent: (h) => miniappsStore.giveConsent(id, `web:${h}`),
            emit: (ev, p) => { for (const l of webListeners.current) l(ev, p); },
            onEscape: () => { if (miniappsStore.get().fullscreen === id) miniappsStore.setFullscreen(null); },
            newId: () => crypto.randomUUID(),
        });
    }, [wantsWeb, token, host, view.installId, view.sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => {
        if (!web) return;
        const off = onWebSitesChanged((id) => { if (id === view.installId) web.listChanged(); });
        const online = () => web.listChanged();
        window.addEventListener('online', online);
        return () => { off(); window.removeEventListener('online', online); web.dispose(); };
    }, [web, view.installId]);
    const webHandlers = useMemo(() => (web ? Object.fromEntries(WEB_METHODS.map((m) => [m, (p: Record<string, unknown>) => web.handle(m, p)])) : undefined), [web]);
    const webNow = useWebSnapshot(web);
    const webPage = !!webNow && webNow.show === 'page' && (webNow.state !== 'closed' || webNow.away);
    const webPageRef = useRef(false);
    webPageRef.current = webPage;

    useEffect(() => {
        let live = true;
        if (!host) { miniappsStore.stop(view.installId, 'unavailable'); return; }
        let opened: string | null = null;
        const gone = new AbortController();
        // One platform frame per (install, session): a new session is a fresh page that hand-shakes again (§7.6).
        loadInstall(token, view.installId)
            .then(async d => {
                if (!live) return;
                setData(d);
                // S5: a Not reviewed install verifies against its pinned developer key only; a connected app may reach
                // exactly the websites its admin approved (both enforced by the platform host).
                // A self-hosted app: asked once per hostname, before anything is fetched from it.
                const agreed = await allowDownload(view.installId, d, gone.signal);
                if (!live) return;
                if (!agreed) { miniappsStore.stop(view.installId, 'declined'); return; }
                const f = await host.prepare({ release_id: d.me.release_id, token, trust: downloadArgs(view.installId, d) });
                opened = f.frame_id;
                frameOwners.set(f.frame_id, view.installId);
                if (live) setFrame({ id: f.frame_id, src: f.frame_src, session: view.sessionId });
                else { frameOwners.delete(f.frame_id); void host.closeFrame(f.frame_id).catch(() => { /* gone */ }); }
            })
            .catch((e: unknown) => {
                if (!live || leavingRef.current) return;
                const code = (e as { code?: string })?.code ?? '';
                miniappsStore.stop(view.installId, code.includes('REVOKED') ? 'withdrawn' : code.includes('DISABLED') ? 'disabled' : code === 'MINIAPP_OLDER_RELEASE' ? 'older' : 'failed');
            });
        return () => {
            live = false;
            gone.abort();
            setFrame(null);
            if (opened) { frameOwners.delete(opened); void host.closeFrame(opened).catch(() => { /* gone */ }); }
        };
    }, [token, view.installId, view.releaseId, view.sessionId, host]);

    // Whatever the platform host reports about the old page is no longer about this app.
    useEffect(() => { if (leaving && frame) frameOwners.delete(frame.id); }, [leaving, frame]);
    const leavingRef = useRef(leaving);
    leavingRef.current = leaving;

    // Follow the slot every frame while it is on screen: dividers drag, panels collapse, the window resizes.
    useEffect(() => {
        let raf = 0;
        let last = '';
        const tick = () => {
            const el = slots.get(view.installId);
            let next: typeof rect = null;
            const small = miniappsStore.isSmall(view.installId);
            if (small) {
                // The page keeps the size it had and is scaled where it is: moving it in the document would reload it.
                const pic = miniPicture();
                if (pic) {
                    const box = pic.getBoundingClientRect(), covered = !!pic.closest('[data-covered]');
                    if (videoRef.current) next = { left: box.left, top: box.top, width: box.width, height: box.height, scale: 1, covered };
                    else {
                        const app = appSize(view.installId) ?? { width: 360, height: 480 };
                        const at = fitInto(box, app);
                        next = { left: at.left, top: at.top, width: app.width, height: app.height, scale: at.scale, covered };
                    }
                }
            } else if (fullscreen) {
                // The app starts under the host's full-screen bar, so nothing of the host lies over anything of the app. A web
                // page has its own bar with the way out (WebSlot), so there is none of ours above it.
                const top = titleBarBottom() + (webPageRef.current ? 0 : FULL_BAR_H);
                // The whole window, also over a chat opened beside the app: that is what full screen means. Esc brings it back.
                next = { left: 0, top, width: window.innerWidth, height: window.innerHeight - top };
            }
            else if (el && el.isConnected) {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) next = { left: r.left, top: r.top, width: r.width, height: r.height };
            }
            if (next && !small) noteAppSize(view.installId, next.width, next.height);
            const k = next ? `${Math.round(next.left)},${Math.round(next.top)},${Math.round(next.width)},${Math.round(next.height)},${next.scale ?? ''},${next.covered ?? ''}` : '';
            if (k !== last) {
                last = k;
                // Small, the window can be on the move (it floats to its side): drawn in this same frame, or the picture trails it.
                if (small) flushSync(() => setRect(next)); else setRect(next);
                if (!leavingRef.current) miniappsStore.setVisible(view.installId, !!next);
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [view.installId, fullscreen]);

    const visible = !!rect;
    const small = rect?.scale !== undefined;
    // Esc always leaves full screen when the host has focus (the platform hosts forward Esc from the frame too).
    useEscape(() => { miniappsStore.setFullscreen(null); }, !!fullscreen && !small);
    // With the keyboard in the app's frame or the video player, Esc never reaches this window: the main process says so.
    // A player that is itself full screen keeps that Esc for itself.
    useEffect(() => {
        if (!fullscreen || small) return;
        return host?.onFrameEscape?.(() => { if (!document.fullscreenElement) miniappsStore.setFullscreen(null); });
    }, [host, fullscreen, small]);
    const smallVideo = small && video;
    const appAt = smallVideo ? appSize(view.installId) : null;
    // The monitor throttles hidden frames (contract §4.4).
    useEffect(() => {
        if (frame && host) void host.setFrameVisible(frame.id, visible).catch(() => { /* frame gone */ });
    }, [frame, host, visible]);

    if (!data || !frame || frame.session !== view.sessionId || !host) return null;
    const name = data.release.manifest.name;
    // A wide slot shows the app beside the video instead of under it (media slot apps only; miniapps.css).
    // Small (contract §23): the video fills the little window and the app waits underneath at its own size.
    // Once the app places the video, its frame is the whole area and the player lies where it said.
    const places = !media || !rect || small ? null
        : placed ? { side: false, video: appBox(rect, placed, videoMin ?? undefined), app: { left: 0, top: 0 } }
            : mediaPlaces(rect.width, rect.height, roomy, { need: stackNeed, side: sideRef.current, min: videoMin ?? undefined });
    const side = !!places?.side;
    if (places) sideRef.current = side;
    return (
        <>
        <div
            data-mapp-view={view.installId}
            // Small: nothing reaches the app (AppFrame makes its own page inert); a playing video stays YouTube's to press.
            {...(leaving || (small && !smallVideo) ? { inert: true } : {})}
            className={`mapp-positioned${leaving ? ' mapp-positioned--leaving' : ''}${small ? ' mapp-positioned--mini' : ''}${smallVideo ? ' mapp-positioned--mini-video' : ''}${fullscreen && !small ? ' mapp-positioned--full' : ''}${side ? ' mapp-positioned--cinema-side' : ''}`}
            style={rect
                ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height, ...(small ? { transform: smallVideo ? undefined : `scale(${rect.scale})`, visibility: rect.covered ? 'hidden' : undefined } : {}), ...(smallVideo ? { '--cl-media-stage-h': `${rect.height}px`, '--mapp-app-w': `${appAt?.width ?? 360}px`, '--mapp-app-h': `${appAt?.height ?? 480}px` } as React.CSSProperties : {}), ...(webPage ? { '--web-bar': `${webNow.px}px` } : {}), ...(places ? { '--mapp-app-x': `${places.app.left}px`, '--mapp-app-y': `${places.app.top}px` } as React.CSSProperties : {}) }
                // A game kept running out of sight keeps its size too, so its page is not laid out again.
                : { left: -10000, top: 0, ...(miniappsStore.keptRunning(view.installId) ? appSize(view.installId) ?? { width: 1, height: 1 } : { width: 1, height: 1 }), visibility: 'hidden' }}
            aria-hidden={!visible || leaving}
            {...(webPage ? { 'data-web': 'page', 'data-web-bar': webNow.bar } : {})}
        >
            {media && mediaMod && <mediaMod.Slot controller={media as never} appName={name} place={places?.video} />}
            {web && <WebSlot controller={web} appName={name} visible={visible} fullscreen={fullscreen} onExitFullscreen={() => miniappsStore.setFullscreen(null)} />}
            <AppFrame
                // A new session is a fresh page: the frame reloads and hand-shakes again (contract §7.6). So is anything
                // else AppFrame's set-up reads: re-running it on the same page closed the app's port and never sent a
                // new hello, leaving an app that hears nothing more under "Opening …" (Pruva round 4, 2026-12-20: a
                // second Join on a card changed the view's channel while the session stayed the same).
                key={appFrameKey(view, frame.src)}
                view={view}
                frameSrc={frame.src}
                manifest={data.release.manifest}
                me={data.me}
                token={token}
                host={host}
                visible={visible}
                small={small}
                leaving={leaving}
                title={t('{app} (app)', { app: Miniapps.plainEmojiText(title ?? name) })}
                extraHandlers={mediaHandlers || webHandlers ? { ...mediaHandlers, ...webHandlers } : undefined}
                cardPage={web ? (url, within, dark) => web.cardPage(url, within, dark) : undefined}
                subscribeWeb={web ? (fn) => { webListeners.current.add(fn); return () => { webListeners.current.delete(fn); }; } : undefined}
                subscribeMedia={media ? (fn) => { mediaListeners.current.add(fn); return () => { mediaListeners.current.delete(fn); }; } : undefined}
                rosterIds={() => peekRoster(view.serverId)?.members.map(m => m.user_id) ?? []}
                memberName={(uid) => { const m = peekRoster(view.serverId)?.members.find(x => x.user_id === uid); return m ? (m.nickname || m.username) : null; }}
                memberAvatar={(uid) => peekRoster(view.serverId)?.members.find(x => x.user_id === uid)?.avatar_url ?? null}
                sendCard={(c) => sendCard(view.serverId, view.channelId, c)}
                ui={{
                    setTitle: (x) => { setTitle(x || null); miniappsStore.setViewTitle(view.installId, x || null); },
                    toast: (x) => toast.push({ kind: 'info', title: name, message: <EmojiText text={x} serverId={view.serverId} /> }),
                    setBadge: (x) => miniappsStore.setViewBadge(view.installId, x ? Number(x) : null),
                    requestFullscreen: () => miniappsStore.setFullscreen(view.installId),
                    exitFullscreen: () => miniappsStore.setFullscreen(null),
                }}
            />
        </div>
        {/* Beside the app's box, not in it: the bar stands above the app. The web slot's strip carries the way out itself. */}
        {fullscreen && !small && !webPage && rect && <FullscreenChrome appId={view.appId} name={name} channelId={view.channelId} box={rect} />}
        </>
    );
};

const FULL_BAR_H = 36;

/** Where the window's own title bar ends. It holds the window buttons and drags the window, so an app's top row under it could not be clicked. */
function titleBarBottom(): number {
    const r = document.querySelector('.drag-region')?.getBoundingClientRect();
    return r && r.top <= 0 && r.height < 80 ? Math.max(0, Math.round(r.bottom)) : 0;
}

/** Full screen keeps the APP badge in a corner and says how to leave (contract §9.4, M6). */
const FullscreenChrome: React.FC<{ appId: string; name: string; channelId: string; box: { left: number; top: number; width: number } }> = ({ appId, name, channelId, box }) => {
    const [hint, setHint] = useState(true);
    const chat = useAppChatButton(channelId);
    useEffect(() => { const id = setTimeout(() => setHint(false), 3_000); return () => clearTimeout(id); }, []);
    return (
        <div className="mapp-full-badge" style={{ left: box.left, top: box.top - FULL_BAR_H, width: box.width, height: FULL_BAR_H }}>
            <AppTile appId={appId} name={name} size={18} />
            <span className="mapp-full-name">{name}</span>
            <MiniAppTag compact />
            <span className="mapp-full-hint" role="status">{hint ? t('Press Esc to leave full screen') : ''}</span>
            {chat && <AppChatToggle name={name} chat={chat} className="mapp-full-exit" />}
            <button type="button" className="mapp-full-exit" onClick={() => miniappsStore.setFullscreen(null)} aria-label={t('Leave full screen')}>
                <Minimize2 size={14} aria-hidden="true" />
            </button>
        </div>
    );
};
