/**
 * The right-hand panel's side of an open app (owner 2026-12-12; placement in ../stage.ts). Two children of Dashboard's
 * right panel, MiniappRightPanel the first and MiniappPanelChat the last:
 *
 *   pane4 = 'app'    a panel-shaped app (Soundboard) fills the panel, over the server's own panel (members, calls),
 *                    which stays mounted underneath
 *   pane4 = 'chat'   the chat beside a text or full app is a window in the lower part of the panel (PanelChat; the chat
 *                    itself is portalled in by MiniappChannelView). The server's panel goes on above it, the call first.
 *
 * Anything else draws nothing. Only in the open app's own server; a DM shows its usual panel.
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppsErrorBoundary } from './AppsErrorBoundary';
import { AppStage, setCompanionTarget, useStageIn } from './MiniappChannelView';
import type { StagePlacement } from '../stage';
import { DEFAULT_SHARES, PANEL_CHAT_KEY, panelChatHeight, panelChatKey, panelChatLimits, parsePanelChatShares, withPanelChatHeight } from '../panelChat';
import secureLocalStore from '../../utils/secureLocalStore';
import { t } from '../../i18n';
import './miniapps.css';

/** While the app covers the panel, what lies underneath (the member list, its search box) leaves the tab
 *  order and the accessibility tree: it is still mounted, so it comes back as it was, but nobody can reach it unseen. */
function useInertSiblings(el: HTMLElement | null): void {
    useEffect(() => {
        const parent = el?.parentElement;
        if (!el || !parent) return;
        const made: Element[] = [];
        for (const sib of Array.from(parent.children)) {
            if (sib === el || sib.hasAttribute('inert') || sib.hasAttribute('data-over-panel')) continue; // the call bar and a ringing call lie on top
            sib.setAttribute('inert', '');
            made.push(sib);
        }
        return () => { for (const sib of made) sib.removeAttribute('inert'); };
    }, [el]);
}

/** The call bar floats over the bottom of this panel. The app ends above it. */
function useRoomForCallBar(el: HTMLElement | null): void {
    useEffect(() => {
        const parent = el?.parentElement;
        if (!el || !parent) return;
        const measure = () => {
            const bars = Array.from(parent.children).filter((c) => c.getAttribute('data-over-panel') === 'bar');
            const h = Math.max(0, ...bars.map((b) => (b as HTMLElement).offsetHeight));
            el.style.paddingBottom = h > 12 ? `${h}px` : ''; // an empty bar is only its own padding
        };
        const ro = new ResizeObserver(measure);
        const watch = () => { ro.disconnect(); for (const c of Array.from(parent.children)) if (c.getAttribute('data-over-panel') === 'bar') ro.observe(c); measure(); };
        const mo = new MutationObserver(watch);
        mo.observe(parent, { childList: true });
        watch();
        return () => { mo.disconnect(); ro.disconnect(); };
    }, [el]);
}

/**
 * The chat window and the divider above it. It stands on the call's controls, which keep the panel's bottom edge: their
 * height is `--cl-call-dock`. Its own height goes straight into the panel as `--cl-panel-chat`, which is also
 * what the call area ends above (miniapps.css), so nothing in the panel, the call or the chat is
 * drawn again by React while the divider is dragged, and none of them is ever mounted anew by a change of size.
 */
