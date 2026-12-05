import { describe, it, expect } from 'vitest';
import { reconcileFriendsBadge } from './friendsBadge';
import { parseFriendsPayload } from './friendsSync';

describe('reconcileFriendsBadge', () => {
    it('drops a stale persisted "1" when the server has no pending request (fresh load after a remote decline)', () => {
        const payload = parseFriendsPayload({ accepted: [], pending_incoming: [], pending_outgoing: [], blocked: [] })!;
        expect(reconcileFriendsBadge(1, payload.pending_incoming.length, 0)).toBe(0);
    });

    it('lowers the badge when a remote decline removes one of several pending requests', () => {
        expect(reconcileFriendsBadge(3, 2, 0)).toBe(2);
    });

    it('keeps accepted-notices that have no server list to compare against', () => {
        expect(reconcileFriendsBadge(2, 1, 1)).toBe(2);
        expect(reconcileFriendsBadge(2, 0, 1)).toBe(1);
    });

    it('never raises the badge', () => {
        expect(reconcileFriendsBadge(0, 5, 0)).toBe(0);
        expect(reconcileFriendsBadge(1, 1, 0)).toBe(1);
    });
});
