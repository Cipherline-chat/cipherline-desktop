/**
 * What the appeal sheet shows, decided from the server's answer for the appellant's own case (pure, unit-tested). Tones: `info` for a step you
 * can take or good news, `wait` for "with the moderators / try later" (amber), `closed` for a door that is shut, said kindly. Never red.
 */
import type { AppealContext } from './appealApi';

export type AppealView =
    | { kind: 'loading' }
    | { kind: 'error' }
    | { kind: 'compose'; afterRejected: boolean }
    | { kind: 'pending'; sentAt: number }
    | { kind: 'accepted' }
    | { kind: 'rejected'; nextAt: number | null }
    | { kind: 'unavailable'; why: 'off' | 'ended' | 'not_ready' };

export type ViewTone = 'info' | 'wait' | 'closed';

export function appealViewOf(ctx: AppealContext | null | undefined, loadFailed: boolean): AppealView {
    if (loadFailed) return { kind: 'error' };
    if (!ctx) return { kind: 'loading' };
    if (ctx.state === 'pending') return { kind: 'pending', sentAt: ctx.appeal?.createdAt ?? Date.now() };
    if (ctx.state === 'accepted') return { kind: 'accepted' };
    if (!ctx.appealsEnabled) return ctx.state === 'rejected' ? { kind: 'rejected', nextAt: null } : { kind: 'unavailable', why: 'off' };
    if (ctx.state === 'rejected' && !ctx.appealable) return ctx.eligible ? { kind: 'rejected', nextAt: ctx.nextAt } : { kind: 'rejected', nextAt: null };
    if (!ctx.eligible) return { kind: 'unavailable', why: 'ended' };
    if (!ctx.inbox) return { kind: 'unavailable', why: 'not_ready' };
    return { kind: 'compose', afterRejected: ctx.state === 'rejected' };
}

export const toneOf = (v: AppealView): ViewTone => {
    switch (v.kind) {
        case 'accepted': case 'compose': return 'info';
        case 'pending': case 'loading': case 'error': return 'wait';
        case 'unavailable': return v.why === 'not_ready' ? 'wait' : 'closed';
        case 'rejected': return 'closed';
    }
};
