import { describe, expect, it } from 'vitest';
import { findInstalledApp } from '../mentions/findApp';

const chans = { s1: [{ channel_id: 'c0', name: 'general' }, { channel_id: 'c1', name: 'Board Night', miniapp_install_id: 'i1', miniapp_app_id: 'cl.boardnight' }] };

describe('where an installed app is', () => {
    it('is found in a server I am in', () => {
        expect(findInstalledApp(chans, [{ server_id: 's1', name: 'Club' }], true, 'i1')).toEqual({ serverId: 's1', serverName: 'Club', channelId: 'c1', appId: 'cl.boardnight', name: 'Board Night' });
        expect(findInstalledApp(chans, [{ server_id: 's1', name: 'Club' }], true, 'other')).toBeNull();
    });
    it('is not found in a server I left, so its invite offers the way back in', () => {
        expect(findInstalledApp(chans, [], true, 'i1')).toBeNull();
        expect(findInstalledApp(chans, [{ server_id: 's2', name: 'Elsewhere' }], true, 'i1')).toBeNull();
    });
    it('counts before the list of my servers has been read', () => {
        expect(findInstalledApp(chans, [], false, 'i1')?.serverId).toBe('s1');
    });
});
