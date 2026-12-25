import { describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ installs: vi.fn(), release: vi.fn() }));
vi.mock('../../miniapps/api', () => ({ miniappsApi: api }));

import { loadAppStorage } from './appStorage';

describe('loadAppStorage', () => {
    it('lists apps that hold something, biggest first, by name', async () => {
        api.installs.mockResolvedValue({ installs: [
            { install_id: 'a', app_id: 'poll', release_id: 'r1', stored_bytes: 10 },
            { install_id: 'b', app_id: 'empty', release_id: 'r2', stored_bytes: 0 },
            { install_id: 'c', app_id: 'files', release_id: 'r3', stored_bytes: 500 },
        ] });
        api.release.mockImplementation((_t: string, id: string) =>
            id === 'r1' ? Promise.resolve({ manifest: { name: 'Polls' } }) : Promise.reject(new Error('gone')));
        expect(await loadAppStorage('tok', 's')).toEqual([
            { id: 'c', name: 'files', bytes: 500 },
            { id: 'a', name: 'Polls', bytes: 10 },
        ]);
    });
});
