/**
 * Drag-to-resize for the bot command form (2026-12-25). The form sits on top of the message box, so it grows UPWARD: drag the
 * top edge for height, the top-right corner for height and width. Arrow keys work on both, double-click goes back to the default.
 * The size is a look-only preference kept on this device.
 */
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import { secureLocalStore } from '../../utils/secureLocalStore';

const KEY = 'cipherline_command_form_size';
const MIN_H = 300;
const MIN_W = 340;
const STEP = 40;
/** Room the form leaves for the title bar, the channel header and the message box (matches apps.css). */
const CHROME = 220;

interface Size { h?: number; w?: number }

function load(): Size {
    try {
        const s = JSON.parse(secureLocalStore.getItem(KEY) ?? '{}') as Size;
        return { h: typeof s.h === 'number' ? s.h : undefined, w: typeof s.w === 'number' ? s.w : undefined };
    } catch { return {}; }
}

function save(s: Size): void {
    try { secureLocalStore.setItem(KEY, JSON.stringify(s)); } catch { /* not kept: the default next time */ }
}

export function clampFormSize(s: Size, maxH: number, maxW: number): Size {
    const fit = (v: number | undefined, min: number, max: number) => (v === undefined ? undefined : Math.round(Math.max(min, Math.min(v, Math.max(min, max)))));
    return { h: fit(s.h, MIN_H, maxH), w: fit(s.w, MIN_W, maxW) };
}

/**
 * How tall the form may be in THIS chat column: from under the header down to what sits below the form. The window's
 * height alone says nothing when the column is narrow or a call takes part of it (tester L49: the top was cut off).
 * null = no chat column around it.
 */
export function formRoom(form: HTMLElement): { column: HTMLElement; room: number } | null {
    for (let column = form.parentElement, inside: HTMLElement = form; column; inside = column, column = column.parentElement) {
        const feed = column.querySelector<HTMLElement>('[data-chat-feed]');
        if (!feed) continue;
        let top: HTMLElement = feed;
        while (top.parentElement && top.parentElement !== column) top = top.parentElement;
        // Heights, not positions: a column that already overflows has its header pushed out of sight.
        let above = 0;
        for (let el = top.previousElementSibling as HTMLElement | null; el; el = el.previousElementSibling as HTMLElement | null) {
            const { position } = getComputedStyle(el); // drop overlays and popups take no room
            if (position !== 'absolute' && position !== 'fixed') above += el.offsetHeight;
        }
        above += parseFloat(getComputedStyle(feed).paddingTop) + parseFloat(getComputedStyle(feed).paddingBottom) || 0;
        const around = inside.offsetHeight - form.offsetHeight;
        const margin = 16;
        return { column, room: Math.max(140, Math.floor(column.clientHeight - above - around - margin)) };
    }
    return null;
}

export function useCommandFormSize(rootRef: React.RefObject<HTMLDivElement | null>): { style: React.CSSProperties; grips: React.ReactNode } {
    const [size, setSize] = useState<Size>(load);
    const drag = useRef<{ x: number; y: number; w: number; h: number; both: boolean } | null>(null);

    const apply = useCallback((next: Size) => {
        const maxW = rootRef.current?.parentElement?.clientWidth ?? window.innerWidth;
        const c = clampFormSize(next, window.innerHeight - CHROME, maxW);
        setSize(c);
        save(c);
    }, [rootRef]);

    const [room, setRoom] = useState<number | null>(null);
    useLayoutEffect(() => {
        const form = rootRef.current;
        const first = form && formRoom(form);
        if (!form || !first) return;
        const measure = () => setRoom(formRoom(form)?.room ?? null);
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const seen = new ResizeObserver(measure);
        seen.observe(first.column);
        // Lines around the form (files, hints, the reply bar) change what is left without resizing the column.
        for (let el = form.parentElement; el && el !== first.column; el = el.parentElement) seen.observe(el);
        return () => seen.disconnect();
    }, [rootRef]);

    const current = () => {
        const r = rootRef.current!.getBoundingClientRect();
        return { w: r.width, h: r.height };
    };

    const grip = (both: boolean) => ({
        role: 'separator' as const,
        tabIndex: 0,
        'aria-orientation': 'horizontal' as const,
        onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
            if (e.button !== 0) return;
            e.preventDefault(); // the field being typed in keeps focus
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY, ...current(), both };
        },
        onPointerMove: (e: React.PointerEvent) => {
            const d = drag.current;
            if (!d) return;
            apply({ h: d.h + (d.y - e.clientY), w: d.both ? d.w + (e.clientX - d.x) : size.w });
        },
        onPointerUp: () => { drag.current = null; },
        onPointerCancel: () => { drag.current = null; },
        onDoubleClick: () => { setSize({}); save({}); },
        onKeyDown: (e: React.KeyboardEvent) => {
            const dh = e.key === 'ArrowUp' ? STEP : e.key === 'ArrowDown' ? -STEP : 0;
            const dw = !both ? 0 : e.key === 'ArrowRight' ? STEP : e.key === 'ArrowLeft' ? -STEP : 0;
            if (!dh && !dw) return;
            e.preventDefault();
            const c = current();
            apply({ h: dh ? c.h + dh : size.h, w: dw ? c.w + dw : size.w });
        },
    });

    return {
        style: {
            ...(size.h ? { height: size.h } : undefined), ...(size.w ? { width: size.w } : undefined),
            ...(room !== null ? { maxHeight: room, '--app-cmdform-room': `${room}px` } as React.CSSProperties : undefined),
        },
        grips: (
            <>
                <div {...grip(false)} className="app-cmdform-grip" aria-label={t('Resize height')} title={t('Drag to resize. Double-click to reset.')} />
                <div {...grip(true)} className="app-cmdform-corner" aria-label={t('Resize')} title={t('Drag to resize. Double-click to reset.')} />
            </>
        ),
    };
}
