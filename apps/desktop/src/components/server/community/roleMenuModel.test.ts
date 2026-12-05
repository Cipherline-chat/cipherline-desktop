import { describe, expect, it } from 'vitest';
import { Permissions, validateRoleMenu, type RoleMenu } from '@cipherline/shared';
import type { RoleLite } from './automationsModel';
import {
    MAX_OPTIONS, MODE_CARDS, STARTERS, addOption, blankDraft, chooseRole, draftFromMenu, draftProblems, mapMenuError, mapSelectError, menuFromDraft, menusForChannel, moveOption, offerableRoles,
    patchOption, pickHint, removeOption, rolesLeftFor, selectBody, selectWords, summaryLine, viewMenu, withMode, type MemberMenu,
} from './roleMenuModel';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const role = (n: number, name: string, perms = 0n, extra: Partial<RoleLite> = {}): RoleLite => ({ role_id: uid(n), name, position: n, permissions: String(perms), is_everyone: false, ...extra });
const ROLES = [role(1, 'Red'), role(2, 'Blue'), role(3, 'Green'), role(9, 'Mods', Permissions.KICK_MEMBERS), role(10, '@everyone', 0n, { is_everyone: true })];

const filled = (mode: 'multi' | 'unique' | 'add_only' | 'remove_only' | 'permanent' | 'timed' = 'multi') => {
    let d = { ...blankDraft(uid(50)), name: 'Colours', mode };
    d = chooseRole(d, d.options[0].id, ROLES[0]);
    d = addOption(d);
    d = chooseRole(d, d.options[1].id, ROLES[1]);
    return d;
};

describe('every mode has a card with plain words', () => {
    it('covers every shared mode exactly once and no card shows a technical word', () => {
        expect(MODE_CARDS.map(c => c.mode).sort()).toEqual(['add_only', 'multi', 'permanent', 'remove_only', 'timed', 'unique']);
        for (const c of MODE_CARDS) expect(`${c.title} ${c.body}`).not.toMatch(/add_only|remove_only|multi\b/);
    });
});

describe('draft -> menu', () => {
    it('a filled draft passes the shared validator in every mode (timed needs days)', () => {
        for (const mode of ['multi', 'unique', 'add_only', 'remove_only', 'permanent'] as const) {
            expect(validateRoleMenu(menuFromDraft(filled(mode))).ok, mode).toBe(true);
        }
        const t = patchTimed(filled('timed'));
        expect(validateRoleMenu(menuFromDraft(t)).ok).toBe(true);
    });
    function patchTimed(d: ReturnType<typeof filled>) { return { ...d, timed_days: '7' }; }

    it('leaves empty optional fields out and keeps caps and emoji', () => {
        let d = filled('multi');
        d = patchOption(d, d.options[0].id, { emoji: ' 🔴 ', limit: '25' });
        d = { ...d, max_picks: '2', group_id: ' colours ' };
        const m = menuFromDraft(d);
        expect(m.options[0]).toMatchObject({ emoji: '🔴', limit: 25 });
        expect(m.options[1]).not.toHaveProperty('emoji');
        expect(m.options[1]).not.toHaveProperty('limit');
        expect(m.max_picks).toBe(2);
        expect(m.group_id).toBe('colours');
        expect(m).not.toHaveProperty('required_role_id');
    });

    it('switching mode drops what no longer applies', () => {
        const d = withMode({ ...filled('multi'), max_picks: '3' }, 'unique');
        expect(d.max_picks).toBe('');
        expect(withMode(d, 'timed').timed_days).toBe('7');
        expect(withMode(withMode(d, 'timed'), 'multi').timed_days).toBe('');
        expect(menuFromDraft(withMode({ ...filled('multi'), max_picks: '3' }, 'add_only'))).not.toHaveProperty('max_picks');
    });

    it('round trips an existing menu (editing)', () => {
        const stored: RoleMenu = {
            name: 'Games', channel_id: uid(50), mode: 'timed', timed_days: 14, max_picks: 3, required_role_id: uid(2), blocked_role_ids: [uid(3)], also_remove_role_ids: [uid(9)], group_id: 'g', paused: true,
            options: [{ id: 'a', role_id: uid(1), label: 'Chess', emoji: '♟', limit: 40 }],
        };
        const again = menuFromDraft(draftFromMenu(stored));
        expect(again).toEqual(stored);
    });
});

