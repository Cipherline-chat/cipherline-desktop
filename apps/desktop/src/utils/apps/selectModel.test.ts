import { describe, expect, it, vi } from 'vitest';

vi.mock('./appsApi', () => ({ AppsApiError: class extends Error {}, appsApi: {} }));
import { buildRenderBody, parseSelectComponent, type RenderSelect } from './appMessageModel';
import type { PickerDirectory } from './pickerDirectory';
import { buildResolved, defaultPicks, filterEntries, mergeResolved, pickEntries, picksValid, selectData } from './selectModel';
import { modalSubmitData, parseModal, selectFieldError } from './modalModel';
import { updateTarget } from './appsClient';

/** Contract 9.5.d: user / role / mentionable / channel menus, and private-reply updates. */
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ADA = U(1), BOB = U(2), ZED = U(3), MODS = U(10), VIP = U(11), GEN = U(20), VOICE = U(21), CAT = U(22), LOOSE = U(23);
const groups = { members: 'Members', roles: 'Roles', noCategory: 'No category' };
const dir: PickerDirectory = {
    serverId: U(99),
    loading: false,
    members: [
        { id: BOB, username: 'bob', nick: null, roleIds: [] },
        { id: ADA, username: 'ada', nick: 'Ada Lovelace', roleIds: [MODS] },
        { id: ZED, username: 'zed', nick: null, roleIds: [VIP] },
    ],
    roles: [
        { id: VIP, name: 'VIP', color: 0x00ff00, position: 1 },
        { id: MODS, name: 'Mods', color: null, position: 5 },
    ],
    channels: [
        { id: CAT, name: 'Lounge', type: 4, parentId: null, parentName: null, position: 0 },
        { id: VOICE, name: 'Hangout', type: 2, parentId: CAT, parentName: 'Lounge', position: 2 },
        { id: GEN, name: 'general', type: 0, parentId: CAT, parentName: 'Lounge', position: 1 },
        { id: LOOSE, name: 'rules', type: 0, parentId: null, parentName: null, position: 0 },
    ],
};
const sel = (type: 5 | 6 | 7 | 8, over: Partial<RenderSelect> = {}): RenderSelect => ({
    kind: 'select', selectType: type, customId: 'pick', placeholder: null, min: 1, max: 1, options: [], disabled: false, channelTypes: null, defaults: [], ...over,
});

describe('select parsing (message and form)', () => {
    it('keeps channel_types and default_values of the right kind, capped at max_values', () => {
        const body = buildRenderBody({ components: [{ type: 1, components: [{ type: 8, custom_id: 'c', max_values: 2, channel_types: [0, 0, 2, 'x'], default_values: [{ id: GEN, type: 'channel' }, { id: ADA, type: 'user' }, { id: VOICE, type: 'channel' }, { id: LOOSE, type: 'channel' }] }] }] }, { renderCardStyle: false })!;
        const s = (body.components[0] as { children: RenderSelect[] }).children[0];
        expect(s).toMatchObject({ selectType: 8, channelTypes: [0, 2], max: 2, defaults: [{ id: GEN, type: 'channel' }, { id: VOICE, type: 'channel' }] });
        expect(parseSelectComponent({ type: 7, custom_id: 'm', default_values: [{ id: ADA, type: 'user' }, { id: MODS, type: 'role' }], max_values: 5 })!.defaults.map((d) => d.type)).toEqual(['user', 'role']);
        expect(parseSelectComponent({ type: 4, custom_id: 't' })).toBeNull();
    });
});

