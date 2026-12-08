/**
 * Gateway -> window event for the CLOUD AI connector (docs/plans/cloud-mcp.md section 5). Zero imports: useRealtime pulls this in at boot.
 *
 * `ai:change_set {id, status}` is a POLL TRIGGER sent to every device of the user when a change set is requested, claimed, finished, rejected,
 * expired or discarded. It is content-free; CloudReviewHost refetches the waiting list. Malformed payloads are dropped, never guessed at.
 */
export const AI_CHANGE_SET_EVENT = 'cipherline:ai-change-set';

export interface AiChangeSetEventDetail { id: string; status: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseAiChangeSetEvent(data: unknown): AiChangeSetEventDetail | null {
    const d = data as Record<string, unknown> | null | undefined;
    if (!d || typeof d.id !== 'string' || !UUID.test(d.id)) return null;
    const status = typeof d.status === 'string' && /^[a-z_]{1,32}$/.test(d.status) ? d.status : '';
    return { id: d.id.toLowerCase(), status };
}
