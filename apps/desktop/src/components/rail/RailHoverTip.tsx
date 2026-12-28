import React, { useCallback, useState, useSyncExternalStore } from 'react';
import { Gamepad2, Volume2 } from 'lucide-react';
import * as i18n from '../../i18n';
import { computeTooltipPlacement, type TooltipRect, type TooltipPlacement } from '../cl/tooltipPlacement';

/**
 * The hover tooltip of a server icon in the nav rail. Fixed-position to escape overflow clipping; `anchor` is the hovered icon's
 * getBoundingClientRect() (viewport coordinates) and the on-screen placement is resolved once the node is measured, so a long name
 * near the bottom (or either edge) of the rail clamps inside the viewport.
 *
 * It owns its state (a tiny external store the rail handlers write to) instead of living in Dashboard: hovering an icon is two
 * state changes (show, then place) and as Dashboard state each one re-rendered the whole dashboard, ~240 components, twice per hover.
 */
export interface RailTip {
    name: string;
    anchor: TooltipRect;
    muted: boolean;
    /** Who is in a call in this server, already capped for display, or null when nothing visible is happening. */
    call: { names: string[]; overflow: number; total: number } | null;
    /** Who is in a party app in this server, capped for display, or null. */
    party?: { names: string[]; overflow: number; total: number; apps: string[] } | null;
}

let current: RailTip | null = null;
const listeners = new Set<() => void>();
export const railHoverTip = {
    set(next: RailTip | null) {
        if (next === current) return;
        current = next;
        listeners.forEach(l => l());
    },
    get: () => current,
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
};

export const RailHoverTip: React.FC = () => {
    const tip = useSyncExternalStore(railHoverTip.subscribe, railHoverTip.get, railHoverTip.get);
    const [placement, setPlacement] = useState<TooltipPlacement | null>(null);
    // Callback ref rather than a measure-in-effect: it fires synchronously at commit time (React re-attaches it whenever `tip` changes),
    // which places the tooltip before the next paint without an extra effect pass.
    const ref = useCallback((node: HTMLDivElement | null) => {
        if (!node || !tip) { setPlacement(null); return; }
        const t = node.getBoundingClientRect();
        setPlacement(computeTooltipPlacement(
            tip.anchor,
            { width: t.width, height: t.height },
            { width: window.innerWidth, height: window.innerHeight },
            { preferred: 'right' },
        ));
    }, [tip]);
    if (!tip) return null;
    return (
        <div
            ref={ref}
            className="fixed z-[9999] pointer-events-none w-max px-3 py-1.5 bg-cl-raise border border-white/[0.08] rounded-xl text-xs text-white/80 font-medium shadow-xl"
            style={{
                left: placement ? placement.left : tip.anchor.left,
                top: placement ? placement.top : tip.anchor.top,
                visibility: placement ? 'visible' : 'hidden',
                maxWidth: 220,
            }}
        >
            {/* Long server names wrap inside the bubble (maxWidth above) instead of running past it; w-max keeps short names on one line. */}
            <div className="whitespace-normal [overflow-wrap:anywhere] [text-wrap:balance]">
                {tip.name}
                {tip.muted && <span className="ml-1.5 text-[10px] text-white/35">{i18n.t('(muted)')}</span>}
            </div>
            {/* Live-call roster. Measured in the same pass as the name, so placement flips/clamps against the FULL height. */}
            {tip.call && (
                <div className="mt-1.5 pt-1.5 border-t border-white/[0.08]">
                    <div className="flex items-center gap-1.5 text-[10px] text-cl-lume-text">
                        <Volume2 size={11} strokeWidth={2.5} aria-hidden />
                        <span>{i18n.t('{total} in call', { total: tip.call.total })}</span>
                    </div>
                    <ul className="mt-1 space-y-0.5">
                        {tip.call.names.map((n, i) => (
                            <li key={i} className="text-[11px] text-white/65 truncate">{n}</li>
                        ))}
                        {tip.call.overflow > 0 && (
                            <li className="text-[11px] text-white/35">{i18n.t('+{overflow} more', { overflow: tip.call.overflow })}</li>
                        )}
                    </ul>
                </div>
            )}
            {tip.party && (
                <div className="mt-1.5 pt-1.5 border-t border-white/[0.08]">
                    <div className="flex items-center gap-1.5 text-[10px]" style={{ color: 'var(--cl-party)' }}>
                        <Gamepad2 size={11} strokeWidth={2.5} aria-hidden />
                        <span>{i18n.t('{total} playing', { total: tip.party.total })}</span>
                    </div>
                    {tip.party.apps.length > 0 && <div className="mt-0.5 text-[10px] text-white/45 [overflow-wrap:anywhere]">{tip.party.apps.join(', ')}</div>}
                    <ul className="mt-1 space-y-0.5">
                        {tip.party.names.map((n, i) => (
                            <li key={i} className="text-[11px] text-white/65 truncate">{n}</li>
                        ))}
                        {tip.party.overflow > 0 && (
                            <li className="text-[11px] text-white/35">{i18n.t('+{overflow} more', { overflow: tip.party.overflow })}</li>
                        )}
                    </ul>
                </div>
            )}
        </div>
    );
};
