/**
 * Which earlier message a chat row may group under (hiding its avatar, name
 * and timestamp header).
 *
 * Only the row directly above counts. Any row that is not an ordinary message
 * BREAKS the run, so the next message shows its full header again:
 *   - a system row ("X joined the server", "X started a call", a key-wait
 *     placeholder), and
 *   - the call bar (`call_key`).
 * Skipping over system rows used to make the message after one look like a
 * headless "ghost" line hanging under the join notice (owner, 2026-11-28).
 *
 * Hidden system rows are filtered out of the list before this runs, so they
 * never break a run.
 */
const RUN_BREAKING_TYPES = new Set(['system', 'call_key']);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- chat rows are the untyped REST/WS message shape used throughout ChatPane
export function groupPredecessor<T = any>(rows: readonly T[], index: number): T | null {
    if (index <= 0) return null;
    const prev = rows[index - 1];
    if (!prev) return null;
    const type = (prev as { content?: { type?: string } | null }).content?.type;
    if (type && RUN_BREAKING_TYPES.has(type)) return null;
    return prev;
}
