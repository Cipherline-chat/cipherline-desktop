/**
 * The "Apps" category the API makes on first install stays after a member loses sight of every app channel in it
 * (apps access off, or a tester list that does not include them): the API hides the app channels, not the category,
 * so they would see an empty "Apps" header. This hides that header, and only that one: a top-level category named
 * "Apps" with nothing in it (no channel of any kind, no divider, no sub-category) is dropped from the tree for a
 * member who cannot manage channels, or when the apps feature is not usable for them. A manager who can use apps keeps
 * it (they may be about to install into it), and every other empty category is untouched.
 */
interface Cat { category_id: string; name: string; parent_category_id?: string | null }
interface InCat { parent_category_id?: string | null }

export function hideEmptyAppsCategories<C extends Cat>(
    categories: C[],
    channels: InCat[],
    dividers: InCat[],
    opts: { canManage: boolean; appsUsable: boolean },
): C[] {
    if (opts.canManage && opts.appsUsable) return categories;
    const used = new Set<string>();
    for (const x of channels) if (x.parent_category_id) used.add(x.parent_category_id);
    for (const x of dividers) if (x.parent_category_id) used.add(x.parent_category_id);
    for (const c of categories) if (c.parent_category_id) used.add(c.parent_category_id);
    const out = categories.filter(c => !(c.name.trim().toLowerCase() === 'apps' && !c.parent_category_id && !used.has(c.category_id)));
    return out.length === categories.length ? categories : out;
}
