import { describe, it, expect } from 'vitest';
import { BLUEPRINT_SCHEMA, diffBlueprint, templateById, validateBlueprint, type BlueprintV1 } from '@cipherline/shared';
import { applyRulesPatch, buildBatch, dangerousPermissions, diffRules, type DraftItem, type RulesPatch } from './batch';
import { emptyPresetState, presetUnavailableReason, type PresetState } from '../rules/rulePresets';

const ROLE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CH_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const CURRENT: BlueprintV1 = {
    schema: BLUEPRINT_SCHEMA, meta: { title: 'Raid Night', features: ['structure@1'] }, server: { name: 'Raid Night' },
    structure: {
        everyone_permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'],
        roles: [{ ref: 'r:mods', id: ROLE_ID, name: 'Mods', color: null, hoisted: true, mentionable: false, permissions: ['KICK_MEMBERS'], position: 2 }],
        categories: [{ ref: 'k:general', id: CAT_ID, name: 'General', kind: 'text', position: 0, overrides: [] }],
        channels: [{ ref: 'c:rules', id: CH_ID, name: 'rules', kind: 'text', category: 'k:general', position: 0, topic: 'Be kind', overrides: [] }],
    },
    safety: { level: 'balanced' },
};
const tpl = (id: string) => templateById(id)?.blueprint ?? null;
const item = (tool: string, args: Record<string, unknown>, key = tool): DraftItem => ({ key, tool, args });
const build = (items: DraftItem[], current: BlueprintV1 | null = CURRENT) => buildBatch({ items, current, template: tpl });

describe('new server from a template', () => {
    it('is exactly the template, named, with its source; nothing else may be mixed in', () => {
        const b = build([item('create_server_from_template', { template_id: 'gaming', name: 'Raid Night' })], null);
        expect(b.problems).toEqual([]);
        expect(b.newServer).toEqual({ template_id: 'gaming', name: 'Raid Night' });
        expect(b.source).toEqual({ kind: 'template', template_id: 'gaming' });
        expect(b.bundle!.meta.title).toBe(templateById('gaming')!.blueprint.meta.title);
        expect(b.parts.length).toBeGreaterThan(0);
        expect(build([item('create_server_from_template', { template_id: 'gaming', name: 'x' }), item('start_lockdown', {})], null).problems.join(' ')).toMatch(/on its own/);
    });
    it('an unknown template is a problem the assistant can read; the shipped template is not mutated by the build', () => {
        expect(build([item('create_server_from_template', { template_id: 'nope', name: 'x' })], null).problems).toEqual(['There is no template called "nope".']);
        const before = JSON.stringify(templateById('gaming')!.blueprint);
        const b = build([item('apply_blueprint', { template_id: 'gaming' }), item('upsert_channel', { channel: 'c:extra', name: 'extra' })]);
        expect(b.bundle!.structure!.channels.some((c) => c.ref === 'c:extra')).toBe(true);
        expect(JSON.stringify(templateById('gaming')!.blueprint)).toBe(before);
    });
});