describe('draftProblems', () => {
    it('a blank draft asks for a name, a role and a label, in the order they are filled', () => {
        const p = draftProblems(blankDraft(), ROLES);
        expect(p[0]).toMatch(/name/i);
        expect(p.some(x => /role/i.test(x))).toBe(true);
        expect(p.some(x => /label/i.test(x))).toBe(true);
    });
    it('a filled draft has none', () => expect(draftProblems(filled('unique'), ROLES)).toEqual([]));
    it('Pick one needs two options; one option is fine for Pick any', () => {
        let d = filled('unique');
        d = removeOption(d, d.options[1].id);
        expect(draftProblems(d, ROLES).join(' ')).toMatch(/at least two/);
        expect(draftProblems({ ...d, mode: 'multi' }, ROLES)).toEqual([]);
    });
    it('names a powerful role and refuses it', () => {
        let d = filled('multi');
        d = chooseRole(d, d.options[1].id, ROLES[3]);
        expect(draftProblems(d, ROLES).join(' ')).toMatch(/Mods.*powerful permission/);
    });
    it('the same role twice is explained; bad caps and days are explained', () => {
        let d = filled('multi');
        d = chooseRole(d, d.options[1].id, ROLES[0]);
        expect(draftProblems(d, ROLES).join(' ')).toMatch(/only once/);
        expect(draftProblems({ ...filled('multi'), max_picks: 'x' }, ROLES).join(' ')).toMatch(/Most picks/);
        expect(draftProblems({ ...filled('timed'), timed_days: '' }, ROLES).join(' ')).toMatch(/days/);
        expect(draftProblems(patchOption(filled('multi'), 'o1', { limit: '0' }), ROLES).join(' ')).toMatch(/cap/i);
    });
    it('a menu cannot take away a role it offers', () => {
        const d = { ...filled('multi'), also_remove_role_ids: [uid(1)] };
        expect(draftProblems(d, ROLES).join(' ')).toMatch(/cannot take away/);
    });
});

describe('option editing', () => {
    it('adds up to the cap, never removes the last row, moves rows and keeps ids unique', () => {
        let d = blankDraft();
        for (let i = 0; i < 40; i++) d = addOption(d);
        expect(d.options).toHaveLength(MAX_OPTIONS);
        expect(new Set(d.options.map(o => o.id)).size).toBe(MAX_OPTIONS);
        let one = blankDraft();
        one = removeOption(one, one.options[0].id);
        expect(one.options).toHaveLength(1);
        let two = addOption(blankDraft());
        const [a, b] = two.options.map(o => o.id);
        two = moveOption(two, b, -1);
        expect(two.options.map(o => o.id)).toEqual([b, a]);
        expect(moveOption(two, b, -1)).toBe(two);
    });
    it('choosing a role names an unnamed row after it, but never overwrites a typed label', () => {
        let d = blankDraft();
        d = chooseRole(d, d.options[0].id, ROLES[0]);
        expect(d.options[0].label).toBe('Red');
        d = patchOption(d, d.options[0].id, { label: 'Fire' });
        d = chooseRole(d, d.options[0].id, ROLES[1]);
        expect(d.options[0].label).toBe('Fire');
        expect(chooseRole(d, d.options[0].id, undefined).options[0].role_id).toBe('');
    });
    it('offers no @everyone and no powerful role, and hides a role another row already uses', () => {
        expect(offerableRoles(ROLES).map(r => r.name)).toEqual(['Green', 'Blue', 'Red']);
        const d = filled('multi');
        expect(rolesLeftFor(offerableRoles(ROLES), d, d.options[0].id).map(r => r.name)).toEqual(['Green', 'Red']);
    });
});

