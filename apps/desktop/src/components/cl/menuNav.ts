/**
 * Keyboard + selection logic shared by `ClMenu` / `ClFilterMenu`. Pure, so it is unit-tested.
 */

/** Next focus index for an arrow-key menu. `-1` means "nothing focused yet". Wraps; empty list -> -1. */
export function nextMenuIndex(current: number, key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End', count: number): number {
    if (count <= 0) return -1;
    if (key === 'Home') return 0;
    if (key === 'End') return count - 1;
    if (current < 0) return key === 'ArrowDown' ? 0 : count - 1;
    return key === 'ArrowDown' ? (current + 1) % count : (current - 1 + count) % count;
}

export interface MenuOption {
    value: string;
    label: string;
    /** One-line explanation shown under the label (SPEC 4.3: category menus describe themselves). */
    description?: string;
    /** Count shown at the right (audit facet counts). */
    count?: number;
    /** Extra words the search also matches (aliases). */
    keywords?: string;
}

/** Menus with this many options or more get a search field (SPEC 2.1: "searchable at 8+ items"). */
export const SEARCHABLE_AT = 8;
export const shouldSearch = (n: number): boolean => n >= SEARCHABLE_AT;

/** Case-insensitive, all-words match over label, description and keywords. */
export function filterOptions<T extends MenuOption>(options: readonly T[], query: string): T[] {
    const words = query.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [...options];
    return options.filter(o => {
        const hay = `${o.label} ${o.description ?? ''} ${o.keywords ?? ''}`.toLowerCase();
        return words.every(w => hay.includes(w));
    });
}

export function toggleValue(selected: readonly string[], value: string): string[] {
    return selected.includes(value) ? selected.filter(v => v !== value) : [...selected, value];
}

/**
 * The text a filter pill shows: its plain name when nothing is picked, the option's name for one pick
 * ("Members"), "2 categories" for several (`noun` is the plural: "categories").
 */
export function pillText(label: string, options: readonly MenuOption[], selected: readonly string[], noun?: string): string {
    if (!selected.length) return label;
    if (selected.length === 1) return options.find(o => o.value === selected[0])?.label ?? label;
    return `${selected.length} ${noun ?? 'selected'}`;
}
