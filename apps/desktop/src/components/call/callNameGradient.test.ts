import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { callNameStyle, buildMemberRoleSecondary, type RoleDecorFields } from '../../utils/roleStyle';

const src = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');

const roles: RoleDecorFields[] = [
    { role_id: 'g', name: 'Gradient', color: 0xff0000, secondary_color: 0x0000ff, position: 5, is_everyone: false },
    { role_id: 's', name: 'Solid', color: 0x00ff00, position: 4, is_everyone: false },
];

describe('call participant names use the gradient role rendering', () => {
    it('callNameStyle gives the cl-role-gradient class and both stops for a gradient role', () => {
        const ns = callNameStyle('#ff0000', '#0000ff', 'x');
        expect(ns.className).toBe('cl-role-gradient');
        expect(ns.style).toMatchObject({ ['--cl-role-a']: expect.any(String), ['--cl-role-b']: expect.any(String) });
        expect(callNameStyle('#00ff00', null, 'x').className).toBeUndefined();
    });

    it('roster helper yields a secondary only for gradient-role members', () => {
        const sec = buildMemberRoleSecondary([{ user_id: 'a', role_ids: ['g'] }, { user_id: 'b', role_ids: ['s'] }], roles);
        expect(sec).toEqual({ a: '#0000ff' });
    });

    // Rendering ParticipantCard needs the whole app runtime, so guard the wiring instead:
    // every place a call name is drawn must pass / apply the gradient.
    it('row + tile shells apply the gradient class to the name', () => {
        const s = src('./ParticipantCard.tsx');
        // callNameInk keeps roleNameStyle's class and both stops (callNameInk.test.ts).
        expect(s.match(/callNameInk\(roleColor, roleSecondary/g)?.length).toBe(2);
        expect(s.match(/ns\.className/g)?.length).toBe(2);
    });

    it('call sidebar passes roleSecondary to all three ParticipantCard sites', () => {
        const s = src('../SidebarConference.tsx');
        expect(s.match(/roleSecondary=\{memberRoleSecondary\[p\.identity\]\}/g)?.length).toBe(3);
    });

    it('right-panel call rows and the move chip apply the gradient', () => {
        const s = src('../server/ServerContextPanel.tsx');
        expect(s).toContain('callNs?.className');
        expect(s).toContain('moveNs?.className');
    });
});
