import { describe, expect, it } from 'vitest';
import { DEFAULT_EVERYONE_PERMISSIONS, Permissions as P } from '@cipherline/shared';
import { accessShiftLines, accessShifts, type AccessShiftInput } from './moveAccess';
import type { PermOverride, PermRole } from './effectivePermissions';

const roles: PermRole[] = [
    { role_id: 'ev', name: '@everyone', position: 0, is_everyone: true, permissions: DEFAULT_EVERYONE_PERMISSIONS | P.VIEW_CHANNEL | P.CONNECT | P.START_CALLS },
    { role_id: 'crew', name: 'Crew', position: 3, is_everyone: false, permissions: 0n },
    { role_id: 'mods', name: 'Mods', position: 6, is_everyone: false, permissions: 0n },
    { role_id: 'admin', name: 'Admin', position: 9, is_everyone: false, permissions: P.ADMINISTRATOR },
];
const ov = (target_kind: 'role' | 'member', target_id: string, allow: bigint, deny: bigint): PermOverride => ({ target_kind, target_id, allow, deny });
const open: PermOverride[] = [], mods = [ov('role', 'ev', 0n, P.VIEW_CHANNEL), ov('role', 'mods', P.VIEW_CHANNEL, 0n)];
const lines = (o: Partial<AccessShiftInput>) => accessShiftLines(accessShifts({ roles, from: [], to: [], own: [], ...o }));

describe('what a call\'s move to another category changes', () => {
    it('nothing, when both places let the same people in', () => {
        expect(lines({ from: [open], to: [] })).toEqual([]);
        expect(lines({ from: [mods], to: [mods] })).toEqual([]);
        expect(lines({ to: [[ov('role', 'ev', 0n, P.SEND_MESSAGES)]] })).toEqual([]); // a message rule is nothing to a call
    });
    it('into a private category: who loses it, with the ones who keep it named', () => {
        expect(lines({ from: [open], to: [mods] })).toEqual(['No longer able to see it: @everyone except Admin, Mods'.replace('Admin, Mods', '@Admin, @Mods')]);
    });
    it('out of a private category: open to everybody', () => {
        expect(lines({ from: [mods], to: [open] })).toEqual(['Now able to see and join it: @everyone']);
    });
    it('sees it but can no longer join, or no longer start', () => {
        expect(lines({ to: [[ov('role', 'ev', 0n, P.CONNECT)]] })[0]).toMatch(/^Still able to see it, no longer able to join: @everyone/);
        expect(lines({ to: [[ov('role', 'ev', 0n, P.START_CALLS)]] })[0]).toMatch(/^Still able to join, no longer able to start calls: @everyone/);
        expect(lines({ voice: true, to: [[ov('role', 'ev', 0n, P.START_CALLS)]] })).toEqual([]); // a voice channel has no "start"
    });
    it('the call\'s own rules come along and still win', () => {
        expect(lines({ from: [open], to: [mods], own: [ov('role', 'ev', P.VIEW_CHANNEL, 0n)] })).toEqual([]);
    });
    it('a sub-category counts both tiers', () => {
        expect(lines({ from: [open], to: [mods, open] })).toEqual(lines({ from: [open], to: [mods] }));
        expect(lines({ from: [open], to: [mods, [ov('role', 'ev', P.VIEW_CHANNEL, 0n)]] })).toEqual([]);
    });
    it('one member let in by name is named', () => {
        const to = [[...mods, ov('member', 'u1', P.VIEW_CHANNEL, 0n)]];
        const out = lines({ from: [mods], to, memberName: () => 'Kim', memberRoles: () => ['crew'] });
        expect(out).toEqual(['Now able to see and join it: Kim']);
    });
});
