/** Pure: move the item at `from` to index `to` (clamped into the list). Out-of-range `from` returns a copy unchanged. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
    if (from < 0 || from >= list.length) return [...list];
    const t = Math.max(0, Math.min(list.length - 1, to));
    const out = [...list];
    const [x] = out.splice(from, 1);
    out.splice(t, 0, x);
    return out;
}