describe('structure items become a partial blueprint that the shared validator accepts', () => {
    it('adds a category, a channel in it, a role and an override; absent sections stay absent ("don\'t touch")', () => {
        const b = build([
            item('upsert_category', { category: 'k:events', name: 'Events', kind: 'text', private: true }),
            item('upsert_channel', { channel: 'c:announcements', name: 'announcements', kind: 'text', category: 'k:events', slowmode_seconds: 30, topic: 'News' }),
            item('upsert_role', { role: 'r:helpers', name: 'Helpers', permissions: ['SEND_MESSAGES'] }),
            item('set_overrides', { target: 'c:announcements', role: 'r:everyone', deny: ['SEND_MESSAGES'] }),
        ]);
        expect(b.problems).toEqual([]);
        const bp = b.bundle!;
        expect(bp.safety).toBeUndefined();
        expect(bp.automations).toBeUndefined();
        expect(bp.structure!.categories[0]).toMatchObject({ ref: 'k:events', name: 'Events', overrides: [{ subject: 'r:everyone', allow: [], deny: ['VIEW_CHANNEL'] }] });
        expect(bp.structure!.channels[0]).toMatchObject({ ref: 'c:announcements', category: 'k:events', slowmode_seconds: 30, topic: 'News', overrides: [{ subject: 'r:everyone', allow: [], deny: ['SEND_MESSAGES'] }] });
        expect(bp.structure!.roles[0]).toMatchObject({ ref: 'r:helpers', name: 'Helpers', permissions: ['SEND_MESSAGES'] });
        expect(bp.meta.features).toEqual(['structure@1']);
        expect(b.parts).toEqual(['structure']);
        const v = validateBlueprint(bp, { where: 'client' });
        expect(v.errors).toEqual([]);
    });

    it('an existing object addressed by ID is matched through the current export and edited in place (its ref and name kept)', () => {
        const b = build([item('upsert_channel', { channel: CH_ID, name: 'Rules', topic: 'Read these', slowmode_seconds: 10 }), item('upsert_role', { role: ROLE_ID, name: 'mods', permissions: ['KICK_MEMBERS', 'MANAGE_MESSAGES'] })]);
        expect(b.problems).toEqual([]); // the name matches case-insensitively
        expect(b.bundle!.structure!.channels[0]).toMatchObject({ ref: 'c:rules', topic: 'Read these', slowmode_seconds: 10, category: 'k:general' });
        expect(b.bundle!.structure!.roles[0]).toMatchObject({ ref: 'r:mods', permissions: ['KICK_MEMBERS', 'MANAGE_MESSAGES'] });
        // the same object upserted twice is ONE entry
        const twice = build([item('upsert_channel', { channel: CH_ID, name: 'rules', topic: 'a' }, 'k1'), item('upsert_channel', { channel: 'c:rules', name: 'rules', slowmode_seconds: 5 }, 'k2')]);
        expect(twice.bundle!.structure!.channels).toHaveLength(1);
        expect(twice.bundle!.structure!.channels[0]).toMatchObject({ topic: 'a', slowmode_seconds: 5 });
    });

    it('renaming an existing object, and ids that do not exist, are problems (matching is by name; the plan would create a second one)', () => {
        expect(build([item('upsert_channel', { channel: CH_ID, name: 'new-name' })]).problems.join(' ')).toMatch(/Renaming #rules is not supported/);
        expect(build([item('upsert_role', { role: ROLE_ID, name: 'Admins' })]).problems.join(' ')).toMatch(/Renaming the role "Mods"/);
        expect(build([item('upsert_category', { category: CAT_ID, name: 'Other' })]).problems.join(' ')).toMatch(/Renaming the category/);
        expect(build([item('upsert_channel', { channel: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'x' })]).problems.join(' ')).toMatch(/No channel with id/);
        expect(build([item('upsert_channel', { channel: 'c:new', name: 'new', category: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' })]).problems.join(' ')).toMatch(/No category with id/);
        expect(build([item('set_overrides', { target: 'c:nowhere', role: 'r:mods', deny: ['SEND_MESSAGES'] })]).problems.join(' ')).toMatch(/not a channel or category/);
    });

    it('overrides: an id-addressed role becomes its ref; the same subject is replaced, not duplicated; ADMINISTRATOR in allow is flagged red', () => {
        const b = build([
            item('set_overrides', { target: CH_ID, role: ROLE_ID, allow: ['SEND_MESSAGES'] }, 'o1'),
            item('set_overrides', { target: 'c:rules', role: 'r:mods', allow: ['ADMINISTRATOR'], deny: [] }, 'o2'),
        ]);
        expect(b.bundle!.structure!.channels[0].overrides).toEqual([{ subject: 'r:mods', allow: ['ADMINISTRATOR'], deny: [] }]);
        expect(b.dangerous.join(' ')).toMatch(/administrator/);
    });

    it('dangerous permissions are named in plain words for the red rows', () => {
        expect(dangerousPermissions(['SEND_MESSAGES', 'KICK_MEMBERS', 'BAN_MEMBERS', 'MANAGE_ROLES', 'ADMINISTRATOR'])).toEqual(['ADMINISTRATOR', 'KICK_MEMBERS', 'BAN_MEMBERS', 'MANAGE_ROLES']);
        expect(dangerousPermissions(['SEND_MESSAGES', 'VIEW_CHANNEL'])).toEqual([]);
        const b = build([item('upsert_role', { role: 'r:enforcers', name: 'Enforcers', permissions: ['KICK_MEMBERS', 'BAN_MEMBERS'] })]);
        expect(b.dangerous[0]).toBe('The role Enforcers would be able to: kick members, ban members.');
    });
});

describe('settings sections', () => {
    it('set_safety folds the current level in, merges knobs, and NEVER weakens unless asked (then it is red)', () => {
        const safe = build([item('set_safety', { overrides: { join: { approval: 'always' } }, rules_gate: true })]);
        expect(safe.bundle!.safety).toMatchObject({ level: 'balanced', overrides: { join: { approval: 'always' } }, rules_gate: true });
        expect(safe.mergeSafety).toBe('keep_stronger');
        expect(safe.dangerous).toEqual([]);
        const weak = build([item('set_safety', { level: 'relaxed', allow_weaker: true })]);
        expect(weak.mergeSafety).toBe('use_template');
        expect(weak.dangerous[0]).toMatch(/weaker/);
        const two = build([item('set_safety', { level: 'strict' }), item('set_moderation_settings', { moderation: { ladder: { enabled: true } }, logs: { mod_log_channel: 'c:rules' } })]);
        expect(two.bundle!.safety!.level).toBe('strict');
        expect(two.bundle!.moderation).toEqual({ ladder: { enabled: true } });
        expect(two.bundle!.logs).toEqual({ mod_log_channel: 'c:rules' });
        expect(two.bundle!.meta.features).toEqual(expect.arrayContaining(['safety@1', 'mod@1', 'logs@1']));
    });

    it('automations, role menus, welcome and info cards go in by ref; the same ref replaces; a card in an id-addressed channel resolves its ref', () => {
        const b = build([
            item('upsert_automation', { ref: 'a:welcome', doc: { name: 'v1' } }, 'a1'), item('upsert_automation', { ref: 'a:welcome', doc: { name: 'v2' } }, 'a2'),
            item('upsert_role_menu', { ref: 'm:games', menu: { name: 'Games' } }), item('set_welcome', { welcome: { notice: true } }),
            item('upsert_info_card', { ref: 'i:rules', channel: CH_ID, pin: 'top', card: { title: 'Rules' }, fallback_text: 'Rules' }),
        ]);
        expect(b.problems).toEqual([]);
        expect(b.bundle!.automations).toEqual([{ ref: 'a:welcome', doc: { name: 'v2' } }]);
        expect(b.bundle!.role_menus![0]).toMatchObject({ ref: 'm:games' });
        expect(b.bundle!.welcome).toEqual({ notice: true });
        expect(b.bundle!.info_cards![0]).toMatchObject({ ref: 'i:rules', channel: 'c:rules', pin: 'top', fallback_text: 'Rules' });
        expect(b.parts).toEqual(expect.arrayContaining(['welcome', 'automations']));
        expect(b.bundle!.meta.features).toEqual(expect.arrayContaining(['automations@1', 'role_menus@1', 'welcome@1', 'info_cards@1']));
    });

    it('apply_blueprint: the document is used as given (cloned), parts and merge honoured; "use_blueprint" is flagged red', () => {
        const doc = { schema: BLUEPRINT_SCHEMA, meta: { title: 'Mine', features: [] }, safety: { level: 'strict' } };
        const b = build([item('apply_blueprint', { blueprint: doc, parts: ['safety'], merge: 'use_blueprint' })]);
        expect(b.bundle!.meta.title).toBe('Mine');
        expect(b.bundle!.meta.features).toEqual(['safety@1']);
        expect(b.parts).toEqual(['safety']);
        expect(b.mergeSafety).toBe('use_template');
        expect(b.dangerous).toHaveLength(1);
        expect(b.bundle).not.toBe(doc);
    });

    it('an item the builder has never heard of is a problem, not a silent no-op', () => {
        expect(build([item('delete_everything', {})]).problems).toEqual(['Unknown change "delete_everything".']);
    });
});

describe('lockdown', () => {
    it('an assistant never starts an open-ended lockdown (default one hour), and starting one is a red row', () => {
        const b = build([item('start_lockdown', { join_mode: 'pause' })]);
        expect(b.lockdown).toEqual({ action: 'start', body: { duration_minutes: 60, join_mode: 'pause' } });
        expect(b.dangerous[0]).toMatch(/LOCKDOWN/);
        expect(build([item('start_lockdown', { duration_minutes: 30, quarantine_recent: true, slowmode_seconds: 20 })]).lockdown).toEqual({ action: 'start', body: { duration_minutes: 30, quarantine_recent: true, slowmode_seconds: 20 } });
        const end = build([item('end_lockdown', {})]);
        expect(end.lockdown).toEqual({ action: 'end' });
        expect(end.dangerous).toEqual([]);
        expect(b.bundle).toBeNull();
    });
});

describe('rules patch (the device half)', () => {
    const patch = (p: Partial<RulesPatch>): RulesPatch => ({ set: [], off: [], list: null, ...p });
    const before: PresetState = { ...emptyPresetState(), enabled: { caps_spam: true, mention_spam: true }, advanced: { mention_spam: { test_only: true } }, customWords: ['old'] };

    it('turns filters on / off, sets test and alert-only modes, keeps what it was not told about', () => {
        const next = applyRulesPatch(before, patch({ set: [{ preset: 'invite_links', mode: 'test', explanation: 'No invites' }, { preset: 'mention_spam', mode: 'on' }, { preset: 'scam_links', mode: 'alert_only' }], off: ['caps_spam'] }));
        expect(next.enabled).toMatchObject({ invite_links: true, mention_spam: true, scam_links: true, caps_spam: false });
        expect(next.advanced.invite_links).toEqual({ test_only: true, explanation: 'No invites' });
        expect(next.advanced.mention_spam).toBeUndefined(); // test -> on clears test_only
        expect(next.advanced.scam_links).toEqual({ alert_only: true });
        expect(before.enabled.caps_spam).toBe(true); // the input is not mutated
        expect(before.advanced.mention_spam).toEqual({ test_only: true });
    });

    it('the custom list: "add" keeps the existing words and de-duplicates case-insensitively; "replace" swaps it; it also switches the rule on', () => {
        const add = applyRulesPatch(before, patch({ list: { entries: ['New', 'OLD', ' spaced   word '], mode: 'add' } }));
        expect(add.customWords).toEqual(['old', 'New', 'spaced word']);
        expect(add.enabled.custom_words).toBe(true);
        const rep = applyRulesPatch(before, patch({ list: { entries: ['only'], mode: 'replace', name: 'My list' } }));
        expect(rep.customWords).toEqual(['only']);
        expect(rep.customListName).toBe('My list');
        expect(before.customWords).toEqual(['old']);
    });

    it('the review diff words each change; test -> on and turning a filter off are RED; added / removed words are listed for the user', () => {
        const p = patch({ set: [{ preset: 'invite_links', mode: 'on' }, { preset: 'mention_spam', mode: 'on' }], off: ['caps_spam'], list: { entries: ['fresh'], mode: 'replace' } });
        const d = diffRules(before, applyRulesPatch(before, p), p, presetUnavailableReason);
        const row = (needle: string) => d.rows.find((r) => r.text.includes(needle))!;
        expect(row('Turn on the filter: Block invite links').kind).toBe('add'); expect(row('Turn on the filter: Block invite links').red).toBeFalsy();
        expect(row('from test mode to ON')).toMatchObject({ kind: 'change', red: true });
        expect(row('Turn OFF the filter: Block shouting')).toMatchObject({ kind: 'remove', red: true });
        expect(d.words).toEqual({ added: ['fresh'], removed: ['old'], total_after: 1, mode: 'replace' });
        expect(d.rows.at(-1)!.red).toBe(true); // replacing removes words
        expect(d.rows.at(-1)!.text).toMatch(/stay encrypted/);
    });

    it('a filter that cannot be on yet (no words, empty starter list) is reported as a problem, not applied', () => {
        const p = patch({ set: [{ preset: 'custom_words', mode: 'on' } as never] });
        const d = diffRules(emptyPresetState(), applyRulesPatch(emptyPresetState(), p), p, presetUnavailableReason);
        expect(d.unavailable[0]).toMatch(/Add at least one word/);
        expect(d.rows).toEqual([]);
    });

    it('a filter switched on AND off in one change set is flagged as a contradiction', () => {
        const b = build([item('upsert_content_rule', { preset: 'slurs' }), item('remove_content_rule', { preset: 'slurs' })]);
        expect(b.problems.join(' ')).toMatch(/both turned on and off/);
    });
});

describe('existing objects: no ids in the partial bundle, refs close over the server (cloud-mcp fixes)', () => {
    const CUR: BlueprintV1 = {
        ...CURRENT,
        structure: {
            ...CURRENT.structure!,
            roles: [...CURRENT.structure!.roles, { ref: 'r:regulars', id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'Regulars', color: null, hoisted: false, mentionable: false, permissions: ['SEND_MESSAGES'], position: 1 }],
            channels: [...CURRENT.structure!.channels, { ref: 'c:welcome', id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name: 'welcome', kind: 'text', category: 'k:general', position: 1, overrides: [{ subject: 'r:regulars', allow: ['SEND_MESSAGES'], deny: [] }] }],
        },
    };
    const clean = (b: ReturnType<typeof build>) => {
        expect(b.problems).toEqual([]);
        const v = validateBlueprint(b.bundle, { where: 'client' });
        expect(v.errors).toEqual([]);
    };
    const noStructureOps = (b: ReturnType<typeof build>) => {
        const plan = diffBlueprint(CUR, b.bundle!, { parts: b.parts.filter((p) => p === 'structure') });
        expect(plan.ops.filter((o) => ['create_role', 'create_category', 'create_channel', 'update_role', 'update_channel'].includes(o.op))).toEqual([]);
    };
    it('an override on an existing channel carries no id and validates clean', () => {
        const b = build([item('set_overrides', { target: CH_ID, role: 'r:mods', allow: ['SEND_MESSAGES'] })], CUR);
        expect(JSON.stringify(b.bundle)).not.toContain(CH_ID);
        clean(b);
    });
    it('upsert on an existing channel / category / role strips the id too', () => {
        for (const it of [item('upsert_channel', { channel: CH_ID, name: 'rules' }), item('upsert_category', { category: CAT_ID, name: 'General', private: true }), item('upsert_role', { role: ROLE_ID, name: 'Mods', permissions: ['KICK_MEMBERS'] })]) {
            const b = build([it], CUR);
            expect(b.bundle!.structure!.channels.concat(b.bundle!.structure!.categories as never, b.bundle!.structure!.roles as never).every((x) => (x as { id?: string }).id === undefined)).toBe(true);
            clean(b);
        }
    });
    it('an automation that adds an existing role by ref and by uuid validates clean, becomes a ref, and plans no structure change', () => {
        const doc = (role: string) => ({ schema: 'cipherline.automation/v1', name: 'Greet', category: 'roles', enabled: true, mode: 'on', trigger: { kind: 'member_joined' }, conditions: [], actions: [{ type: 'add_role', role_id: role }] });
        for (const role of ['r:regulars', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd']) {
            const b = build([item('upsert_automation', { ref: 'a:greet', doc: doc(role) })], CUR);
            clean(b);
            expect((b.bundle!.automations![0].doc as { actions: Array<{ role_id: string }> }).actions[0].role_id).toBe('r:regulars');
            expect(b.bundle!.structure!.roles.map((r) => r.ref)).toEqual(['r:regulars']);
            noStructureOps(b);
        }
    });
    it('welcome, info cards, logs, sticky roles, activity and the system channel may name existing objects; r:everyone is never copied; unknown refs are still reported', () => {
        const b = build([
            item('set_welcome', { welcome: { channel: 'c:welcome', starting_roles: ['r:regulars', 'r:everyone'] } }),
            item('upsert_info_card', { ref: 'i:rules', channel: 'c:rules', card: { title: 't', body: 'b' } }),
            item('set_moderation_settings', { logs: { mod_log_channel: 'c:welcome' } }),
        ], CUR);
        const refs = (l: Array<{ ref: string }> | undefined) => (l ?? []).map((x) => x.ref).sort();
        expect(refs(b.bundle!.structure!.roles)).toEqual(['r:regulars']);
        expect(refs(b.bundle!.structure!.channels)).toEqual(['c:rules', 'c:welcome']);
        expect(refs(b.bundle!.structure!.categories)).toEqual(['k:general']);
        noStructureOps(b);
        const bad = build([item('set_welcome', { welcome: { channel: 'c:nowhere' } })], CUR);
        expect(validateBlueprint(bad.bundle, { where: 'client' }).errors.length).toBeGreaterThan(0);
    });
});

describe('roles drafted without a position', () => {
    it('get distinct places below every placed role, first drafted highest', () => {
        const b = build([
            item('upsert_role', { role: 'r:boss', name: 'Boss', position: 5 }, 'r1'),
            item('upsert_role', { role: 'r:first', name: 'First' }, 'r2'),
            item('upsert_role', { role: 'r:second', name: 'Second' }, 'r3'),
        ]);
        const roles = b.bundle!.structure!.roles.filter((r) => r.ref !== 'r:everyone');
        const pos = Object.fromEntries(roles.map((r) => [r.ref, r.position]));
        expect(new Set(roles.map((r) => r.position)).size).toBe(roles.length);
        expect(pos['r:boss']).toBeGreaterThan(pos['r:first']);
        expect(pos['r:first']).toBeGreaterThan(pos['r:second']);
    });
});

describe('applyRulesPatch exemptions', () => {
    it('an explicit empty exempt_roles clears them; absent keeps them', async () => {
        const { applyRulesPatch } = await import('./batch');
        const { emptyPresetState } = await import('../rules/rulePresets');
        const st = { ...emptyPresetState(), advanced: { invite_links: { exempt_roles: ['r1'] } } } as never;
        const cleared = applyRulesPatch(st, { set: [{ preset: 'invite_links', mode: 'on', exempt_roles: [] }], off: [], list: null } as never);
        expect((cleared.advanced as any).invite_links?.exempt_roles).toBeUndefined();
        const kept = applyRulesPatch(st, { set: [{ preset: 'invite_links', mode: 'on' }], off: [], list: null } as never);
        expect((kept.advanced as any).invite_links?.exempt_roles).toEqual(['r1']);
    });
    it('a channel scope excludes channels from a filter; "all" removes it', async () => {
        const { applyRulesPatch } = await import('./batch');
        const { emptyPresetState } = await import('../rules/rulePresets');
        const st = emptyPresetState() as never;
        const a = applyRulesPatch(st, { set: [{ preset: 'invite_links', mode: 'on', scope: { channels: 'exclude', channel_ids: ['c1'] } }], off: [], list: null } as never);
        expect((a.advanced as any).invite_links.scope).toEqual({ channels: 'exclude', channel_ids: ['c1'] });
        const b = applyRulesPatch(a, { set: [{ preset: 'invite_links', mode: 'on', scope: { channels: 'all' } }], off: [], list: null } as never);
        expect((b.advanced as any).invite_links?.scope).toBeUndefined();
    });
    it('cards from a template are not pinned', async () => {
        const { TEMPLATES } = await import('@cipherline/shared');
        const t = (TEMPLATES as any[]).find((x) => (x.blueprint.info_cards ?? []).some((c: any) => c.pin));
        expect(t).toBeTruthy();
        const b = buildBatch({ items: [{ key: 'a', tool: 'apply_blueprint', args: { template_id: t.id } }], current: null, template: () => t.blueprint });
        expect((b.bundle?.info_cards ?? []).every((c) => c.pin === undefined)).toBe(true);
    });
    it('activity and sticky_roles reject made-up fields instead of dropping them', async () => {
        const { validateBlueprint, BLUEPRINT_SCHEMA } = await import('@cipherline/shared');
        const base = { schema: BLUEPRINT_SCHEMA, meta: { title: 'X', features: ['activity@1'] } };
        const v = validateBlueprint({ ...base, activity: { enabled: true, leaderboard: true, tz: 'UTC', level_roles: [] } } as never, { where: 'server' } as never);
        expect(v.errors.map((e: any) => e.code + ':' + e.path)).toContain('UNKNOWN_FIELD:activity.level_roles');
    });
});

describe('settings only a setup file a person imports may carry', () => {
    it('a draft with a welcome channel or an automod action is a problem, by item and in a whole blueprint', () => {
        for (const moderation of [{ landing: { channel_id: CH_ID } }, { automod: { bypass_action: 'delete' } }]) {
            const key = Object.keys(moderation)[0];
            expect(build([item('set_moderation_settings', { moderation })]).problems.join(' ')).toContain(`moderation.${key}`);
            expect(build([item('apply_blueprint', { blueprint: { ...CURRENT, moderation } })]).problems.join(' ')).toContain(`moderation.${key}`);
        }
        expect(build([item('set_moderation_settings', { moderation: { join_checks: { on_hit: 'alert' } } })]).problems).toEqual([]);
    });
});
