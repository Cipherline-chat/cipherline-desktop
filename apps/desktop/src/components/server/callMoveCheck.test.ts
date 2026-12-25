import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_EVERYONE_PERMISSIONS, Permissions as P } from '@cipherline/shared';

const get = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { get } }));
import { callMoveQuestion, permissionChain } from './callMoveCheck';
import type { CategoryInfo, ChannelInfo } from '../../hooks/useServers';

const cat = (id: string, parent: string | null = null) => ({ category_id: id, server_id: 's', name: id, position: 1, parent_category_id: parent }) as unknown as CategoryInfo;
const categories = [cat('open'), cat('staff'), cat('inner', 'staff')];
const ch = (parent: string | null) => ({ channel_id: 'c', server_id: 's', kind: 'huddle', name: 'Lounge', parent_category_id: parent }) as unknown as ChannelInfo;
const wire = (target_kind: string, target_id: string, allow: bigint, deny: bigint) => ({ target_kind, target_id, allow_bits: String(allow), deny_bits: String(deny) });
let staff = [wire('role', 'ev', 0n, P.VIEW_CHANNEL)];
beforeEach(() => {
    staff = [wire('role', 'ev', 0n, P.VIEW_CHANNEL)];
    get.mockReset().mockImplementation(async (u: string) => ({
        data: u.endsWith('/roles') ? [{ role_id: 'ev', name: '@everyone', position: 0, is_everyone: true, permissions: String(DEFAULT_EVERYONE_PERMISSIONS) }]
            : u.includes('/categories/staff/') ? staff : u.endsWith('/members') ? [{ user_id: 'u1', username: 'kim', nickname: 'Kim', role_ids: [] }] : [],
    }));
});
const ask = (from: string | null, to: string | null) => callMoveQuestion({ serverId: 's', token: 't', ch: ch(from), to, categories });

describe('callMoveQuestion', () => {
    it('asks nothing when nobody is affected, and reads nothing when the permissions are the same place', async () => {
        expect(await ask('open', null)).toBeNull();
        get.mockClear();
        expect(await ask('open', 'open')).toBeNull();
        expect(get).not.toHaveBeenCalled();
    });
    it('names the place and who loses it', async () => {
        expect(await ask('open', 'staff')).toEqual({ title: 'Move Lounge to ‘staff’?', lines: ['A call follows the permissions of the place it is in.', 'No longer able to see it: @everyone'] });
        expect((await ask('staff', null))?.title).toBe('Move Lounge out of its category?');
    });
    it('a sub-category brings its parent\'s rules', async () => {
        expect(permissionChain('inner', categories)).toEqual(['staff', 'inner']);
        expect((await ask('open', 'inner'))?.lines[1]).toBe('No longer able to see it: @everyone');
        expect(await ask('staff', 'inner')).toBeNull();
    });
    it('the member list is read only when a rule names a person', async () => {
        await ask('open', 'staff');
        expect(get.mock.calls.some(c => c[0].endsWith('/members'))).toBe(false);
        staff.push(wire('member', 'u1', P.VIEW_CHANNEL, 0n));
        await ask('open', 'staff');
        expect(get.mock.calls.some(c => c[0].endsWith('/members'))).toBe(true);
    });
    it('says it could not check instead of moving silently', async () => {
        get.mockRejectedValue(new Error('offline'));
        expect((await ask('open', 'staff'))?.lines[0]).toMatch(/couldn't check/);
    });
});
