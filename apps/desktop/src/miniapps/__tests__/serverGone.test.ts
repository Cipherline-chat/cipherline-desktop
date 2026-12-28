/** A server the member left, was removed from, or that was deleted takes its app along: the small window must not stay on screen. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { leaveServerOptimistic } from '../../utils/leaveServerOptimistic';
import { miniappsStore } from '../store';

const dash = readFileSync(join(__dirname, '..', '..', 'components', 'Dashboard.tsx'), 'utf8');
const between = (from: string, to: string): string => {
    const a = dash.indexOf(from), b = dash.indexOf(to, a + 1);
    expect(a, from).toBeGreaterThan(-1);
    expect(b, to).toBeGreaterThan(a);
    return dash.slice(a, b);
};

/** An app of `serverId` in the small window: it runs, and another place is in view. */
const float = (serverId: string) => {
    miniappsStore.setFrontServer(serverId);
    miniappsStore.openStage({ installId: 'i1', serverId, channelId: 'c', appId: 'cl.watch' });
    miniappsStore.open({ installId: 'i1', channelId: 'c', serverId, appId: 'cl.watch', releaseId: 'r', sessionId: 'party', layout: 'center', roomy: true });
    miniappsStore.setFrontServer(null);
    expect(miniappsStore.smallApp()).toBe('i1');
};
const leave = (serverId: string, post: () => Promise<unknown>) => leaveServerOptimistic({
    post, applyLocal: vi.fn(), rollbackLocal: vi.fn(), reconcile: vi.fn(), onError: vi.fn(), defer: fn => fn(),
    cleanupLocal: () => miniappsStore.closeServer(serverId),
});

beforeEach(() => { miniappsStore.reset(); });

describe('the small window of a server that is gone', () => {
    it('closes once the server confirmed the leave', async () => {
        float('s1');
        expect(await leave('s1', async () => ({}))).toBe(true);
        expect(miniappsStore.smallApp()).toBeNull();
        expect(miniappsStore.get().views.i1).toBeUndefined();
    });
    it('stays when the leave fails, and when another server is left', async () => {
        float('s1');
        expect(await leave('s1', async () => { throw new Error('offline'); })).toBe(false);
        expect(miniappsStore.smallApp()).toBe('i1');
        expect(await leave('s2', async () => ({}))).toBe(true);
        expect(miniappsStore.smallApp()).toBe('i1');
    });
    it('Dashboard closes it when the member leaves', () => {
        const cleanup = between('cleanupLocal: () => {', 'reconcile: () =>');
        expect(cleanup).toContain('miniappsStore.closeServer(sid);');
    });
    it('Dashboard closes it on server:removed whatever the reason: kick, ban, or deleted (the owner who deletes it gets the event too)', () => {
        const removed = between('const { server_id, reason: removedReason } = serverRemovedEvent;', '}, [serverRemovedEvent]);');
        const close = removed.indexOf('miniappsStore.closeServer(server_id);');
        expect(close).toBeGreaterThan(-1);
        expect(close).toBeLessThan(removed.indexOf('if ('));
    });
});
