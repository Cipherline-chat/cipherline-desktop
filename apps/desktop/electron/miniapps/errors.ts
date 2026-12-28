/**
 * Apps (code name "miniapps") host errors. Codes follow contract §1 (`MINIAPP_*`).
 * No `electron` import: every module in this folder except `register.ts`,
 * `frame-guards.ts` (install half) and `ipc.ts` is unit-testable under Vitest.
 */
export type MiniappErrorCode =
    | 'MINIAPP_BAD_RELEASE'
    | 'MINIAPP_BAD_SIGNATURE'
    | 'MINIAPP_UNKNOWN_KEY'
    | 'MINIAPP_REVOKED'
    | 'MINIAPP_HASH_MISMATCH'
    | 'MINIAPP_TOO_LARGE'
    | 'MINIAPP_NOT_CACHED'
    | 'MINIAPP_BAD_INPUT'
    | 'MINIAPP_NO_KEY'
    | 'MINIAPP_BAD_RECORD'
    | 'MINIAPP_TOO_MANY_FRAMES'
    | 'MINIAPP_FETCH_FAILED'
    /** A self-hosted app's files would come from a host the member has not agreed to (hosting.md section 2). */
    | 'MINIAPP_HOST_CONSENT'
    /** S5: an unreviewed install's release is signed by a different key than the one pinned on this device. */
    | 'MINIAPP_KEY_CHANGED'
    /** S5: a connected app lists a domain the server's admin did not approve. */
    | 'MINIAPP_DOMAINS_NOT_APPROVED'
    /** The server offered an older release than this device already ran for the install (release-floor.ts). */
    | 'MINIAPP_OLDER_RELEASE'
    /** §16 inbox: the reader list does not verify (or goes back), moved on since it was shown, or holds no key for us. */
    | 'MINIAPP_INBOX_CHAIN'
    | 'MINIAPP_INBOX_KEY_CHANGED'
    | 'MINIAPP_INBOX_NOT_READY'
    // §32 files and transfers
    | 'MINIAPP_BAD_HANDLE'
    | 'MINIAPP_SITE_NOT_APPROVED'
    | 'MINIAPP_TRANSFER_FAILED'
    | 'MINIAPP_RATE_LIMITED'
    | 'MINIAPP_NOT_ALLOWED';

export class MiniappHostError extends Error {
    readonly code: MiniappErrorCode;
    constructor(code: MiniappErrorCode, message: string) {
        super(`[${code}] ${message}`);
        this.code = code;
        this.name = 'MiniappHostError';
    }
}
