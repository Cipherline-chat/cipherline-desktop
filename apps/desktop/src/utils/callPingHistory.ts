/**
 * The last few minutes of this call's ping and packet loss, for the dock's network insights card (call/PingInsights.tsx,
 * owner 2026-12-13: "hovering over your ping would be cool to get more network insights too like maybe even a graph").
 *
 * Fed by useCallStats' existing 3 s poll (no extra getStats call, no extra timer), kept in memory only, cleared at
 * every new call and never sent anywhere. A tiny external store so only the open card re-renders on a new sample,
 * not the whole call panel.
 */
import { useSyncExternalStore } from 'react';

export interface PingSample {
    /** epoch ms */
    t: number;
    pingMs: number | null;
    lossPercent: number | null;
}

/** 5 minutes at the 3 s poll. */
export const PING_HISTORY_MAX = 100;

let samples: readonly PingSample[] = [];
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export function pushPingSample(s: PingSample): void {
    const next = samples.length >= PING_HISTORY_MAX ? samples.slice(samples.length - PING_HISTORY_MAX + 1) : samples.slice();
    next.push(s);
    samples = next;
    emit();
}

export function resetPingHistory(): void {
    if (!samples.length) return;
    samples = [];
    emit();
}

export function getPingHistory(): readonly PingSample[] { return samples; }

function subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
}

export function usePingHistory(): readonly PingSample[] {
    return useSyncExternalStore(subscribe, getPingHistory, getPingHistory);
}

export interface PingSummary {
    avgMs: number | null;
    lastMs: number | null;
    maxMs: number | null;
    /** Mean of the per-interval loss over the window (%, one decimal). */
    lossPercent: number | null;
}

export function summarizePing(h: readonly PingSample[]): PingSummary {
    const pings = h.map(s => s.pingMs).filter((v): v is number => v !== null);
    const losses = h.map(s => s.lossPercent).filter((v): v is number => v !== null);
    const last = [...h].reverse().find(s => s.pingMs !== null)?.pingMs ?? null;
    return {
        avgMs: pings.length ? Math.round(pings.reduce((a, b) => a + b, 0) / pings.length) : null,
        lastMs: last,
        maxMs: pings.length ? Math.max(...pings) : null,
        lossPercent: losses.length ? Math.round((losses.reduce((a, b) => a + b, 0) / losses.length) * 10) / 10 : null,
    };
}

/** The graph's top line: 40 ms at least, else the next of 40/80/120/200/300/500/1000 above the highest sample. */
export function pingScaleMax(maxMs: number | null): number {
    const steps = [40, 80, 120, 200, 300, 500, 1000];
    if (maxMs === null) return steps[0];
    return steps.find(s => s >= maxMs) ?? Math.ceil(maxMs / 500) * 500;
}

/** The insights card's graph box (call/PingInsights.tsx): plot width + room on the right for the scale labels. */
export const PING_GRAPH_W = 248;
export const PING_GRAPH_H = 64;
export const PING_GRAPH_PAD_R = 22;

/** Polyline points for the samples, gaps (no ping) split the line.  */
export function pingGraphPaths(h: readonly PingSample[], now: number, scaleMax: number, spanMs: number): string[] {
    const plotW = PING_GRAPH_W - PING_GRAPH_PAD_R;
    const x = (tt: number) => Math.max(0, Math.min(plotW, plotW - ((now - tt) / spanMs) * plotW));
    const y = (ms: number) => PING_GRAPH_H - 2 - (Math.min(ms, scaleMax) / scaleMax) * (PING_GRAPH_H - 6);
    const paths: string[] = [];
    let cur: string[] = [];
    for (const s of h) {
        if (s.pingMs === null) { if (cur.length) paths.push(cur.join(' ')); cur = []; continue; }
        cur.push(`${x(s.t).toFixed(1)},${y(s.pingMs).toFixed(1)}`);
    }
    if (cur.length) paths.push(cur.join(' '));
    return paths;
}
