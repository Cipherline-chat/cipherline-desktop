/** Pure rules of the call rows in the channel list (no React, so each is tested on its own). */
import type { ChannelInfo, HuddleCallInfo } from '../../../hooks/useServers';
import type { CallSummaries, CallSummary } from './callsListContext';

/** Names listed under a call before the rest fold into one "N more" row. */
export const NAMES_SHOWN = 5;

const NO_CALLS: HuddleCallInfo[] = [];
const byStart = (a: HuddleCallInfo, b: HuddleCallInfo) => new Date(a.spawned_at).getTime() - new Date(b.spawned_at).getTime();

/** Oldest call first. Sorted once per input array: the same array in gives the same array out, so an untouched channel's row
 *  is not redrawn when another channel's calls change. */
const sortedOf = new WeakMap<HuddleCallInfo[], HuddleCallInfo[]>();
export function callsInOrder(calls: HuddleCallInfo[] | undefined): HuddleCallInfo[] {
    if (!calls || calls.length === 0) return NO_CALLS;
    const known = sortedOf.get(calls);
    if (known) return known;
    const out = calls.length === 1 ? calls : [...calls].sort(byStart);
    sortedOf.set(calls, out);
    return out;
}

/**
 * Who is listed, and in what order: you, then whoever shares a screen or has a camera on, then everybody else in the order
 * they joined. Somebody starting to talk never moves (rows jumping under the pointer); their ring shows it instead, on the
 * "N more" row too. One person over the limit is simply listed: "1 more" would take the same row as their name.
 */
export function splitPeople(ids: readonly string[], me: string | null, onAir: (id: string) => boolean, all: boolean): { shown: string[]; rest: string[] } {
    const rank = (id: string) => (id === me ? 0 : onAir(id) ? 1 : 2);
    const ordered = ids.map((id, i) => ({ id, i, r: rank(id) })).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.id);
    if (all || ordered.length <= NAMES_SHOWN + 1) return { shown: ordered, rest: [] };
    return { shown: ordered.slice(0, NAMES_SHOWN), rest: ordered.slice(NAMES_SHOWN) };
}

/** What a click on a call channel's row does. */
export type RowAction = 'start' | 'join' | 'fold' | 'none';

/**
 * An empty room starts a call, a room with one call joins it. In every other case the click must not start or leave anything
 * by accident: your own room and a room with several calls fold / unfold their names (each call has its own Join, and "+"
 * starts another one).
 */
export function rowAction(o: { calls: number; mine: boolean; canConnect: boolean; canStart: boolean; cooling: boolean }): RowAction {
    if (o.mine || o.calls > 1) return 'fold';
    if (!o.canConnect || o.cooling) return 'none';
    if (o.calls === 1) return 'join';
    return o.canStart ? 'start' : 'none';
}

export const isFull = (people: number, limit: number | null | undefined) => limit != null && limit > 0 && people >= limit;

/** "12" or, in a room with a limit, "12/20". */
export const countText = (people: number, limit: number | null | undefined) => (limit != null && limit > 0 ? `${people}/${limit}` : String(people));

/** M:SS or H:MM:SS since an ISO time. */
export function runningTime(startIso: string, now: number): string {
    const start = new Date(startIso).getTime();
    const total = Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 1000)) : 0;
    const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), ss = String(total % 60).padStart(2, '0');
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

const NO_SUMMARIES: CallSummaries = {};
const same = (a: CallSummary | undefined, b: CallSummary) => !!a && a.live === b.live && a.people === b.people && a.mine === b.mine;

/** Live calls per channel. Returns `prev` itself while nothing in it changed, so the list is not redrawn for nothing. */
export function summarizeCalls(
    prev: CallSummaries, channels: readonly ChannelInfo[], calls: Record<string, HuddleCallInfo[]>, voice: Record<string, string[]>,
    myCallId: string | null, myVoiceChannelId: string | null,
): CallSummaries {
    const out: Record<string, CallSummary> = {};
    let n = 0, changed = false;
    for (const c of channels) {
        let s: CallSummary | null = null;
        if (c.kind === 'huddle') {
            const list = calls[c.channel_id];
            // `people` is only 0 or 1 here: the list needs "is anybody there", and a head count would redraw it on every join.
            if (list?.length) s = { live: list.length, people: list.some(x => x.participants.length > 0) ? 1 : 0, mine: !!myCallId && list.some(x => x.call_id === myCallId) };
        } else if (c.kind === 'voice') {
            const mine = myVoiceChannelId === c.channel_id, there = (voice[c.channel_id]?.length ?? 0) > 0;
            if (mine || there) s = { live: 1, people: there ? 1 : 0, mine };
        }
        if (!s) continue;
        n++;
        const old = prev[c.channel_id];
        if (same(old, s)) out[c.channel_id] = old;
        else { out[c.channel_id] = s; changed = true; }
    }
    if (!changed && Object.keys(prev).length === n) return prev;
    return n ? out : NO_SUMMARIES;
}

/** Live calls inside a folded category, and the channels in it that hold MY call (they stay on screen). */
export function foldedCalls(channelIds: readonly string[], sums: CallSummaries): { live: number; mine: string[] } {
    let live = 0;
    const mine: string[] = [];
    for (const id of channelIds) {
        const s = sums[id];
        if (!s) continue;
        live += s.live;
        if (s.mine) mine.push(id);
    }
    return { live, mine };
}

/** Same keys, same values: keep the old object (names of calls are recomputed on every presence change). */
export function keepIfSame<T>(prev: Record<string, T>, next: Record<string, T>): Record<string, T> {
    const k = Object.keys(next);
    return k.length === Object.keys(prev).length && k.every(x => Object.is(prev[x], next[x])) ? prev : next;
}
