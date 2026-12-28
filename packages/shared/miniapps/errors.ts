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

/**
 * Why a call was refused, next to the code (`e.reason`; added 2026-12-27, an older Cipherline sends none). A word for the
 * app to branch on; the message stays the sentence for a developer. Nothing here says anything private about a member:
 * what would (their age) is `not_for_you`, and Cipherline tells the member the rest itself.
 */
export const REFUSAL_REASONS = [
    /** The manifest did not declare the permission, or the admin did not accept it. */
    'no_capability',
    /** Needs a press just before; call it straight from a click or key press. */
    'no_click',
    /** Asked again too soon, or too often. */
    'too_fast',
    /** This member lacks an action the call needs, or only people who manage may do it. */
    'no_action',
    /** Cipherline has not reviewed this app, so nobody may do this in it. */
    'not_reviewed',
    'not_for_you',
    /** Cipherline switched this off for now; watch "features.changed". */
    'switched_off',
    /** This Cipherline (or this server) does not have it. */
    'old_version',
    /** It does not work from here: the settings page, the small floating window, this device, this video site. */
    'not_here',
    'not_in_call', 'cannot_speak', 'deafened',
    /** A form that is closed, not open yet, or over. */
    'closed',
    /** The member's or the form's limit is reached. */
    'limit',
    'not_in_room',
] as const;
export type RefusalReason = typeof REFUSAL_REASONS[number];
export const isRefusalReason = (v: unknown): v is RefusalReason => typeof v === 'string' && (REFUSAL_REASONS as readonly string[]).includes(v);

export class MiniappError extends Error {
    /** `illegal` is the SDK's own (`AppendRejected`): no host sends it. */
    readonly reason?: RefusalReason | 'illegal';
    constructor(public readonly code: MiniappErrorCode, message?: string, reason?: RefusalReason) {
        super(message ?? code);
        this.name = 'MiniappError';
        if (reason) this.reason = reason;
    }
}
