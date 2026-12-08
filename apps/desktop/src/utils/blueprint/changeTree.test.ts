import { describe, expect, it } from 'vitest';
import type { Op, Plan } from '@cipherline/shared';
import { buildChangeTree, compactReview, compactStructure, decisionCopy, decisionsFor, deletionCount, deletionSummary, readStructure, readTarget, rememberConflicts, withLiveLayout, type TreeItem, type TreeStructure } from './changeTree';
import type { ConflictRow } from './templateApplyModel';

const plan = (ops: Op[], matched: Partial<Plan['matched']> = {}): Plan => ({
    ops, left_alone: [], warnings: [],
    matched: { roles: {}, categories: {}, channels: {}, menus: {}, automations: {}, ...matched },
    counts: { new_roles: 0, new_categories: 0, new_dividers: 0, new_channels: 0, new_automations: 0, new_role_menus: 0, changed: 0, conflicts: 0, blocked: 0 },
});
const current: TreeStructure = {
    categories: [
        { id: 'k1', ref: 'k:community', name: 'Community', kind: 'text', position: 0, parent: null },
        { id: 'k2', ref: 'k:archive', name: 'Archive', kind: 'text', position: 1, parent: null },
    ],
    channels: [
        { id: 'c1', ref: 'c:general', name: 'general', kind: 'text', category: 'k:community', position: 0 },
        { id: 'c2', ref: 'c:old-memes', name: 'old-memes', kind: 'text', category: 'k:community', position: 1 },
        { id: 'c3', ref: 'c:2023', name: '2023-events', kind: 'text', category: 'k:archive', position: 0 },
    ],
    roles: [{ id: 'r1', ref: 'r:mods', name: 'Mods', position: 2 }, { id: 'r2', ref: 'r:muted', name: 'Muted', position: 1 }],
};
const flat = (items: readonly TreeItem[]): TreeItem[] => items.flatMap((i) => [i, ...flat(i.children ?? [])]);
const find = (tree: ReturnType<typeof buildChangeTree>, name: string) => tree.sections.flatMap((s) => flat(s.items)).find((i) => i.name === name);
const conflict = (ref: string, kind: string, resolution: 'keep_mine' | 'use_template' = 'keep_mine'): ConflictRow => ({ ref, kind, name: ref, message: 'x', lines: [], resolution, ambiguous: false });

