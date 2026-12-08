/** Shared shapes of an AI change-set review and of the batch ops that plan and apply one (cloudReviews.ts, batchOps.ts). */

/** One change set waiting for the user's review. `payload` is what the renderer's dry run returned (see batchModel.ts). */
export interface McpReview {
    change_set_id: string;
    session_id: number;
    client: string;
    code: string;
    server_id: string | null;
    new_server: boolean;
    note: string | null;
    payload: Record<string, unknown>;
    fingerprint: string;
    requested_at: number;
    expires_at: number;
    seq: number;
    replanned: boolean;
    item_count: number;
    /**
     * Set when this review replaced the one on screen because the PERSON answered a decision in it ("Keep yours" / "Use the assistant's"): the
     * fingerprint of that review. The window then stays open as it is (open dropdowns, scroll, ticks of items that are still there); any other new
     * fingerprint (another change set, or a re-plan because the server changed) starts the window over.
     */
    answered_from?: string;
}
export type McpDecideResult = { ok: boolean; code?: 'UNKNOWN' | 'NOT_AWAITING' | 'STALE_REVIEW' | 'BAD_SELECTION' };
export type McpExecEnvelope = { ok: true; data: unknown } | { ok: false; status: number; code?: string };