describe('picker entries', () => {
    it('members by shown name (nickname first, username second line); roles by position', () => {
        expect(pickEntries(sel(5), dir, groups).map((e) => [e.label, e.sub])).toEqual([['Ada Lovelace', 'ada'], ['bob', null], ['zed', null]]);
        expect(pickEntries(sel(6), dir, groups).map((e) => [e.label, e.color])).toEqual([['Mods', null], ['VIP', '#00ff00']]);
    });
    it('a mentionable menu lists members, then roles, under headings', () => {
        const e = pickEntries(sel(7), dir, groups);
        expect(e.map((x) => [x.kind, x.group])).toEqual([['user', 'Members'], ['user', 'Members'], ['user', 'Members'], ['role', 'Roles'], ['role', 'Roles']]);
    });
    it('channels follow channel_types and sit under their category', () => {
        expect(pickEntries(sel(8, { channelTypes: [0] }), dir, groups).map((e) => [e.label, e.group])).toEqual([['rules', 'No category'], ['general', 'Lounge']]);
        expect(pickEntries(sel(8), dir, groups).map((e) => e.label)).toEqual(['rules', 'Lounge', 'general', 'Hangout']);
        expect(pickEntries(sel(8, { channelTypes: [2] }), dir, groups).map((e) => e.channelType)).toEqual([2]);
    });
    it('no directory = nothing (the menu shows loading)', () => {
        expect(pickEntries(sel(5), null, groups)).toEqual([]);
    });
    it('search matches every word over name and username; long lists are capped with a count', () => {
        const all = pickEntries(sel(5), dir, groups);
        expect(filterEntries(all, 'ADA').shown.map((e) => e.value)).toEqual([ADA]);
        expect(filterEntries(all, 'ada love').shown.map((e) => e.value)).toEqual([ADA]);
        expect(filterEntries(all, 'nobody').shown).toEqual([]);
        expect(filterEntries(all, '', 2)).toMatchObject({ more: 1 });
    });
    it('defaults and min / max', () => {
        expect(defaultPicks(sel(5, { max: 1, defaults: [{ id: ADA, type: 'user' }, { id: BOB, type: 'user' }] }))).toEqual([ADA]);
        expect(picksValid(sel(5, { min: 2, max: 3 }), [ADA])).toBe(false);
        expect(picksValid(sel(5, { min: 2, max: 3 }), [ADA, BOB])).toBe(true);
        expect(picksValid(sel(5, { min: 0, max: 3 }), [])).toBe(false);
        expect(picksValid(sel(5, { max: 1 }), [ADA, BOB])).toBe(false);
    });
});

describe('resolved (what is sealed to the bot)', () => {
    it('users + members carry only ids, names and role ids; roles name/colour/position; channels name/type/parent', () => {
        expect(buildResolved(5, [ADA], dir)).toEqual({
            users: { [ADA]: { id: ADA, username: 'ada', global_name: null, bot: false } },
            members: { [ADA]: { nick: 'Ada Lovelace', roles: [MODS] } },
        });
        expect(buildResolved(6, [VIP], dir)).toEqual({ roles: { [VIP]: { id: VIP, name: 'VIP', color: 0x00ff00, position: 1 } } });
        expect(buildResolved(8, [GEN], dir)).toEqual({ channels: { [GEN]: { id: GEN, name: 'general', type: 0, parent_id: CAT } } });
    });
    it('a mentionable pick splits users and roles; an unknown id goes as a bare id', () => {
        const r = buildResolved(7, [BOB, MODS, U(77)], dir);
        expect(Object.keys(r.users ?? {})).toEqual([BOB]);
        expect(Object.keys(r.roles ?? {})).toEqual([MODS]);
        expect(JSON.stringify(r)).not.toContain(U(77));
    });
    it('the click data is Discord-shaped; a string select has no resolved', () => {
        expect(selectData(sel(5), [ZED], dir)).toEqual({ custom_id: 'pick', component_type: 5, values: [ZED], resolved: { users: { [ZED]: { id: ZED, username: 'zed', global_name: null, bot: false } }, members: { [ZED]: { nick: null, roles: [VIP] } } } });
        expect(selectData({ customId: 's', selectType: 3 }, ['a'], dir)).toEqual({ custom_id: 's', component_type: 3, values: ['a'] });
        expect(mergeResolved([buildResolved(5, [ADA], dir), buildResolved(8, [GEN], dir)])).toMatchObject({ users: { [ADA]: {} }, channels: { [GEN]: {} } });
    });
});

