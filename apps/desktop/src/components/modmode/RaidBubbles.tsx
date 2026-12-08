import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Snowflake } from 'lucide-react';
import { bubblesInBox, hitBubble, layoutBubbles } from './bubbleLayout';
import type { Poster } from './raidSignals';
import { t, tx } from '../../i18n';

/**
 * "Who's posting": every account that posted in the last 10 minutes as a bubble, grouped by its main channel, size by
 * post count. Red ring = new account or just joined; amber = spam signal (copy-paste group / ghost ping); filled = in the
 * selection. Canvas, redrawn only when the data, the selection, hover or the size changes. Click opens the user card,
 * Ctrl/Cmd-click toggles, Shift-click adds, drag a box to select (Shift-drag adds). F freezes the picture.
 */
export interface RaidBubblesProps {
    posters: readonly Poster[];
    frozen: boolean;
    onToggleFreeze: () => void;
    nameOf: (id: string) => string;
    channelName: (id: string) => string;
    isSelected: (id: string) => boolean;
    isSelectable: (id: string) => boolean;
    red: (id: string) => boolean;
    amber: (id: string) => boolean;
    onOpen: (id: string) => void;
    onToggle: (id: string) => void;
    onBoxSelect: (ids: string[], additive: boolean) => void;
    selectionVersion: number;
}

/** A theme token's value for canvas drawing; falls back to the element's own text colour (still themed) if unset. */
function cssVar(el: Element, name: string): string {
    const cs = getComputedStyle(el);
    return cs.getPropertyValue(name).trim() || cs.color;
}

