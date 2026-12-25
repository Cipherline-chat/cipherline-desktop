import { beforeEach, describe, expect, it, vi } from 'vitest';
import { grants } from '../grants';
import { miniappsStore } from '../../store';
import { connectionGroups } from '../connections';

beforeEach(() => { miniappsStore.reset(); miniappsStore.setAccount('u1'); for (const g of grants.list()) grants.take(g.installId, g.what); });

describe('the member’s yes on this device (§31.5)', () => {
    it('is given per install, listed with its names, and taken back', () => {
        const taken = vi.fn();
        const stop = grants.onTaken(taken);
        grants.give('i1', 'status', { app: 'Race Control', server: 'Night Racers' });
        grants.give('i1', 'links:supplies.example.org', { app: 'Race Control', server: 'Night Racers' });
        expect(grants.has('i1', 'status')).toBe(true);
        expect(grants.has('i2', 'status')).toBe(false);
        expect(grants.list().map(g => g.what).sort()).toEqual(['links:supplies.example.org', 'status']);
        grants.take('i1', 'status');
        expect(grants.has('i1', 'status')).toBe(false);
        expect(taken).toHaveBeenCalledWith('i1', 'status');
        stop();
    });

    it('a yes to older words is asked again', () => {
        miniappsStore.setLocalYes('i1:status', { words: 0, app: 'A', server: 'B' });
        expect(grants.has('i1', 'status')).toBe(false);
    });

    it('Connections shows one group per app and server, both kinds together', () => {
        const server = [{ install_id: 'i1', what: 'account.steam', words: 1, hidden: false, app_id: 'cl.r', server_id: 's', app_name: 'Race Control', server_name: 'Night Racers' }];
        const groups = connectionGroups(server, [{ installId: 'i1', what: 'status', app: 'Race Control', server: 'Night Racers' }, { installId: 'i2', what: 'status', app: 'Desk', server: 'Pals' }]);
        expect(groups.map(g => [g.app, g.lines.map(l => l.what)])).toEqual([['Desk', ['status']], ['Race Control', ['account.steam', 'status']]]);
    });
});