describe('buildChangeTree', () => {
    it('places adds, renames, moves, deletes and role changes in the server’s own structure, with counts and a deletion summary', () => {
        const tree = buildChangeTree({
            plan: plan([
                { op: 'create_channel', ref: 'c:new', name: 'event-chat', kind: 'text', category: 'k:community' } as unknown as Op,
                { op: 'update_role', ref: 'r:mods', id: 'r1', name: 'Mods', fields: [{ field: 'permissions', from: ['SEND_MESSAGES'], to: ['SEND_MESSAGES', 'KICK_MEMBERS'] }] } as unknown as Op,
            ], { categories: { 'k:community': 'k1' } }),
            current, desired: null,
            direct: [
                { key: 'edit:c1', kind: 'edit', text: 'Change #general', lines: [], red: false, target: { kind: 'channel', id: 'c1', name: 'general', rename: 'lobby' } },
                { key: 'delete:c2', kind: 'delete', text: 'Delete #old-memes', lines: [], red: true, target: { kind: 'channel', id: 'c2', name: 'old-memes' } },
                { key: 'delete:k2', kind: 'delete', text: 'Delete Archive', lines: [], red: true, target: { kind: 'category', id: 'k2', name: 'Archive', withContents: { channels: 1, subcategories: 0, dividers: 0 } } },
                { key: 'delete:r2', kind: 'delete', text: 'Delete Muted', lines: [], red: true, target: { kind: 'role', id: 'r2', name: 'Muted', holders: 3 } },
                { key: 'member:ban', kind: 'member', text: 'Ban spambot', lines: [], red: true },
            ],
        });
        expect(tree.sections.map((s) => s.id)).toEqual(['channels', 'roles', 'members']);
        const community = find(tree, 'Community')!;
        expect(community.children!.map((c) => [c.name, c.mark])).toEqual(expect.arrayContaining([['event-chat', 'add'], ['general', 'change'], ['old-memes', 'remove']]));
        expect(find(tree, 'general')!.renameTo).toBe('lobby');
        // deleting a category takes everything in it with it
        expect(find(tree, 'Archive')!.mark).toBe('remove');
        expect(find(tree, '2023-events')!.mark).toBe('remove');
        expect(find(tree, 'Muted')!.note).toContain('3 members');
        expect(find(tree, 'Mods')!.details.join(' ')).toContain('kick members');
        expect(tree.deletions.channels).toEqual(expect.arrayContaining(['old-memes', '2023-events']));
        expect(tree.deletions.categories).toEqual(['Archive']);
        expect(tree.deletions.roles).toEqual(['Muted']);
        expect(deletionCount(tree.deletions)).toBe(4);
        expect(deletionSummary(tree.deletions)).toBe('This deletes 2 channels, 1 category and 1 role. Deleted channels lose all their messages, and this can’t be undone.');
        expect(tree.totals.remove).toBe(4);
        expect(tree.totals.add).toBe(1);
    });

    it('a plan row for something missing from the current structure still shows (never silently dropped)', () => {
        const tree = buildChangeTree({ plan: plan([{ op: 'update_role', ref: 'r:ghost', id: 'zz', name: 'Ghost', fields: [] } as unknown as Op]), current: null, desired: null });
        expect(find(tree, 'Ghost')?.mark).toBe('change');
    });

    it('a moderation conflict shows as a setting to decide; "Keep yours" settles it as unchanged', () => {
        const ops = [{ op: 'conflict', kind: 'moderation', ref: 'moderation.spam', name: 'spam', message: 'x', fields: [], resolution: 'keep_mine' } as unknown as Op];
        expect(find(buildChangeTree({ plan: plan(ops), current, desired: null }), 'Spam protection')).toMatchObject({ mark: 'decide', decideRef: 'moderation.spam' });
        const kept = find(buildChangeTree({ plan: plan(ops), current, desired: null, keptYours: new Set(['moderation.spam']) }), 'Spam protection');
        // kept as it is and nothing else about it changes: it drops out of the change list instead of reading "to decide"
        expect(kept?.mark ?? 'same').toBe('same');
    });

    it('nothing deleted → no summary', () => {
        const tree = buildChangeTree({ plan: plan([]), current, desired: null });
        expect(deletionSummary(tree.deletions)).toBeNull();
        expect(tree.empty).toBe(true);
    });
});

describe('decisions', () => {
    it('a card stays after "Use the template’s" makes its conflict disappear from the new plan, shown as settled', () => {
        let seen = rememberConflicts(new Map(), [conflict('r:mods', 'role'), conflict('moderation.spam', 'moderation')]);
        // the re-plan after choosing: r:mods became an update, spam is still a conflict
        const now = [conflict('moderation.spam', 'moderation')];
        seen = rememberConflicts(seen, now);
        const d = decisionsFor(seen, now, { 'r:mods': 'use_template' });
        expect(d.map((x) => [x.ref, x.chosen, x.settled, x.unsupported])).toEqual([['r:mods', 'use_template', true, false], ['moderation.spam', 'keep_mine', false, false]]);
    });

    it('a choice the server could not apply (conflict still there) is flagged, not shown as done', () => {
        const now = [conflict('moderation.spam', 'moderation')];
        expect(decisionsFor(rememberConflicts(new Map(), now), now, { 'moderation.spam': 'use_template' })[0]).toMatchObject({ settled: false, unsupported: true });
    });

    it('a conflict that vanished without a "use theirs" choice (re-plan, left-out group) is not shown', () => {
        const seen = rememberConflicts(new Map(), [conflict('r:mods', 'role')]);
        expect(decisionsFor(seen, [], {})).toEqual([]);
    });

    it('copy names the section once, in plain words (no "mod settings settings")', () => {
        const c = decisionCopy({ ref: 'moderation.mod_settings', kind: 'moderation', name: 'mod_settings', message: 'Your mod settings settings are already set up differently.' }, 'template');
        expect(c.title).toBe('Moderator settings');
        expect(c.body).toBe('Your server already has its own moderator settings set up, and it is different from the template’s.');
        expect(c.body).not.toMatch(/settings settings/);
        expect(decisionCopy({ ref: 'moderation.spam', kind: 'moderation', name: 'spam', message: '' }, 'assistant').body).toContain('what the assistant proposed');
    });
});

