/** Bridge and API error codes (contract §6.5, §7.4, §7.5, §11.5). */
import { ABILITY_ERRORS } from './abilities';

export const MiniappErrorCodes = [
    'MINIAPP_BAD_REQUEST',
    'MINIAPP_TOO_LARGE',
    'MINIAPP_RATE_LIMITED',
    'MINIAPP_NOT_ALLOWED',
    'MINIAPP_NO_CONSENT',
    'MINIAPP_STORAGE_FULL',
    'MINIAPP_OFFLINE',
    'MINIAPP_NOT_FOUND',
    'MINIAPP_UNSUPPORTED',
    'MINIAPP_INTERNAL',
    /** §16: the topic holds its 10,000 events. */
    'MINIAPP_TOPIC_FULL',
    /** §16: nobody has set the form up yet, so there is no one an answer could be sealed to. */
    'MINIAPP_INBOX_NOT_READY',
    /** §16: the member closed a host sheet without confirming. */
    'MINIAPP_CANCELLED',
    /** §26: somebody else saved this restricted form since it was read: read it again. */
    'MINIAPP_INBOX_DOC_CHANGED',
    /** §19: the room is closed for good / holds as many people as it can / only takes people with its invite link. */
    'MINIAPP_ROOM_ENDED',
    'MINIAPP_ROOM_FULL',
    'MINIAPP_ROOM_CLOSED',
    /** §19: this member already runs as many rooms as one person can. */
    'MINIAPP_ROOM_LIMIT',
    // Verification (contract §18.3): the API's own codes, passed on to the app as they are.
    'VERIFY_OFF', 'VERIFY_STALE', 'VERIFY_WAIT', 'VERIFY_LOCKED', 'VERIFY_NOT_NOW', 'VERIFY_CONFIG_STALE', 'VERIFY_BAD_CONFIG', 'VERIFY_SELF', 'VERIFY_INBOX_NOT_READY',
    // §32-§42 (abilities/)
    ...ABILITY_ERRORS,
] as const;
export type MiniappErrorCode = typeof MiniappErrorCodes[number];

/** API-only codes (HTTP bodies, never on the bridge). */
export const MiniappApiErrorCodes = [
    'MINIAPPS_NOT_AVAILABLE',
    'MINIAPP_SNAPSHOT_EXISTS',
    'MINIAPP_SNAPSHOT_NEEDED',
    'MINIAPP_DISABLED',
    /** §16 inbox: the reader list or key moved on (the host fetches it again), closed, or a limit. */
    'MINIAPP_INBOX_KEY_CHANGED',
    'MINIAPP_INBOX_CLOSED',
    'MINIAPP_INBOX_LIMIT',
    'MINIAPP_INBOX_FULL',
    /** §31: the ability is switched off for everybody. */
    'MINIAPP_ABILITY_OFF',
    'MINIAPP_OWN_ON_PHONE_OFF',
] as const;
export type MiniappApiErrorCode = typeof MiniappApiErrorCodes[number];

export const isMiniappErrorCode = (v: unknown): v is MiniappErrorCode =>
    typeof v === 'string' && (MiniappErrorCodes as readonly string[]).includes(v);

export class MiniappError extends Error {
    constructor(public readonly code: MiniappErrorCode, message?: string) {
        super(message ?? code);
        this.name = 'MiniappError';
    }
}
