/**
 * The frame layer: every open app frame lives here, in one fixed layer over the window, and is laid over whichever
 * SLOT currently shows that app (the centre pane, the split, the right-hand panel, or the whole window in full
 * screen). Moving an iframe in the DOM reloads it, so frames never move: their slot does. A view with no slot on
 * screen is hidden (and unloaded after 60 s, contract §4.4); its session state survives in the log.
 *
 * The layer sits below every popover, menu and dialog (z-index 5) and frames only ever cover their slot's rectangle,
 * so an app can never draw over host UI (M6). In full screen the host keeps the APP badge and an exit button above it.
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Minimize2 } from 'lucide-react';
import { AppFrame } from './AppFrame';
import { miniappsStore, useMiniapps, type OpenView } from './store';
import { miniappsHost } from './host';
import { MiniappError, type MiniappErrorCode } from './contract';
import { mediaSlotModule } from './runtime/extensions';
import { cinemaLayout } from './stage';
import { miniappsIdentity } from './runtime/records';
import { loadInstall, type InstallData } from './runtime/installData';
import { hostTrustArgs } from './ui/unreviewedRules';
import { sendCard } from './cards/sendCard';
import { AppTile, MiniAppTag } from './ui/AppIdentity';
import { useToast } from '../contexts/ToastContext';
import { peekRoster } from '../utils/serverRosterCache';
import { miniappsApi } from './api';
import { onWebSitesChanged } from './runtime/wsBus';
import { WebController, WebSlot, WEB_METHODS, useWebSnapshot } from './web';
import { t } from '../i18n';
import { useEscape } from '../hooks/useEscape';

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
            if (id) miniappsStore.stop(id, e.reason);
        });
    }, []);
    if (!token) return null;
    return createPortal(
        <div className="mapp-layer">
            {Object.values(s.views).filter(v => !v.stopped).map(v => (
                <ViewFrame key={v.installId} view={v} token={token} fullscreen={s.fullscreen === v.installId} />
            ))}
        </div>,
        document.body,
    );
};

const ViewFrame: React.FC<{ view: OpenView; token: string; fullscreen: boolean }> = ({ view, token, fullscreen }) => {
    const [data, setData] = useState<InstallData | null>(null);
    const [frame, setFrame] = useState<{ id: string; src: string; session: string } | null>(null);
    const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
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
    const mediaHandlers = useMemo(() => {
        if (!media || !mediaMod) return undefined;
        return Object.fromEntries(mediaMod.methods.map(m => [m, (p: Record<string, unknown>) => media.handle(m, p).catch((e: unknown) => {
            const code = (e as { code?: string })?.code;
            throw new MiniappError(code && /^MINIAPP_/.test(code) ? code as MiniappErrorCode : 'MINIAPP_INTERNAL', (e as Error)?.message ?? 'media error');
        })]));
    }, [media, mediaMod]);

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
    const webPage = !!webNow && webNow.show === 'page' && webNow.state !== 'closed';

    useEffect(() => {
        let live = true;
        if (!host) { miniappsStore.stop(view.installId, 'unavailable'); return; }
        let opened: string | null = null;
        // One platform frame per (install, session): a new session is a fresh page that hand-shakes again (§7.6).
        loadInstall(token, view.installId)
            .then(async d => {
                if (!live) return;
                setData(d);
                // S5: a Not reviewed install verifies against its pinned developer key only; a connected app may reach
                // exactly the websites its admin approved (both enforced by the platform host).
                const f = await host.prepare({ release_id: d.me.release_id, token, trust: hostTrustArgs(view.installId, d.me.trust) });
                opened = f.frame_id;
                frameOwners.set(f.frame_id, view.installId);
                if (live) setFrame({ id: f.frame_id, src: f.frame_src, session: view.sessionId });
                else { frameOwners.delete(f.frame_id); void host.closeFrame(f.frame_id).catch(() => { /* gone */ }); }
            })
            .catch((e: unknown) => {
                if (!live) return;
                const code = (e as { code?: string })?.code ?? '';
                miniappsStore.stop(view.installId, code.includes('DISABLED') || code.includes('REVOKED') ? 'disabled' : code === 'MINIAPP_OLDER_RELEASE' ? 'older' : 'failed');
            });
        return () => {
            live = false;
            setFrame(null);
            if (opened) { frameOwners.delete(opened); void host.closeFrame(opened).catch(() => { /* gone */ }); }
        };
    }, [token, view.installId, view.releaseId, view.sessionId, host]);

    // Follow the slot every frame while it is on screen: dividers drag, panels collapse, the window resizes.
    useEffect(() => {
        let raf = 0;
        let last = '';
        const tick = () => {
            const el = slots.get(view.installId);
            let next: typeof rect = null;
            if (fullscreen) { const top = titleBarBottom(); next = { left: 0, top, width: window.innerWidth, height: window.innerHeight - top }; }
            else if (el && el.isConnected) {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) next = { left: r.left, top: r.top, width: r.width, height: r.height };
            }
            const k = next ? `${Math.round(next.left)},${Math.round(next.top)},${Math.round(next.width)},${Math.round(next.height)}` : '';
            if (k !== last) {
                last = k;
                setRect(next);
                miniappsStore.setVisible(view.installId, !!next);
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [view.installId, fullscreen]);

    // Esc always leaves full screen when the host has focus (the platform hosts forward Esc from the frame too).
    useEscape(() => { miniappsStore.setFullscreen(null); }, !!fullscreen);

    const visible = !!rect;
    // The monitor throttles hidden frames (contract §4.4).
    useEffect(() => {
        if (frame && host) void host.setFrameVisible(frame.id, visible).catch(() => { /* frame gone */ });
    }, [frame, host, visible]);

    if (!data || !frame || frame.session !== view.sessionId || !host) return null;
    const name = data.release.manifest.name;
    // A wide slot shows the app beside the video instead of under it (media slot apps only; miniapps.css).
    const cinema = media && rect ? cinemaLayout(rect.width, rect.height) : null;
    const side = !!cinema?.side;
    return (
        <div
            className={`mapp-positioned${fullscreen ? ' mapp-positioned--full' : ''}${side ? ' mapp-positioned--cinema-side' : ''}`}
            style={rect
                ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height, ...(webPage ? { '--web-bar': `${webNow.px}px` } : {}), ...(cinema ? { '--cl-media-stage-h': `${cinema.stageH}px`, '--mapp-side': `${cinema.sideW}px` } as React.CSSProperties : {}) }
                : { left: -10000, top: 0, width: 1, height: 1, visibility: 'hidden' }}
            aria-hidden={!visible}
            {...(webPage ? { 'data-web': 'page', 'data-web-bar': webNow.bar } : {})}
        >
            {media && mediaMod && <mediaMod.Slot controller={media as never} appName={name} />}
            {web && <WebSlot controller={web} appName={name} visible={visible} fullscreen={fullscreen} onExitFullscreen={() => miniappsStore.setFullscreen(null)} />}
            <AppFrame
                // A new session is a fresh page: the frame reloads and hand-shakes again (contract §7.6).
                key={view.sessionId}
                view={view}
                frameSrc={frame.src}
                manifest={data.release.manifest}
                me={data.me}
                token={token}
                host={host}
                visible={visible}
                title={t('{app} (app)', { app: title ?? name })}
                extraHandlers={mediaHandlers || webHandlers ? { ...mediaHandlers, ...webHandlers } : undefined}
                subscribeWeb={web ? (fn) => { webListeners.current.add(fn); return () => { webListeners.current.delete(fn); }; } : undefined}
                subscribeMedia={media ? (fn) => { mediaListeners.current.add(fn); return () => { mediaListeners.current.delete(fn); }; } : undefined}
                rosterIds={() => peekRoster(view.serverId)?.members.map(m => m.user_id) ?? []}
                memberName={(uid) => { const m = peekRoster(view.serverId)?.members.find(x => x.user_id === uid); return m ? (m.nickname || m.username) : null; }}
                sendCard={(c) => sendCard(view.serverId, view.channelId, c)}
                ui={{
                    setTitle: (x) => setTitle(x || null),
                    toast: (x) => toast.push({ kind: 'info', title: name, message: x }),
                    setBadge: () => { /* v1: badges are not drawn (no unread dots for apps, contract §9.1) */ },
                    requestFullscreen: () => miniappsStore.setFullscreen(view.installId),
                    exitFullscreen: () => miniappsStore.setFullscreen(null),
                }}
            />
            {/* The web slot's strip carries the way out itself: this badge would lie over the page. */}
            {fullscreen && !webPage && <FullscreenChrome appId={view.appId} name={name} />}
        </div>
    );
};

/** Where the window's own title bar ends. It holds the window buttons and drags the window, so an app's top row under it could not be clicked. */
function titleBarBottom(): number {
    const r = document.querySelector('.drag-region')?.getBoundingClientRect();
    return r && r.top <= 0 && r.height < 80 ? Math.max(0, Math.round(r.bottom)) : 0;
}

/** Full screen keeps the APP badge in a corner and says how to leave (contract §9.4, M6). */
const FullscreenChrome: React.FC<{ appId: string; name: string }> = ({ appId, name }) => {
    const [hint, setHint] = useState(true);
    useEffect(() => { const id = setTimeout(() => setHint(false), 3_000); return () => clearTimeout(id); }, []);
    return (
        <>
            <div className="mapp-full-badge">
                <AppTile appId={appId} name={name} size={18} />
                <span className="mapp-full-name">{name}</span>
                <MiniAppTag compact />
                <button type="button" className="mapp-full-exit" onClick={() => miniappsStore.setFullscreen(null)} aria-label={t('Leave full screen')}>
                    <Minimize2 size={14} aria-hidden="true" />
                </button>
            </div>
            {hint && <div className="mapp-full-hint" role="status">{t('Press Esc to leave full screen')}</div>}
        </>
    );
};