describe('readTarget', () => {
    it('keeps known fields, drops junk, refuses a target with no kind or name', () => {
        expect(readTarget({ kind: 'role', id: 'r1', name: 'Muted', holders: 3, evil: 'x' })).toEqual({ kind: 'role', id: 'r1', name: 'Muted', holders: 3 });
        expect(readTarget({ kind: 'role' })).toBeNull();
        expect(readTarget('nope')).toBeNull();
        expect(readTarget({ kind: 'channel', id: 'c', name: 'a', position: Infinity })).toEqual({ kind: 'channel', id: 'c', name: 'a' });
    });
});

describe('compactReview (the folded review: end-state preview, one delete list, one dropdown per kind of setting)', () => {
    const tree = () => buildChangeTree({
        plan: plan([
            { op: 'create_channel', ref: 'c:new', name: 'event-chat', kind: 'text', category: 'k:community' } as unknown as Op,
            { op: 'update_role', ref: 'r:mods', id: 'r1', name: 'Mods', fields: [{ field: 'permissions', from: ['SEND_MESSAGES'], to: ['SEND_MESSAGES', 'KICK_MEMBERS'] }] } as unknown as Op,
            { op: 'conflict', kind: 'moderation', ref: 'moderation.spam', name: 'spam', message: 'x', fields: [], resolution: 'keep_mine' } as unknown as Op,
        ], { categories: { 'k:community': 'k1' } }),
        current, desired: null,
        direct: [
            { key: 'edit:c1', kind: 'edit', text: 'Change #general', lines: [], red: false, target: { kind: 'channel', id: 'c1', name: 'general', rename: 'lobby' } },
            { key: 'delete:c2', kind: 'delete', text: 'Delete #old-memes', lines: [], red: true, target: { kind: 'channel', id: 'c2', name: 'old-memes' } },
            { key: 'delete:k2', kind: 'delete', text: 'Delete Archive', lines: [], red: true, target: { kind: 'category', id: 'k2', name: 'Archive', withContents: { channels: 1, subcategories: 0, dividers: 0 } } },
            { key: 'delete:r2', kind: 'delete', text: 'Delete Muted', lines: [], red: true, target: { kind: 'role', id: 'r2', name: 'Muted', holders: 3 } },
            { key: 'member:ban', kind: 'member', text: 'Ban spambot', lines: [], red: true },
        ],
    });
    const names = (rows: ReturnType<typeof compactReview>['preview']): string[] => rows.flatMap((r) => [r.name, ...names(r.children ?? [])]);

    it('the preview is the end state: deleted rows are gone, new and renamed rows say so', () => {
        const c = compactReview(tree());
        expect(names(c.preview)).toEqual(expect.arrayContaining(['Community', 'event-chat', 'lobby']));
        expect(names(c.preview)).not.toEqual(expect.arrayContaining(['old-memes']));
        expect(names(c.preview)).not.toContain('Archive');
        expect(names(c.preview)).not.toContain('2023-events');
        const community = c.preview.find((r) => r.name === 'Community')!;
        expect(community.children!.find((r) => r.name === 'event-chat')!.tag).toBe('new');
        expect(community.children!.find((r) => r.name === 'lobby')).toMatchObject({ was: 'general', tag: 'renamed' });
        expect(c.previewCounts).toEqual({ channels: 2, categories: 1, dividers: 0 });
    });

    it('deletes are one flat list: a deleted category lists what goes with it instead of repeating each child, and each row links to its direct change', () => {
        const c = compactReview(tree());
        expect(c.deletes.map((d) => d.name).sort()).toEqual(['Archive', 'Muted', 'old-memes']);
        expect(c.deletes.find((d) => d.name === 'Archive')!.inside).toEqual(['#2023-events']);
        expect(c.deletes.find((d) => d.name === 'Archive')!.directKey).toBe('delete:k2');
        expect(c.deletes.find((d) => d.name === 'Muted')!.note).toContain('3 members');
    });

    it('settings fold into one dropdown per area, in a fixed order; a decision sits in its area; a role gaining a dangerous permission is red', () => {
        const c = compactReview(tree());
        expect(c.areas.map((a) => a.id)).toEqual(['channels', 'roles', 'moderation', 'members']);
        expect(c.areas.find((a) => a.id === 'moderation')!.decideRefs).toEqual(['moderation.spam']);
        const roles = c.areas.find((a) => a.id === 'roles')!;
        expect(roles.items.map((i) => i.name)).toEqual(['Mods']);
        expect(roles.red).toBe(1);
        expect(c.areas.find((a) => a.id === 'members')!.items[0].directKey).toBe('member:ban');
        // no area for nothing
        expect(compactReview(buildChangeTree({ plan: plan([]), current, desired: null })).areas).toEqual([]);
    });
});