describe('starters', () => {
    it('are three, each a real draft that only needs roles chosen', () => {
        expect(STARTERS.map(s => s.id)).toEqual(['colour', 'region', 'verify']);
        for (const s of STARTERS) {
            const d = s.draft(uid(50));
            expect(d.name).toBeTruthy();
            expect(d.options.every(o => o.label && !o.role_id)).toBe(true);
            expect(draftProblems(d, ROLES).join(' ')).toMatch(/role/i);
        }
        expect(STARTERS[2].draft(null).mode).toBe('add_only');
    });
});

describe('summaryLine', () => {
    it('says mode, count and caps', () => {
        expect(summaryLine({ mode: 'unique', options: filled().options, max_picks: '', timed_days: '' })).toBe('Pick one · 2 roles');
        expect(summaryLine({ mode: 'timed', options: filled().options.slice(0, 1), max_picks: '2', timed_days: '7' })).toBe('For a while · 1 role · up to 2 · 7 days each');
    });
});

describe('mapMenuError', () => {
    const err = (status: number, data: unknown) => ({ response: { status, data } });
    it('puts the cap, dangerous role and above-editor answers in words', () => {
        expect(mapMenuError(err(409, { code: 'ROLE_MENU_CAP' })).kind).toBe('cap');
        expect(mapMenuError(err(400, { code: 'INVALID_ROLE_MENU', errors: [{ code: 'ROLE_DANGEROUS', message: 'x' }] })).message).toMatch(/powerful/);
        expect(mapMenuError(err(400, { code: 'INVALID_ROLE_MENU', errors: [{ code: 'ROLE_ABOVE_EDITOR' }] })).message).toMatch(/highest role/);
        expect(mapMenuError(err(503, { code: 'MIGRATION_PENDING' })).kind).toBe('pending');
        expect(mapMenuError(err(403, {})).kind).toBe('forbidden');
    });
    it('falls back to a sentence about the menu, not a generic one', () => {
        expect(mapMenuError(new Error('net')).message).toMatch(/role menu/i);
    });
});

// ── member side ─────────────────────────────────────────────────────────────────────────────────────

const member = (menu: Partial<RoleMenu>, held: string[] = [], extra: Partial<MemberMenu> = {}, remaining: Record<string, number> = {}): MemberMenu => {
    const m: RoleMenu = {
        name: 'M', channel_id: null, mode: 'multi', blocked_role_ids: [], also_remove_role_ids: [], paused: false,
        options: [{ id: 'a', role_id: uid(1), label: 'Red' }, { id: 'b', role_id: uid(2), label: 'Blue' }, { id: 'c', role_id: uid(3), label: 'Green' }], ...menu,
    };
    return { id: 'm1', menu: m, options: m.options.map(o => ({ id: o.id, role_id: o.role_id, held_by_me: held.includes(o.role_id), ...(o.id in remaining ? { remaining: remaining[o.id] } : {}) })), ...extra };
};

