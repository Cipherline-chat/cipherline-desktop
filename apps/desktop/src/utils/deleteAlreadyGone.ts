/**
 * A channel-message delete the server answers with 404 "Target message not
 * found in this channel" means the row is already gone server-side (an import
 * author's rows hard-deleted, a message removed by someone else, expired). The
 * device's cached copy is stale, so the right outcome is to drop it locally and
 * show no error. "Channel not found" (a different 404) and every other status
 * keep today's behaviour.
 */
export function isDeleteTargetAlreadyGone(err: unknown, content: { type?: unknown } | null | undefined): boolean {
    if (content?.type !== 'delete') return false;
    const resp = (err as { response?: { status?: unknown; data?: { message?: unknown } } } | null)?.response;
    if (!resp || resp.status !== 404) return false;
    const message = resp.data?.message;
    const text = Array.isArray(message) ? message.join(' ') : typeof message === 'string' ? message : '';
    return !/^channel not found/i.test(text.trim());
}
