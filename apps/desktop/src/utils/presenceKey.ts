/**
 * The set of users whose presence the conversation list needs, as a stable
 * string: sorted, de-duplicated, comma-joined. The presence poll is keyed on
 * this, so an unrelated change to the conversations array does not refetch.
 */
export function presenceUserKey(conversations: ReadonlyArray<{ other_user_id?: string | null }>): string {
    const ids = new Set<string>();
    for (const c of conversations) if (c.other_user_id) ids.add(c.other_user_id);
    return [...ids].sort().join(',');
}
