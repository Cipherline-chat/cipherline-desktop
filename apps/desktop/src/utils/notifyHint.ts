/**
 * The `x-notify: 0` sender hint on POST /messages/send (API: messages.controller). The relay cannot read an envelope, so only the
 * sender can say "this announces nothing": the relay then wakes an iPhone with the notification extension SILENTLY instead of
 * with a visible alert, which (without Apple's filtering entitlement) could only end as the "You're all caught up" placeholder.
 *
 * Same set as the phone core's `content::announces_nothing`: content no recipient banner ever shows. A reaction that ADDS rings in
 * a DM, so it keeps the alert; every timeline type and anything unknown keeps it too. A call key is NOT here: the first one is the
 * call invitation (and the "started a call" row), and a rotation keeps live audio decrypting, so neither may ride a silent wake iOS can drop. An API that predates the hint ignores it.
 */
const SILENT_TYPES = new Set([
    'edit', 'delete', 'pin', 'channel_key', 'profile_update', 'near_offer', 'near_answer', 'near_msg',
]);

export function announcesNothing(content: unknown): boolean {
    if (!content || typeof content !== 'object') return false;
    const c = content as { type?: unknown; action?: unknown };
    if (typeof c.type !== 'string') return false;
    if (c.type === 'reaction') return c.action === 'remove';
    return SILENT_TYPES.has(c.type);
}

/** Spread into the request headers: `{ 'x-notify': '0' }` or nothing. */
export function notifyHintHeaders(content: unknown): Record<string, string> {
    return announcesNothing(content) ? { 'x-notify': '0' } : {};
}