describe('the channel preview draws the channel list as it is drawn: divider categories, sub-categories and dividers', () => {
    const st: TreeStructure = {
        categories: [
            { id: 'k1', ref: 'k:start', name: 'START HERE', kind: 'text', position: 0, parent: null },
            { id: 'k2', ref: 'k:gaming', name: 'Gaming', kind: 'text', position: 1, parent: null },
            { id: 'k3', ref: 'k:mc', name: 'Minecraft', kind: 'text', position: 20, parent: 'k:gaming' },
        ],
        channels: [
            { id: 'c1', ref: 'c:welcome', name: 'welcome', kind: 'text', category: 'k:start', position: 0 },
            { id: 'c2', ref: 'c:lfg', name: 'lfg', kind: 'text', category: 'k:gaming', position: 10 },
            { id: 'c3', ref: 'c:mc-chat', name: 'mc-chat', kind: 'text', category: 'k:mc', position: 0 },
            { id: 'c4', ref: 'c:voice', name: 'Squad', kind: 'huddle', category: 'k:gaming', position: 50 },
            { id: 'c5', ref: 'c:loose', name: 'loose', kind: 'text', category: null, position: 0 },
        ],
        roles: [],
    };
    const live = {
        categories: [{ category_id: 'k1', header_style: 'header', header_color: '#e0b84f' }, { category_id: 'k3', parent_category_id: 'k2', icon_name: 'Gamepad2' }],
        dividers: [
            { divider_id: 'd1', parent_category_id: 'k2', position: 40, style: 'pill', label: 'Voice', color: '#5fd3a5' },
            { divider_id: 'd2', parent_category_id: null, position: 1_000_000_000 + 0.5, style: 'label', label: 'Between', color: null },
            { divider_id: 'd3', parent_category_id: 'k3', position: 5, style: 'line', label: null, color: null },
        ],
    };
    const rows = (r: ReturnType<typeof compactReview>['preview']): string[] => r.flatMap((x) => [`${x.kind}${x.sub ? '(sub)' : ''}${x.look ? `[${x.look.style}]` : ''}:${x.name}`, ...rows(x.children ?? []).map((y) => `  ${y}`)]);

    it('fills dividers and divider looks in from the live list, and orders every container the way the list does', () => {
        // (the preview is shown when the channel list changes at all: here one new uncategorized channel)
        const tree = buildChangeTree({ plan: plan([{ op: 'create_channel', ref: 'c:new', name: 'new-chan', kind: 'text', category: null } as unknown as Op]), current: withLiveLayout(st, live), desired: null });
        expect(rows(compactReview(tree).preview)).toEqual([
            'channel:loose',
            'channel:new-chan',
            'category[header]:START HERE',
            '  channel:welcome',
            'divider[label]:Between',
            'category:Gaming',
            '  channel:lfg',
            '  category(sub):Minecraft',
            '    channel:mc-chat',
            '    divider[line]:',
            '  divider[pill]:Voice',
            '  call:Squad',
        ]);
        const c = compactReview(tree);
        expect(c.previewCounts).toEqual({ channels: 6, categories: 3, dividers: 3 });
        expect(c.preview[2].look).toEqual({ style: 'header', color: '#e0b84f' });
    });

    it('a structure that carries its own dividers keeps them; a described doc\'s header_style and dividers are read by compactStructure', () => {
        const own = { ...st, dividers: [{ id: 'x', ref: 'd:x', category: null, style: 'dots', label: null, color: null, position: 1 }] };
        expect(withLiveLayout(own, live)!.dividers!.map((d) => d.ref)).toEqual(['d:x']);
        expect(withLiveLayout(null, live)).toBeNull();
        const bp = { structure: { roles: [], channels: [], categories: [{ ref: 'k:a', name: 'A', kind: 'text', position: 0, overrides: [], header_style: 'pill', header_color: '#112233' }], dividers: [{ ref: 'd:1', id: 'd1', category: 'k:a', style: 'label', label: 'Hi', position: 3 }, 'junk'] } } as never;
        const s = compactStructure(bp)!;
        expect(s.categories[0]).toMatchObject({ style: 'pill', color: '#112233' });
        expect(s.dividers).toEqual([{ id: 'd1', ref: 'd:1', category: 'k:a', style: 'label', label: 'Hi', color: null, position: 3, before: null }]);
        // and back out of a review payload
        expect(readStructure(JSON.parse(JSON.stringify(s)))).toEqual(s);
    });

    it('a new sub-category goes inside its parent, and a new divider (create_divider) sits just above the item it is placed before', () => {
        const desired: TreeStructure = {
            categories: [{ id: null, ref: 'k:tour', name: 'Tournaments', kind: 'text', position: 3, parent: 'k:gaming' }],
            channels: [], roles: [],
            dividers: [{ id: null, ref: 'd:new', category: 'k:gaming', style: 'header', label: 'Schedule', color: null, position: null, before: 'c:voice' }],
        };
        const tree = buildChangeTree({
            plan: plan([
                { op: 'create_category', ref: 'k:tour', name: 'Tournaments', kind: 'text' } as unknown as Op,
                { op: 'create_divider', ref: 'd:new', name: 'Schedule', category: 'k:gaming', style: 'header' } as unknown as Op,
            ], { categories: { 'k:gaming': 'k2' } }),
            current: withLiveLayout(st, live), desired,
        });
        const gaming = compactReview(tree).preview.find((r) => r.name === 'Gaming')!;
        expect(gaming.children!.map((r) => `${r.kind}:${r.name}:${r.tag ?? ''}`)).toEqual([
            'channel:lfg:', 'category:Minecraft:', 'divider:Voice:', 'divider:Schedule:new', 'call:Squad:', 'category:Tournaments:new',
        ]);
        expect(gaming.children!.find((r) => r.name === 'Tournaments')!.sub).toBe(true);
    });

    it('deleting a category with everything in it removes its dividers too, without counting them as channels', () => {
        const tree = buildChangeTree({
            plan: plan([]), current: withLiveLayout(st, live), desired: null,
            direct: [{ key: 'delete:k2', kind: 'delete', text: 'Delete Gaming', lines: [], red: true, target: { kind: 'category', id: 'k2', name: 'Gaming', withContents: { channels: 3, subcategories: 1, dividers: 2 } } }],
        });
        expect(tree.deletions.channels.sort()).toEqual(['Squad', 'lfg', 'mc-chat']);
        const c = compactReview(tree);
        expect(c.deletes.find((d) => d.name === 'Gaming')!.inside).toEqual(['#lfg', 'Minecraft', '#mc-chat', 'Squad']);
        expect(rows(c.preview).join('|')).not.toContain('Voice');
    });
});
