/**
 * Should the middle pane leave the channel it is showing? Yes only when that server's channel list HAS loaded, is not
 * being re-fetched right now, the open channel WAS in that list earlier, and is not in it any more (lost VIEW_CHANNEL,
 * deleted, moved out of view).
 * `visibleIds` is `null` until the list first loads: never leave then. `wasListed` matters because a channel can be opened
 * AHEAD of the list: a channel just created with its own permissions is opened before the list re-fetch brings it in, and
 * leaving it then would bounce the creator out of the channel they just made. The list state is replaced whole by each
 * fetch, so a "mid-refetch" list is the old one, never a half-empty one; `refetching` is a second guard for that moment.
 */
export function shouldLeaveActiveChannel(
    activeId: string | null | undefined,
    visibleIds: ReadonlySet<string> | readonly string[] | null | undefined,
    refetching: boolean,
    wasListed: boolean,
): boolean {
    if (!activeId || !visibleIds || refetching || !wasListed) return false;
    const has = Array.isArray(visibleIds) ? (visibleIds as readonly string[]).includes(activeId) : (visibleIds as ReadonlySet<string>).has(activeId);
    return !has;
}