describe('selects in forms', () => {
    const raw = { custom_id: 'assign', title: 'Assign', components: [
        { type: 18, label: 'Topic', component: { type: 4, custom_id: 'topic', style: 1 } },
        { type: 18, label: 'Who', description: 'One or two people', component: { type: 5, custom_id: 'who', max_values: 2 } },
        { type: 18, label: 'Where', component: { type: 8, custom_id: 'where', channel_types: [0], required: false } },
        { type: 18, label: 'Size', component: { type: 3, custom_id: 'size', options: [{ label: 'S', value: 's' }, { label: 'L', value: 'l' }] } },
    ] };
    it('parses selects in Labels in order, and submits Labels with values plus one resolved', () => {
        const m = parseModal(raw)!;
        expect(m.order.map((o) => o.kind)).toEqual(['text', 'select', 'select', 'select']);
        expect(m.selects.map((s) => [s.customId, s.required, s.select.min])).toEqual([['who', true, 1], ['where', false, 0], ['size', true, 1]]);
        const data = modalSubmitData(m, { topic: 'help' }, { who: [ADA], where: [GEN], size: ['l'] }, dir);
        expect(data.components).toEqual([
            { type: 1, components: [{ type: 4, custom_id: 'topic', value: 'help' }] },
            { type: 18, component: { type: 5, custom_id: 'who', values: [ADA] } },
            { type: 18, component: { type: 8, custom_id: 'where', values: [GEN] } },
            { type: 18, component: { type: 3, custom_id: 'size', values: ['l'] } },
        ]);
        expect(Object.keys((data.resolved as { users: object }).users)).toEqual([ADA]);
        expect(Object.keys((data.resolved as { channels: object }).channels)).toEqual([GEN]);
    });
    it('required / min / max errors', () => {
        const m = parseModal(raw)!;
        expect(selectFieldError(m.selects[0], [])).toMatch(/at least one/);
        expect(selectFieldError(m.selects[1], [])).toBeNull();
        expect(selectFieldError(m.selects[0], [ADA, BOB, ZED])).toMatch(/at most 2/);
    });
    it('a select loose in an action row still makes the form unshowable', () => {
        expect(parseModal({ custom_id: 'x', title: 'x', components: [{ type: 1, components: [{ type: 5, custom_id: 'u' }] }] })).toBeNull();
    });
});

describe('which private message an update changes', () => {
    const IX_A = U(500), IX_B = U(501), IX_C = U(502), M1 = U(600), M2 = U(601);
    const list = [{ id: M1, interactionId: IX_A }, { id: M2, interactionId: IX_C }];
    it('a bot editing its own private reply (same interaction)', () => {
        expect(updateTarget(list, IX_A, M1, null)).toBe(M1);
    });
    it('a click on a private message: the update of that click lands on it', () => {
        expect(updateTarget(list, IX_B, M1, { messageId: M1, messageEphemeral: true })).toBe(M1);
    });
    it('the server cannot move an update onto another private message', () => {
        expect(updateTarget(list, IX_B, M2, { messageId: M1, messageEphemeral: true })).toBeNull();
        expect(updateTarget(list, IX_A, M2, null)).toBeNull();
        expect(updateTarget(list, IX_B, U(999), { messageId: M1, messageEphemeral: true })).toBeNull();
    });
    it('an API without message ids: the clicked message, else this interaction\'s own reply', () => {
        expect(updateTarget(list, IX_B, null, { messageId: M1, messageEphemeral: true })).toBe(M1);
        expect(updateTarget(list, IX_C, null, null)).toBe(M2);
        expect(updateTarget(list, IX_B, null, null)).toBeNull();
    });
});
