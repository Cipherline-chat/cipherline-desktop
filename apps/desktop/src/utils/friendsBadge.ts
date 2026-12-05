/**
 * Reconciling the Friends rail badge with the server's pending list.
 *
 * `unreadFriends` is a locally tallied, persisted counter: +1 per
 * `friend:request` event and +1 per `friend:accepted` notice. It is cleared only
 * by opening the Friends tab. It used to be raised-only, so a request that was
 * declined / cancelled / accepted on ANOTHER device (or while this client was
 * closed, so the removal event was never seen) kept its +1 forever: the phone
 * showed no pending request while desktop still said "1".
 *
 * The server's `pending_incoming` list is the truth for the request half of the
 * tally. Every valid friends payload therefore CAPS the badge at
 * `pending_incoming.length + acceptedNotices`, where `acceptedNotices` is the
 * number of "someone accepted you" notices seen this session (those have no
 * server-side list to compare against). Never raises; the event path and the
 * reconnect floor in Dashboard do that.
 */
export function reconcileFriendsBadge(
    prev: number,
    pendingIncomingCount: number,
    acceptedNotices: number,
): number {
    const ceiling = Math.max(0, pendingIncomingCount) + Math.max(0, acceptedNotices);
    return prev > ceiling ? ceiling : prev;
}
