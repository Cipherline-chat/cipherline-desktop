/**
 * Where the rows only this member sees (a bot's private replies, its failed commands) sit in a channel feed: at
 * their own time, so a message sent afterwards goes BELOW them. The ones newer than every message are left for the
 * channel tail.
 */
export interface PlacedRow {
    /** When the row is from (ms). */
    ms: number;
    /** False for rows that draw nothing (reaction markers, the hidden rows of a collapsed run). */
    visible: boolean;
    /** Still on its way: its time is this device's clock, and it is the newest thing here. */
    sending: boolean;
}

/** `before.get(i)`: the private items drawn just above row `i`, oldest first. The rest belong at the tail. */
export function placePrivate<T extends { at: number }>(rows: readonly PlacedRow[], items: readonly T[]): Map<number, T[]> {
    const before = new Map<number, T[]>();
    for (const item of [...items].sort((a, b) => a.at - b.at)) {
        const i = rows.findIndex((r) => r.visible && (r.sending || r.ms > item.at));
        if (i < 0) continue;
        const list = before.get(i);
        if (list) list.push(item);
        else before.set(i, [item]);
    }
    return before;
}
