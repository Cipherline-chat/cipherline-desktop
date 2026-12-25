/**
 * Which pages of one app are on screen: the one in use, and for a moment the one it moved away from (FrameLayer).
 * Pure, so the odd orders can be tested: moves in quick succession, moving back, a page that never drew.
 */
import type { OpenView } from './store';

export interface FramePair { n: number; view: OpenView; old: { n: number; view: OpenView } | null }

/** `shown`: the page in use has drawn. `room`: a second page may stay for a moment. */
export function nextPair(p: FramePair, view: OpenView, o: { shown: boolean; room: boolean }): FramePair {
    if (p.view.sessionId === view.sessionId && p.view.releaseId === view.releaseId) return { ...p, view };
    // The page to keep is the last one that was really seen: this one, or the one still standing in for it.
    const old = !o.room ? null : o.shown ? { n: p.n, view: p.view } : p.old;
    return { n: p.n + 1, view, old };
}