describe('viewMenu (what the member sees)', () => {
    it('shows held and free options, with the hint for the mode', () => {
        const v = viewMenu(member({}, [uid(1)]));
        expect(v.options.map(o => o.state)).toEqual(['held', 'free', 'free']);
        expect(v.hint).toBe('Pick any. Click again to take one off.');
        expect(v.locked).toBeNull();
    });
    it('Pick any with a cap locks the free ones at the cap, never the held ones', () => {
        const v = viewMenu(member({ max_picks: 2 }, [uid(1), uid(2)]));
        expect(v.options.map(o => o.state)).toEqual(['held', 'held', 'at_max']);
        expect(v.options[2].why).toMatch(/most picks/);
    });
    it('a full role is marked full; a held role at 0 left stays held (you can still give it up)', () => {
        const v = viewMenu(member({}, [uid(1)], {}, { a: 0, b: 0 }));
        expect(v.options.map(o => o.state)).toEqual(['held', 'full', 'free']);
    });
    it('remove-only locks what you do not have; permanent locks every other row after a pick', () => {
        expect(viewMenu(member({ mode: 'remove_only' }, [uid(2)])).options.map(o => o.state)).toEqual(['locked', 'held', 'locked']);
        const p = viewMenu(member({ mode: 'permanent' }, [uid(2)], { my_claim_role_id: uid(2) }));
        expect(p.options.map(o => o.state)).toEqual(['locked', 'held', 'locked']);
        expect(viewMenu(member({ mode: 'permanent' }, [])).options.every(o => o.state === 'free')).toBe(true);
    });
    it('a paused, ended, required-role or blocked menu is closed for everyone with the reason', () => {
        expect(viewMenu(member({ paused: true })).locked).toMatch(/paused/);
        expect(viewMenu(member({ expires_at: new Date(Date.now() - 1000).toISOString() })).locked).toMatch(/ended/);
        expect(viewMenu(member({ required_role_id: uid(7) }), new Set()).locked).toMatch(/specific role/);
        expect(viewMenu(member({ required_role_id: uid(7) }), new Set([uid(7)])).locked).toBeNull();
        expect(viewMenu(member({ blocked_role_ids: [uid(8)] }), new Set([uid(8)])).locked).toMatch(/stops you/);
        const v = viewMenu(member({ paused: true }, [uid(1)]));
        expect(v.options.map(o => o.state)).toEqual(['held', 'locked', 'locked']);
    });
    it('every mode has a hint and the timed hint names the days', () => {
        for (const c of MODE_CARDS) expect(pickHint({ ...member({ mode: c.mode, timed_days: 7 }).menu }).length).toBeGreaterThan(5);
        expect(pickHint(member({ mode: 'timed', timed_days: 7 }).menu)).toMatch(/7 days/);
    });
});

describe('select', () => {
    it('sends only the role that was clicked', () => expect(selectBody(uid(1))).toEqual({ role_ids: [uid(1)] }));
    const nameOf = (id: string) => ({ [uid(1)]: 'Red', [uid(2)]: 'Blue' }[id] ?? 'a role');
    it('says what changed, and a refusal as one sentence', () => {
        expect(selectWords({ added: [uid(1)], removed: [uid(2)] }, nameOf)).toEqual({ ok: true, text: 'You now have Red. Removed Blue.' });
        expect(selectWords({ skipped: [{ role_id: uid(1), code: 'MAX_PICKS' }] }, nameOf)).toEqual({ ok: false, text: 'You are at the most picks for this menu.' });
        expect(selectWords(null, nameOf).ok).toBe(true);
    });
    it('maps every server refusal to words and says when the list is stale', () => {
        const e = (status: number, data: unknown) => ({ response: { status, data } });
        expect(mapSelectError(e(409, { code: 'MENU_FULL' }))).toEqual({ message: 'That role is full.', refresh: true });
        expect(mapSelectError(e(409, { code: 'MENU_LOCKED', reason: 'EXPIRED' })).message).toMatch(/ended/);
        expect(mapSelectError(e(403, { code: 'MENU_LOCKED', reason: 'REQUIRED_ROLE' })).message).toMatch(/specific role/);
        expect(mapSelectError(e(404, {})).refresh).toBe(true);
        expect(mapSelectError(e(429, {})).refresh).toBe(false);
        expect(mapSelectError(new Error('x')).message).toMatch(/connection/);
    });
});

describe('menusForChannel', () => {
    it('finds the menus placed in a channel, case-insensitively', () => {
        const rows = [{ id: '1', menu: member({ channel_id: uid(50).toUpperCase() }).menu }, { id: '2', menu: member({ channel_id: null }).menu }];
        expect(menusForChannel(rows, uid(50)).map(r => r.id)).toEqual(['1']);
        expect(menusForChannel(rows, null)).toEqual([]);
    });
});
