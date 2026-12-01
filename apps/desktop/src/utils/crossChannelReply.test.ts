import { describe, it, expect } from 'vitest';
import { Permissions } from '@cipherline/shared';
import {
    CROSS_REPLY_CODES, HIDDEN_REPLY_LINE, canReadChannel, canReplyElsewhere, classifyOriginalFetch, crossQuoteView,
    crossReplySendError, replyModeFor, replySourceOf, replyWireFields, shouldKeepPendingReply, type PendingReply,
} from './crossChannelReply';
import { sendFailureReason } from './pendingSend';

const S1 = 'server-1', S2 = 'server-2';
const ANN = '20000000-0000-4000-8000-00000000000a';
const GEN = '20000000-0000-4000-8000-00000000000b';
const STAFF = '20000000-0000-4000-8000-00000000000c';
const pending: PendingReply = { serverId: S1, channelId: ANN, messageId: 'm-1', authorName: 'mira', snippet: 'Server maintenance tonight' };
const ALL = (Permissions.VIEW_CHANNEL | Permissions.READ_MESSAGE_HISTORY | Permissions.SEND_MESSAGES).toString();
const READ_ONLY = (Permissions.VIEW_CHANNEL | Permissions.READ_MESSAGE_HISTORY).toString();
const axiosErr = (status: number, data: unknown = {}) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });

describe('replyModeFor: how the picked reply applies to the channel on screen', () => {
    it('in its own channel it is today\'s reply', () => {
        expect(replyModeFor(pending, { serverId: S1, channelId: ANN })).toEqual({ kind: 'same', messageId: 'm-1' });
    });
    it('in another channel of the same server it follows (cross)', () => {
        expect(replyModeFor(pending, { serverId: S1, channelId: GEN })).toEqual({ kind: 'cross', reply: pending });
    });
    it('in another server, or with nothing open, it does not apply', () => {
        expect(replyModeFor(pending, { serverId: S2, channelId: 'x' })).toEqual({ kind: 'none' });
        expect(replyModeFor(pending, { serverId: S1, channelId: null })).toEqual({ kind: 'none' });
        expect(replyModeFor(null, { serverId: S1, channelId: GEN })).toEqual({ kind: 'none' });
    });
});

describe('shouldKeepPendingReply: the reply survives only inside its server (state transitions)', () => {
    const view = (over: Partial<Parameters<typeof shouldKeepPendingReply>[1]> = {}) =>
        ({ tab: 'servers', serverId: S1, channelServerId: S1, dmOpen: false, ...over });
    it('kept: another channel of the same server; the server view with no channel picked yet', () => {
        expect(shouldKeepPendingReply(pending, view())).toBe(true);
        expect(shouldKeepPendingReply(pending, view({ channelServerId: null }))).toBe(true);
    });
    it('cancelled: a different server, a DM, Home, any other tab', () => {
        expect(shouldKeepPendingReply(pending, view({ serverId: S2, channelServerId: S2 }))).toBe(false);
        expect(shouldKeepPendingReply(pending, view({ serverId: S2, channelServerId: null }))).toBe(false);
        expect(shouldKeepPendingReply(pending, view({ dmOpen: true }))).toBe(false);
        for (const tab of ['home', 'dms', 'groups', 'friends', 'files', 'calendar']) {
            expect(shouldKeepPendingReply(pending, view({ tab }))).toBe(false);
        }
    });
    it('the channel on screen wins over a stale server view (a channel of another server = cancel)', () => {
        expect(shouldKeepPendingReply(pending, view({ serverId: S1, channelServerId: S2 }))).toBe(false);
    });
    it('a walk: pick in #announcements → #general (kept) → #staff (kept) → other server (cancelled)', () => {
        const steps = [view({ channelServerId: S1 }), view(), view({ serverId: S2, channelServerId: S2 })];
        expect(steps.map(v => shouldKeepPendingReply(pending, v))).toEqual([true, true, false]);
    });
});