export function RaidBubbles(props: RaidBubblesProps) {
    const { posters, frozen } = props;
    const wrapRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [size, setSize] = useState({ w: 0, h: 0 });
    const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
    const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
    const drag = useRef<{ x: number; y: number; moved: boolean; shift: boolean; ctrl: boolean } | null>(null);

    useEffect(() => {
        const el = wrapRef.current;
        if (!el) return;
        const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
        ro.observe(el);
        setSize({ w: el.clientWidth, h: el.clientHeight });
        return () => ro.disconnect();
    }, []);

    // While frozen the parent hands us the same posters snapshot, so the picture holds still.
    const layout = useMemo(() => layoutBubbles(posters, size.w, size.h), [posters, size.w, size.h]);

    // Draw.
    useEffect(() => {
        const c = canvasRef.current;
        if (!c || size.w === 0) return;
        const dpr = window.devicePixelRatio || 1;
        if (c.width !== Math.round(size.w * dpr) || c.height !== Math.round(size.h * dpr)) {
            c.width = Math.round(size.w * dpr);
            c.height = Math.round(size.h * dpr);
        }
        const g = c.getContext('2d');
        if (!g) return;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, size.w, size.h);
        const surface = cssVar(c, '--cl-surface');
        const border = cssVar(c, '--cl-border');
        const faint = cssVar(c, '--cl-faint');
        const lume = cssVar(c, '--cl-lume');
        const flash = cssVar(c, '--cl-flash');
        const glow = cssVar(c, '--cl-glow');
        const font = getComputedStyle(c).getPropertyValue('--cl-font-body').trim() || 'sans-serif';
        g.font = `800 10.5px ${font}`;
        g.textAlign = 'center';
        for (const cl of layout.clusters) {
            g.fillStyle = faint;
            let label = `#${props.channelName(cl.channelId)}`;
            const room = Math.max(30, cl.w - 8);
            while (label.length > 2 && g.measureText(label).width > room) label = `${label.slice(0, -2)}…`;
            g.fillText(label, cl.x, Math.max(10, cl.labelY));
        }
        for (const b of layout.bubbles) {
            const sel = props.isSelected(b.userId);
            g.beginPath();
            g.arc(b.x, b.y, b.r, 0, Math.PI * 2);
            g.fillStyle = sel ? lume : surface;
            g.globalAlpha = props.isSelectable(b.userId) || sel ? 1 : 0.55;
            g.fill();
            g.globalAlpha = 1;
            const ring = props.red(b.userId) ? flash : props.amber(b.userId) ? glow : hover?.id === b.userId ? lume : border;
            g.lineWidth = ring === border ? 1 : 2.4;
            g.strokeStyle = ring;
            g.stroke();
            if (props.amber(b.userId) && props.red(b.userId)) { // both: inner amber ring
                g.beginPath(); g.arc(b.x, b.y, Math.max(1, b.r - 3), 0, Math.PI * 2); g.lineWidth = 1.6; g.strokeStyle = glow; g.stroke();
            }
        }
        if (box) {
            g.fillStyle = lume; g.globalAlpha = 0.14;
            g.fillRect(Math.min(box.x0, box.x1), Math.min(box.y0, box.y1), Math.abs(box.x1 - box.x0), Math.abs(box.y1 - box.y0));
            g.globalAlpha = 1; g.strokeStyle = lume; g.lineWidth = 1;
            g.strokeRect(Math.min(box.x0, box.x1), Math.min(box.y0, box.y1), Math.abs(box.x1 - box.x0), Math.abs(box.y1 - box.y0));
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- selectionVersion stands in for the selection set
    }, [layout, size, hover, box, props.selectionVersion]);

    const local = (e: React.PointerEvent) => {
        const r = canvasRef.current!.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    return (
        <div className="rv-bub" data-testid="rv-bubbles">
            <div className="rv-bub-head">
                <h3>{t('Who\'s posting')}</h3>
                <span className="rv-sub">{t('{count, plural, one {# account · 10 min} other {# accounts · 10 min}}', { count: posters.length })}</span>
                <button type="button" className={`rv-btn is-sm${frozen ? ' is-on' : ''}`} aria-pressed={frozen} onClick={props.onToggleFreeze} title={t('Freeze the bubbles (F)')}>
                    <Snowflake size={12} /> {(frozen ? tx('Frozen <kbd>F</kbd>', undefined, { kbd: (chunks) => <kbd>{chunks}</kbd> }) : tx('Freeze <kbd>F</kbd>', undefined, { kbd: (chunks) => <kbd>{chunks}</kbd> }))}
                </button>
            </div>
            <div className="rv-bub-wrap" ref={wrapRef}>
                <canvas
                    ref={canvasRef}
                    role="img"
                    aria-label={t('Who\'s posting: {count} accounts in the last 10 minutes. Use the feed and lists to select with the keyboard.', { count: posters.length })}
                    onPointerDown={(e) => {
                        (e.target as Element).setPointerCapture?.(e.pointerId);
                        const p = local(e);
                        drag.current = { x: p.x, y: p.y, moved: false, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
                    }}
                    onPointerMove={(e) => {
                        const p = local(e);
                        const d = drag.current;
                        if (d) {
                            if (!d.moved && Math.hypot(p.x - d.x, p.y - d.y) > 4) d.moved = true;
                            if (d.moved) setBox({ x0: d.x, y0: d.y, x1: p.x, y1: p.y });
                            return;
                        }
                        const b = hitBubble(layout.bubbles, p.x, p.y);
                        setHover(b ? { id: b.userId, x: p.x, y: p.y } : null);
                    }}
                    onPointerUp={(e) => {
                        const d = drag.current; drag.current = null;
                        const p = local(e);
                        if (d?.moved) {
                            setBox(null);
                            props.onBoxSelect(bubblesInBox(layout.bubbles, d.x, d.y, p.x, p.y), d.shift);
                            return;
                        }
                        const b = hitBubble(layout.bubbles, p.x, p.y);
                        if (!b) return;
                        if (d?.ctrl || d?.shift) props.onToggle(b.userId);
                        else props.onOpen(b.userId);
                    }}
                    onPointerLeave={() => { if (!drag.current) setHover(null); }}
                    onPointerCancel={() => { drag.current = null; setBox(null); }}
                />
                {hover && (() => {
                    const b = layout.bubbles.find(x => x.userId === hover.id);
                    if (!b) return null;
                    return <div className="rv-bub-tip" style={{ left: Math.min(Math.max(0, size.w - 200), hover.x + 12), top: Math.max(0, hover.y - 28) }}>{t('{count, plural, one {{userId} · # post} other {{userId} · # posts}}', { userId: props.nameOf(b.userId), count: b.count })}</div>;
                })()}
                {posters.length === 0 && <div className="rv-state" style={{ position: 'absolute', inset: 0 }}><p>{t('Nobody has posted in the last 10 minutes.')}</p></div>}
                <div className="rv-bub-legend" aria-hidden="true">
                    <span><i className="rv-ring is-red" />{t('new / just joined')}</span>
                    <span><i className="rv-ring is-amber" />{t('spam signal')}</span>
                </div>
            </div>
        </div>
    );
}
