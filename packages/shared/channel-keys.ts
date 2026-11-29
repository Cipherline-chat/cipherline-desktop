/**
 * Channel Sender-Key plumbing contracts shared by the API and the clients.
 * Types and constants only. Design note: docs/plans/signin-keys-server-side.md.
 */

/** One channel's viewer answer, the same shape as `GET /servers/:sid/channels/:cid/viewers`. */
export type ChannelViewersAnswer =
    | { all: true }
    | { all: false; user_ids: string[] };

/**
 * Most distinct channel ids one `GET /v1/servers/:sid/channel-viewers?ids=` may name.
 * A larger list is a 400; split it client-side.
 */
export const CHANNEL_VIEWERS_BATCH_MAX = 50;

/**
 * `GET /v1/servers/:sid/channel-viewers?ids=a,b,c`
 *
 * `viewers` holds an answer for every requested channel the caller can VIEW.
 * `refused` lists every other requested id. Missing, in another server, of a
 * hidden kind, or not viewable all look the same, exactly like the per-channel
 * route's single 403, so the batch cannot probe whether a hidden channel exists.
 */
export interface ChannelViewersBatchResponse {
    viewers: Record<string, ChannelViewersAnswer>;
    refused: string[];
}

/**
 * One entry of `GET /servers/:sid/key-epochs` → `[{ channel_id, epochs: KeyEpochEntry[] }]`.
 *
 * `undistributed: true` (absent otherwise): no device was ever handed this epoch
 * and no stored message is encrypted under it, and a newer epoch has existed
 * for 10+ minutes. Asking for it can never be answered and could never decrypt
 * anything, so clients must not request it or count it as a history gap.
 */
export interface KeyEpochEntry {
    epoch: number;
    fingerprint_b64: string | null;
    created_at: string;
    undistributed?: true;
}
