/**
 * Reply needs the right to post: in a server channel without SEND_MESSAGES the
 * hover-bar Reply button and the context-menu Reply item are hidden, and
 * beginReply refuses (owner, 2026-10-20). Source-level wiring checks, like the
 * other ChatPane wiring tests.
 *
 * Cross-channel replies (owner, 2026-11-27) widen this on purpose: in a server
 * channel you cannot post in (an announcements channel), Reply IS offered when
 * another text channel of the server takes your posts, because the reply
 * follows you there (utils/crossChannelReply.ts). With nowhere to go it stays
 * hidden, as before; DMs are unchanged.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const src = readFileSync(resolve(__dirname, 'ChatPane.tsx'), 'utf8');

describe('Reply is hidden where you cannot send', () => {
    it('derives canReplyHere from SEND_MESSAGES for server channels', () => {
        expect(src).toMatch(/const canReplyHere = canComposeInThisChat\s*&& \(!isServerChannel \|\| channelPermissions === undefined\s*\|\| !!\(channelPermissions & Permissions\.SEND_MESSAGES\)\);/);
    });
    it('canStartReply = can post here, OR (server channel with the lifted reply) another text channel takes posts', () => {
        expect(src).toMatch(/const canStartReply = !activeChat\?\.botApp && \(canReplyHere\s*\|\| \(liftedReply && canComposeInThisChat && anyOtherWritableChannel\(serverChannels, activeChannel\?\.channel_id\)\)\);/);
    });
    it('gates the hover-bar Reply button', () => {
        expect(src).toMatch(/\{canStartReply && \(\s*<MsgBarBtn\s*icon=\{<Reply\b[^}]*\}[^>]*\/>\}/);
    });
    it('gates the context-menu Reply item', () => {
        expect(src).toContain('if (canReplyToMessage(gateCtx) && canStartReply) {');
    });
    it('beginReply refuses where the reply has nowhere to go', () => {
        expect(src).toMatch(/const beginReply = \(id: string\) => \{\s*if \(!canStartReply\) return;/);
    });
});
