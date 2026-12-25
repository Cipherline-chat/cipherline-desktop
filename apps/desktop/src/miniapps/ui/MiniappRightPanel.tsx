/**
 * The right-hand panel's side of an open app (owner 2026-12-12; placement in ../stage.ts). Mounted as the first child
 * of Dashboard's right panel, over the server's own panel (members, calls), which stays mounted underneath:
 *
 *   pane4 = 'app'    a panel-shaped app (Soundboard) fills the panel
 *   pane4 = 'chat'   an empty box the channel's chat is portalled into, beside a text or full app (MiniappChannelView)
 *
 * Anything else draws nothing. Only in the open app's own server; a DM shows its usual panel.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { AppsErrorBoundary } from './AppsErrorBoundary';
import { AppStage, setCompanionTarget, useStageIn } from './MiniappChannelView';
import type { StagePlacement } from '../stage';
import './miniapps.css';

/** While the app or the chat covers the panel, what lies underneath (the member list, its search box) leaves the tab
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

/** The call bar floats over the bottom of this panel. The app (or the chat's message box) ends above it. */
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

export const MiniappRightPanel: React.FC<{ token: string | null; activeServerId: string | null; pane4: StagePlacement['pane4'] | null }> = ({ token, activeServerId, pane4 }) => {
    const stage = useStageIn(activeServerId);
    const [cover, setCover] = useState<HTMLDivElement | null>(null);
    const companionRef = useCallback((el: HTMLDivElement | null) => { setCompanionTarget(el); setCover(el); }, []);
    useInertSiblings(cover);
    useRoomForCallBar(cover);
    if (!stage || !token) return null;
    if (pane4 === 'app') return <div className="mapp-rp" ref={setCover} data-testid="mapp-right-panel"><AppsErrorBoundary resetKey={stage.installId}><AppStage token={token} stage={stage} place="panel" /></AppsErrorBoundary></div>;
    if (pane4 === 'chat') return <div className="mapp-rp mapp-rp--chat" ref={companionRef} data-testid="mapp-companion-slot" />;
    return null;
};