describe('replyWireFields / replySourceOf: the server\'s per-reader annotation, validated at the boundary', () => {
    it('keeps a UUID source or a `true` hidden flag, drops anything else', () => {
        expect(replyWireFields({ reply_to_channel_id: ANN })).toEqual({ reply_to_channel_id: ANN });
        expect(replyWireFields({ reply_unavailable: true })).toEqual({ reply_unavailable: true });
        expect(replyWireFields({ reply_to_channel_id: 'general' })).toEqual({});
        expect(replyWireFields({ reply_to_channel_id: 42, reply_unavailable: 'yes' })).toEqual({});
        expect(replyWireFields(null)).toEqual({});
    });
    it('hidden beats a source (a malformed row naming both never shows the source)', () => {
        expect(replyWireFields({ reply_to_channel_id: ANN, reply_unavailable: true })).toEqual({ reply_unavailable: true });
    });
    it('classifies a row: cross, hidden, or same (no annotation, or naming the channel it is in)', () => {
        expect(replySourceOf({ reply_to_channel_id: ANN }, GEN)).toEqual({ kind: 'cross', channelId: ANN });
        expect(replySourceOf({ reply_unavailable: true }, GEN)).toEqual({ kind: 'hidden' });
        expect(replySourceOf({}, GEN)).toEqual({ kind: 'same' });
        expect(replySourceOf({ reply_to_channel_id: GEN }, GEN)).toEqual({ kind: 'same' });
    });
});

describe('classifyOriginalFetch', () => {
    it('row = found; tombstone or no row = deleted; 403/404 = forbidden; anything else = error', () => {
        expect(classifyOriginalFetch({ rows: [{ id: 'm-1' }] }, 'm-1')).toBe('found');
        expect(classifyOriginalFetch({ rows: [{ id: 'm-1', deleted: true }] }, 'm-1')).toBe('deleted');
        expect(classifyOriginalFetch({ rows: [] }, 'm-1')).toBe('deleted');
        expect(classifyOriginalFetch({ error: axiosErr(403) }, 'm-1')).toBe('forbidden');
        expect(classifyOriginalFetch({ error: axiosErr(404) }, 'm-1')).toBe('forbidden');
        expect(classifyOriginalFetch({ error: axiosErr(500) }, 'm-1')).toBe('error');
        expect(classifyOriginalFetch({ error: new Error('Network Error') }, 'm-1')).toBe('error');
    });
});