const PanelChat: React.FC<{ call: boolean }> = ({ call }) => {
    const boxRef = useRef<HTMLDivElement | null>(null);
    const dividerRef = useRef<HTMLDivElement | null>(null);
    const [shares, setShares] = useState(() => parsePanelChatShares(secureLocalStore.getItem(PANEL_CHAT_KEY)));
    const [panelPx, setPanelPx] = useState(0); // the panel without the call's controls: what the call and the chat share
    const drag = useRef<{ y: number; from: number; px: number } | null>(null);
    const panel = () => boxRef.current?.parentElement ?? null;

    /** Draw it `px` high, without React. */
    const draw = useCallback((px: number, of: number) => {
        panel()?.style.setProperty('--cl-panel-chat', `${px}px`);
        dividerRef.current?.setAttribute('aria-valuenow', String(of > 0 ? Math.round((px / of) * 100) : 0));
    }, []);

    useLayoutEffect(() => {
        const el = panel();
        if (!el) return;
        el.setAttribute('data-panel-chat', '');
        const bars = () => Array.from(el.children).filter((c) => c.getAttribute('data-over-panel') === 'bar') as HTMLElement[];
        const measure = () => {
            const h = Math.max(0, ...bars().map((b) => b.offsetHeight));
            const dock = h > 12 ? h : 0; // an empty bar is only its own padding
            el.style.setProperty('--cl-call-dock', `${dock}px`);
            setPanelPx(el.clientHeight - dock);
        };
        const ro = new ResizeObserver(measure);
        const watch = () => { ro.disconnect(); ro.observe(el); for (const b of bars()) ro.observe(b); measure(); };
        const mo = new MutationObserver(watch); // the controls come with a call and go with it
        mo.observe(el, { childList: true });
        watch();
        return () => { mo.disconnect(); ro.disconnect(); el.removeAttribute('data-panel-chat'); el.style.removeProperty('--cl-panel-chat'); el.style.removeProperty('--cl-call-dock'); };
    }, []);
    const height = panelChatHeight(panelPx, shares, call);
    useLayoutEffect(() => { if (!drag.current) draw(height, panelPx); }, [draw, height, panelPx]);

    const keep = (next: typeof shares) => {
        setShares(next);
        try { secureLocalStore.setItem(PANEL_CHAT_KEY, JSON.stringify(next)); } catch { /* a size that is not remembered is no reason to fail */ }
    };
    const end = (e: React.PointerEvent) => {
        const d = drag.current;
        if (!d) return;
        drag.current = null;
        panel()?.removeAttribute('data-panel-chat-drag');
        if (e.type === 'pointercancel') { draw(height, panelPx); return; }
        if (d.px !== d.from) keep(withPanelChatHeight(shares, d.px, panelPx, call));
    };
    const { min, max } = panelChatLimits(panelPx, call);
    const pct = (px: number) => (panelPx > 0 ? Math.round((px / panelPx) * 100) : 0);
    return (
        <div className="mapp-panelchat" ref={boxRef}>
            <div
                ref={dividerRef}
                className="mapp-panelchat-divider"
                role="separator"
                aria-orientation="horizontal"
                aria-label={t('Height of the chat window')}
                aria-controls="mapp-panelchat-card"
                aria-valuemin={pct(min)}
                aria-valuemax={pct(max)}
                aria-valuenow={pct(height)}
                tabIndex={0}
                title={t('Drag to change the height. Double-click for the usual size.')}
                onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    drag.current = { y: e.clientY, from: height, px: height };
                    panel()?.setAttribute('data-panel-chat-drag', '');
                }}
                onPointerMove={(e) => {
                    const d = drag.current;
                    if (!d) return;
                    d.px = Math.min(max, Math.max(min, Math.round(d.from + d.y - e.clientY)));
                    draw(d.px, panelPx);
                }}
                onPointerUp={end}
                onPointerCancel={end}
                onDoubleClick={() => keep(call ? { ...shares, call: DEFAULT_SHARES.call } : { ...shares, quiet: DEFAULT_SHARES.quiet })}
                onKeyDown={(e) => {
                    const px = panelChatKey(e.key, height, panelPx, call);
                    if (px === null) return;
                    e.preventDefault();
                    keep(withPanelChatHeight(shares, px, panelPx, call));
                }}
            >
                <span aria-hidden="true" />
            </div>
            <div className="mapp-panelchat-card" id="mapp-panelchat-card" ref={setCompanionTarget} data-testid="mapp-companion-slot" />
        </div>
    );
};

interface PanelProps { token: string | null; activeServerId: string | null; pane4: StagePlacement['pane4'] | null }

/** The first child of the panel: a panel-shaped app over everything else in it. */
export const MiniappRightPanel: React.FC<PanelProps> = ({ token, activeServerId, pane4 }) => {
    const stage = useStageIn(activeServerId);
    const [cover, setCover] = useState<HTMLDivElement | null>(null);
    useInertSiblings(cover);
    useRoomForCallBar(cover);
    if (!stage || !token || pane4 !== 'app') return null;
    return <div className="mapp-rp" ref={setCover} data-testid="mapp-right-panel"><AppsErrorBoundary resetKey={stage.installId}><AppStage token={token} stage={stage} place="panel" /></AppsErrorBoundary></div>;
};

/** The last child of the panel, so the keyboard comes to the call first and to the chat after it, as they are on screen. */
export const MiniappPanelChat: React.FC<PanelProps & {
    /** The member is in a call, joining one, or being called: the panel has it above the chat. */
    call: boolean;
}> = ({ token, activeServerId, pane4, call }) => {
    const stage = useStageIn(activeServerId);
    return stage && token && pane4 === 'chat' ? <PanelChat call={call} /> : null;
};
