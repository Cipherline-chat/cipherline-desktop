import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { memberRoleChips } from './memberRoleChips';
import type { Roster } from '../../../utils/serverRosterCache';

const role = (role_id: string, position: number, is_everyone = false) =>
    ({ role_id, name: role_id, color: -1, position, hoisted: false, is_everyone });
const member = (user_id: string, role_ids: string[]) => ({
    user_id, username: user_id, discriminator: null, nickname: null, avatar_url: null,
    status: 'offline', joined_at: '', muted_until: null, role_ids,
});
const roster: Roster = {
    roles: [role('everyone', 0, true), role('mod', 5), role('vip', 2), role('art', 3), role('dev', 4)],
    members: [member('a', ['vip', 'mod', 'everyone', 'art', 'dev']), member('b', [])],
};

describe('memberRoleChips', () => {
    it('highest position first, @everyone never shown, overflow counted', () => {
        const r = memberRoleChips(roster.roles, roster.members[0].role_ids, 3);
        expect(r.shown.map(x => x.role_id)).toEqual(['mod', 'dev', 'art']);
        expect(r.more).toBe(1);
    });
    it('no roster, unknown member, or no roles → nothing', () => {
        expect(memberRoleChips(null, ['mod'], 3)).toEqual({ shown: [], more: 0 });
        expect(memberRoleChips(roster.roles, undefined, 3)).toEqual({ shown: [], more: 0 });
        expect(memberRoleChips(roster.roles, [], 3)).toEqual({ shown: [], more: 0 });
    });
});

// Owner, 2026-11-16: "the ability to change roles on people from the members
// view in server settings". Wiring: the tab opens the shared role picker.
describe('Server Settings → Members: Roles', () => {
    // The tab became its own page (components/server/members, 2026-12-04).
    const tab = readFileSync(resolve(__dirname, '../members/ServerMembersPage.tsx'), 'utf8');
    const row = readFileSync(resolve(__dirname, '../members/MemberRow.tsx'), 'utf8');
    it('opens the shared role picker for the row member, gated on canAssignRoles', () => {
        expect(tab).toContain('const canAssignRoles = !!rolePicker?.canAssignRoles(sid);');
        expect(tab).toContain('canRoles={canAssignRoles}');
        expect(row).toMatch(/\{p\.canRoles && \(\s*<button[\s\S]{0,400}?p\.onRoles\(m, e\.currentTarget\)/);
        expect(tab).toMatch(/\{canAssignRoles && <ClMenuItem[\s\S]{0,160}?openRoles\(m, el\)/);
        expect(tab).toMatch(/rolePicker\.open\(\{\s*serverId: sid,\s*userId: m\.user_id,/);
    });
    it('shows the member\'s role chips, optimistic via useMemberRoleIds', () => {
        expect(row).toContain('useMemberRoleIds(p.serverId, m.user_id, m.role_ids)');
        expect(row).toContain('memberRoleChips(p.roles, roleIds, 2)');
    });
});
