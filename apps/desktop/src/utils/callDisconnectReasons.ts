import { DisconnectReason } from 'livekit-client';
import { t } from '../i18n';

/**
 * callDisconnectReasons — maps LiveKit's DisconnectReason enum to a message
 * a user can actually act on, and a rough "was this something the app
 * should try to recover from" classification.
 *
 * Before this, `onDisconnected` on <LiveKitRoom> ignored its `reason`
 * argument entirely — every disconnect (kicked by a moderator, room
 * closed, reconnect exhausted after ~38s, a second device answering the
 * same call, a token expiring) fell through to the exact same generic
 * "call ended" teardown, with no way for the user to tell "you left" from
 * "your connection gave up" from "someone kicked you."
 */

export type DisconnectMessageKind = 'info' | 'warning' | 'error';

export interface DisconnectMessage {
    title: string;
    message: string;
    kind: DisconnectMessageKind;
}

/**
 * Table-driven so every enum value maps to something deliberate rather than
 * falling through a catch-all — see callDisconnectReasons.test.ts, which
 * asserts every DisconnectReason value has an entry here.
 */
const REASON_MESSAGES: Record<DisconnectReason, DisconnectMessage> = {
    [DisconnectReason.UNKNOWN_REASON]: {
        get title() { return t('Call ended'); },
        get message() { return t('The call ended.'); },
        kind: 'info',
    },
    [DisconnectReason.CLIENT_INITIATED]: {
        // The normal "you clicked leave" path — no banner needed, callers
        // should generally skip showing anything for this one.
        get title() { return t('You left the call'); },
        get message() { return t('You left the call.'); },
        kind: 'info',
    },
    [DisconnectReason.DUPLICATE_IDENTITY]: {
        // Fallback path for the multi-device answer race (see Phase H's
        // dedicated call:answered_elsewhere event) — this fires if that
        // event is ever missed, so the user still gets SOME explanation
        // instead of an unexplained disconnect.
        get title() { return t('Answered on another device'); },
        get message() { return t('This call was answered on one of your other devices.'); },
        kind: 'info',
    },
    [DisconnectReason.SERVER_SHUTDOWN]: {
        get title() { return t('Server restarted'); },
        get message() { return t('The call server restarted. Try rejoining in a moment.'); },
        kind: 'warning',
    },
    [DisconnectReason.PARTICIPANT_REMOVED]: {
        get title() { return t('Removed from call'); },
        get message() { return t('You were removed from this call by a moderator.'); },
        kind: 'warning',
    },
    [DisconnectReason.ROOM_DELETED]: {
        get title() { return t('Call ended'); },
        get message() { return t('This call no longer exists.'); },
        kind: 'info',
    },
    [DisconnectReason.STATE_MISMATCH]: {
        get title() { return t('Connection lost'); },
        get message() { return t('Your connection got out of sync and couldn\'t recover. Try rejoining.'); },
        kind: 'error',
    },
    [DisconnectReason.JOIN_FAILURE]: {
        get title() { return t('Couldn\'t join the call'); },
        get message() { return t('Something went wrong joining this call. Try again.'); },
        kind: 'error',
    },
    [DisconnectReason.MIGRATION]: {
        get title() { return t('Call migrating'); },
        get message() { return t('The call is moving to a different server — reconnecting automatically.'); },
        kind: 'info',
    },
    [DisconnectReason.SIGNAL_CLOSE]: {
        get title() { return t('Connection lost'); },
        get message() { return t('Lost the connection and couldn\'t reconnect. Check your network and try rejoining.'); },
        kind: 'error',
    },
    [DisconnectReason.ROOM_CLOSED]: {
        get title() { return t('Call ended'); },
        get message() { return t('This call has ended.'); },
        kind: 'info',
    },
    [DisconnectReason.USER_UNAVAILABLE]: {
        get title() { return t('Couldn\'t connect'); },
        get message() { return t('You couldn\'t be reached for this call.'); },
        kind: 'warning',
    },
    [DisconnectReason.USER_REJECTED]: {
        get title() { return t('Call declined'); },
        get message() { return t('The call was declined.'); },
        kind: 'info',
    },
    [DisconnectReason.SIP_TRUNK_FAILURE]: {
        get title() { return t('Call failed'); },
        get message() { return t('The call failed to connect. Try again.'); },
        kind: 'error',
    },
    [DisconnectReason.CONNECTION_TIMEOUT]: {
        get title() { return t('Connection timed out'); },
        get message() { return t('Couldn\'t reconnect in time. Check your network and try rejoining.'); },
        kind: 'error',
    },
    [DisconnectReason.MEDIA_FAILURE]: {
        get title() { return t('Media error'); },
        get message() { return t('A media error interrupted the call. Try rejoining.'); },
        kind: 'error',
    },
    [DisconnectReason.AGENT_ERROR]: {
        get title() { return t('Call error'); },
        get message() { return t('Something went wrong with the call.'); },
        kind: 'error',
    },
};

const FALLBACK: DisconnectMessage = {
    get title() { return t('Call ended'); },
    get message() { return t('The call ended.'); },
    kind: 'info',
};

export function mapDisconnectReasonToUserMessage(reason: DisconnectReason | undefined): DisconnectMessage {
    if (reason === undefined) return FALLBACK;
    return REASON_MESSAGES[reason] ?? FALLBACK;
}

/**
 * Whether this disconnect reason represents something the app's own retry
 * logic (as opposed to LiveKit's already-exhausted internal reconnect)
 * could plausibly recover from by offering a "rejoin" action, vs. a
 * definitively terminal state (kicked, declined, room gone) where rejoining
 * would just fail again or isn't appropriate.
 */
export function isRecoverableDisconnect(reason: DisconnectReason | undefined): boolean {
    if (reason === undefined) return false;
    switch (reason) {
        case DisconnectReason.SERVER_SHUTDOWN:
        case DisconnectReason.STATE_MISMATCH:
        case DisconnectReason.JOIN_FAILURE:
        case DisconnectReason.SIGNAL_CLOSE:
        case DisconnectReason.CONNECTION_TIMEOUT:
        case DisconnectReason.MEDIA_FAILURE:
        case DisconnectReason.SIP_TRUNK_FAILURE:
        case DisconnectReason.AGENT_ERROR:
            return true;
        default:
            return false;
    }
}
