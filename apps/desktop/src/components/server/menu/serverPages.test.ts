// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { openServerPage, listenServerPages, SERVER_PAGE_EVENT, SERVER_PAGE_TITLE } from './serverPages';

/** The member pages' request bus: a request reaches the one host, and the caller learns whether anything took it. */
const offs: Array<() => void> = [];
afterEach(() => { while (offs.length) offs.pop()!(); });

describe('openServerPage / listenServerPages', () => {
    it('nothing listening: the request is not handled (a caller can fall back)', () => {
        expect(openServerPage({ serverId: 's1', page: 'roles' })).toBe(false);
    });

    it('a host that claims the request: handled, and it got the whole request', () => {
        const seen = vi.fn(() => true);
        offs.push(listenServerPages(seen));
        expect(openServerPage({ serverId: 's1', page: 'guide', focus: 'rules' })).toBe(true);
        expect(seen).toHaveBeenCalledWith({ serverId: 's1', page: 'guide', focus: 'rules' });
    });

    it('a host that declines (a server it does not know): not handled', () => {
        offs.push(listenServerPages(() => false));
        expect(openServerPage({ serverId: 'gone', page: 'activity' })).toBe(false);
    });

    it('unsubscribing stops the host from hearing requests', () => {
        const seen = vi.fn(() => true);
        const off = listenServerPages(seen);
        off();
        expect(openServerPage({ serverId: 's1', page: 'roles' })).toBe(false);
        expect(seen).not.toHaveBeenCalled();
    });

    it('malformed requests on the bus are ignored, never passed on', () => {
        const seen = vi.fn(() => true);
        offs.push(listenServerPages(seen));
        for (const detail of [null, {}, { serverId: '', page: 'guide' }, { serverId: 's1', page: 'settings' }, { serverId: 7, page: 'roles' }]) {
            const ev = new CustomEvent(SERVER_PAGE_EVENT, { detail, cancelable: true });
            expect(window.dispatchEvent(ev)).toBe(true);
        }
        expect(seen).not.toHaveBeenCalled();
    });

    it('the page names match the menu rows', () => {
        expect(SERVER_PAGE_TITLE).toEqual({ guide: 'Server guide', roles: 'Roles', activity: 'Leaderboard & my activity' });
    });
});
