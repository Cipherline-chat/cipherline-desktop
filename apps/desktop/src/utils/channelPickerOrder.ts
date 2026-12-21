/**
 * Channel pickers in settings (welcome card channel, trap channel, mod log, automations ...) list channels in the order the server's own
 * channel list shows them: channels outside any category first, then each category in its position, each channel in its position inside it.
 * They used to come back in database order, which put #mod-log between #welcome and #rules (server settings audit 2026-12-19).
 */
export interface OrderableChannel { channel_id: string; position?: number | null; parent_category_id?: string | null }
export interface OrderableCategory { category_id: string; position?: number | null }

export function inServerOrder<C extends OrderableChannel>(channels: readonly C[], categories: readonly OrderableCategory[] | null | undefined): C[] {
    const catPos = new Map((categories ?? []).map(c => [c.category_id, c.position ?? 0]));
    const key = (c: C): [number, number] => [c.parent_category_id && catPos.has(c.parent_category_id) ? catPos.get(c.parent_category_id)! : -Infinity, c.position ?? 0];
    return channels.map((c, i) => ({ c, i })).sort((a, b) => {
        const [ga, pa] = key(a.c), [gb, pb] = key(b.c);
        return ga - gb || pa - pb || a.i - b.i;
    }).map(x => x.c);
}
