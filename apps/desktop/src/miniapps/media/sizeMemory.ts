/**
 * What an app told the host about its own layout (where the video goes, how much room it needs) was measured at one
 * size of its box. When the box changes size (leaving full size), the app answers a moment later, and until then the
 * old numbers would draw the video at the old size. So the host remembers what the app said at each size and, for that
 * moment, uses what it said the last time the box was this size.
 */
import { useEffect, useState } from 'react';

/** How long the remembered value stands in. An app that says nothing new after this meant what it said last. */
export const ANSWER_MS = 1_500;
const SIZES_KEPT = 8;

export class SizeMemory<T> {
    private value: T | undefined;
    private saidAt = '';
    private size = '';
    private since = 0;
    private readonly bySize = new Map<string, T>();

    /** `value`: the app's latest word; `size`: the box now ('' = no box). `until`: when to ask again, if standing in. */
    pick(value: T, size: string, now: number): { value: T; until: number | null } {
        if (!size) return { value, until: null };
        if (size !== this.size) { this.size = size; this.since = now; }
        if (value !== this.value) {
            this.value = value;
            this.saidAt = size;
            // Nothing (null or 0) means the app gave the choice back: what it said before is over.
            if (!value) this.bySize.clear();
            else {
                this.bySize.delete(size);
                this.bySize.set(size, value);
                if (this.bySize.size > SIZES_KEPT) this.bySize.delete(this.bySize.keys().next().value!);
            }
        }
        const before = this.bySize.get(size);
        if (size === this.saidAt || before === undefined || now - this.since >= ANSWER_MS) return { value, until: null };
        return { value: before, until: this.since + ANSWER_MS };
    }
}

export function useForThisSize<T>(value: T, size: string): T {
    const [memory] = useState(() => new SizeMemory<T>());
    const [, again] = useState(0);
    const picked = memory.pick(value, size, Date.now());
    useEffect(() => {
        if (picked.until === null) return;
        const id = setTimeout(() => again((n) => n + 1), Math.max(0, picked.until - Date.now()));
        return () => clearTimeout(id);
    }, [picked.until]);
    return picked.value;
}