describe('send failures name what happened to the original', () => {
    it.each([
        [410, CROSS_REPLY_CODES.DELETED, /was deleted/],
        [404, CROSS_REPLY_CODES.NOT_FOUND, /no longer exists/],
        [403, CROSS_REPLY_CODES.SOURCE_FORBIDDEN, /no longer have access/],
        [400, CROSS_REPLY_CODES.NOT_REPLYABLE, /can't be replied to/],
        [400, CROSS_REPLY_CODES.CHANNEL_NOT_ALLOWED, /can't reply to that message here/],
    ])('%i %s', (status, code, re) => {
        expect(crossReplySendError(axiosErr(status, { code }))).toMatch(re);
        expect(sendFailureReason(axiosErr(status, { code }))).toMatch(re);
    });
    it('an API from before the feature (whitelist refusal of the field) says it needs a server update', () => {
        const old = axiosErr(400, { message: ['property reply_to_channel_id should not exist'] });
        expect(sendFailureReason(old)).toMatch(/server update/);
    });
    it('other errors keep their old wording (control)', () => {
        expect(crossReplySendError(axiosErr(403, { message: 'nope' }))).toBeNull();
        expect(sendFailureReason(axiosErr(403, { message: 'nope' }))).toBe("You don't have permission to send here");
    });
});

describe('canReplyElsewhere / canReadChannel', () => {
    const chans = [
        { channel_id: ANN, kind: 'text', my_permissions: READ_ONLY },
        { channel_id: 'voice', kind: 'huddle', my_permissions: ALL },
    ];
    it('Reply is offered in a read-only channel only when another TEXT channel takes posts', () => {
        expect(canReplyElsewhere(chans, ANN)).toBe(false);
        expect(canReplyElsewhere([...chans, { channel_id: GEN, kind: 'text', my_permissions: ALL }], ANN)).toBe(true);
        expect(canReplyElsewhere([...chans, { channel_id: GEN, kind: 'text' }], ANN)).toBe(true); // unknown = permissive
        expect(canReplyElsewhere([...chans, { channel_id: GEN, kind: 'text', my_permissions: 'garbage' }], ANN)).toBe(true);
        expect(canReplyElsewhere(undefined, ANN)).toBe(false);
    });
    it('reading a channel needs VIEW + READ_MESSAGE_HISTORY', () => {
        expect(canReadChannel({ my_permissions: READ_ONLY })).toBe(true);
        expect(canReadChannel({ my_permissions: Permissions.VIEW_CHANNEL.toString() })).toBe(false);
        expect(canReadChannel(null)).toBe(false);
    });
});

describe('crossQuoteView: the reader resolution states', () => {
    const lineOf = (c: unknown) => String((c as { text?: string })?.text ?? '');
    const announcements = { name: 'announcements', my_permissions: READ_ONLY };
    const original = { id: 'm-1', content: { type: 'text', text: 'Server maintenance tonight' } };

    it('VISIBLE: author, "in #announcements", the line; click opens', () => {
        const v = crossQuoteView({ source: { kind: 'cross', channelId: ANN }, channel: announcements, status: 'found', target: original, author: 'mira', lineOf })!;
        expect(v).toMatchObject({ state: 'resolved', channelName: '#announcements', author: 'mira', line: 'Server maintenance tonight', action: 'open' });
    });

    it("CAN'T SEE: the fixed line, no channel, no author, no content, no action — and nothing of the source anywhere in it", () => {
        // Even if a caller wrongly hands it everything it knows, the hidden view prints none of it.
        const v = crossQuoteView({ source: { kind: 'hidden' }, channel: { name: 'staff-secret-plans' }, status: 'found', target: original, author: 'mira', lineOf })!;
        expect(v).toEqual({ state: 'hidden', channelName: null, author: null, line: HIDDEN_REPLY_LINE, action: null, aria: HIDDEN_REPLY_LINE });
        const printed = JSON.stringify(v);
        expect(printed).not.toContain('staff-secret-plans');
        expect(printed).not.toContain('Server maintenance');
        expect(printed).not.toContain('mira');
        // Positive control: the same inputs on the visible path DO print them, so the checks above can fail.
        const visible = JSON.stringify(crossQuoteView({ source: { kind: 'cross', channelId: STAFF }, channel: { name: 'staff-secret-plans', my_permissions: READ_ONLY }, status: 'found', target: original, author: 'mira', lineOf }));
        expect(visible).toContain('staff-secret-plans');
        expect(visible).toContain('Server maintenance');
    });

    it('DELETED: names the channel (the reader can read it), says deleted, no action', () => {
        const v = crossQuoteView({ source: { kind: 'cross', channelId: ANN }, channel: announcements, status: 'deleted', lineOf })!;
        expect(v).toMatchObject({ state: 'deleted', channelName: '#announcements', line: 'Original message was deleted', action: null });
    });

    it('NO LONGER ACCESS: the channel left the reader\'s list, or the fetch was refused — no name either way', () => {
        const gone = crossQuoteView({ source: { kind: 'cross', channelId: ANN }, channel: null, status: 'idle', lineOf })!;
        expect(gone).toMatchObject({ state: 'forbidden', channelName: null, action: null });
        const refused = crossQuoteView({ source: { kind: 'cross', channelId: ANN }, channel: announcements, status: 'forbidden', lineOf })!;
        expect(refused).toMatchObject({ state: 'forbidden', channelName: null });
        const noHistory = crossQuoteView({ source: { kind: 'cross', channelId: ANN }, channel: { name: 'announcements', my_permissions: Permissions.VIEW_CHANNEL.toString() }, status: 'found', target: original, lineOf })!;
        expect(noHistory.state).toBe('forbidden');
    });

    it('LOADING / OPENING / ERROR / LOCKED (no key yet)', () => {
        const base = { source: { kind: 'cross' as const, channelId: ANN }, channel: announcements, lineOf };
        expect(crossQuoteView({ ...base, status: 'loading' })).toMatchObject({ state: 'loading', action: 'open' });
        expect(crossQuoteView({ ...base, status: 'found', target: original, opening: true })).toMatchObject({ state: 'opening' });
        expect(crossQuoteView({ ...base, status: 'error' })).toMatchObject({ state: 'error', action: 'retry' });
        const locked = crossQuoteView({ ...base, status: 'found', target: { content: { type: 'system', kind: 'encrypted' } }, author: 'mira' })!;
        expect(locked).toMatchObject({ state: 'locked', line: "Waiting for this channel's key", action: 'open' });
    });

    it('a same-channel reply is not drawn here (null): today\'s quote handles it', () => {
        expect(crossQuoteView({ source: { kind: 'same' }, channel: announcements, status: 'idle', lineOf })).toBeNull();
    });
});
