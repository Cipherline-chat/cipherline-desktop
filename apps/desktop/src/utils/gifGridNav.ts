/**
 * Keyboard navigation for the GIF picker grid. Pure so it can be tested
 * without a DOM.
 *
 * Returns the index focus should move to, `'search'` when focus should go back
 * up to the search box (ArrowUp from the first row), or `null` when the key is
 * not a navigation key for the grid.
 */
export type GridMove = number | 'search' | null;

export function nextGridIndex(current: number, key: string, count: number, columns: number): GridMove {
    if (count <= 0 || columns <= 0) return null;
    const i = Math.min(Math.max(current, 0), count - 1);
    switch (key) {
        case 'ArrowRight': return Math.min(i + 1, count - 1);
        case 'ArrowLeft': return Math.max(i - 1, 0);
        case 'ArrowDown': {
            const next = i + columns;
            // On a ragged last row, drop to the last item rather than stopping.
            if (next < count) return next;
            const lastRowStart = count - (count % columns || columns);
            return i < lastRowStart ? count - 1 : i;
        }
        case 'ArrowUp': return i - columns >= 0 ? i - columns : 'search';
        case 'Home': return 0;
        case 'End': return count - 1;
        case 'PageDown': return Math.min(i + columns * 3, count - 1);
        case 'PageUp': return Math.max(i - columns * 3, 0);
        default: return null;
    }
}

/**
 * The same moves over a grid split into sections (Favorites, then each
 * folder): every section starts a new row, so ArrowDown/ArrowUp cross into
 * the next/previous section at the same column (or its last tile), like the
 * sticker picker. Indexes are flat across all sections, in order.
 */
export function nextSectionedIndex(current: number, key: string, sizes: readonly number[], columns: number): GridMove {
    const count = sizes.reduce((a, b) => a + b, 0);
    if (count <= 0 || columns <= 0) return null;
    const i = Math.min(Math.max(current, 0), count - 1);
    // Locate i: section s, offset o within it.
    const starts: number[] = [];
    let acc = 0;
    for (const n of sizes) { starts.push(acc); acc += n; }
    let s = 0;
    while (s < sizes.length - 1 && i >= starts[s] + sizes[s]) s++;
    const o = i - starts[s];
    const col = o % columns;
    const nonEmpty = (from: number, step: 1 | -1): number => {
        for (let k = from; k >= 0 && k < sizes.length; k += step) if (sizes[k] > 0) return k;
        return -1;
    };
    switch (key) {
        case 'ArrowDown': {
            if (o + columns < sizes[s]) return i + columns;
            // A ragged last row of this section: drop to its last tile first.
            const lastRowStart = sizes[s] - (sizes[s] % columns || columns);
            if (o < lastRowStart) return starts[s] + sizes[s] - 1;
            const t = nonEmpty(s + 1, 1);
            if (t === -1) return i;
            return starts[t] + Math.min(col, sizes[t] - 1);
        }
        case 'ArrowUp': {
            if (o - columns >= 0) return i - columns;
            const t = nonEmpty(s - 1, -1);
            if (t === -1) return 'search';
            const lastRow = Math.floor((sizes[t] - 1) / columns) * columns;
            return starts[t] + Math.min(lastRow + col, sizes[t] - 1);
        }
        default:
            return nextGridIndex(i, key, count, columns);
    }
}
