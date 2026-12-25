/**
 * The shared blueprint toolkit (packages/shared/blueprint): the strict validator, the twelve templates, migration hooks, the JSON Schema's enums, the diff
 * engine and the plain-language summary. Lives here because desktop's vitest aliases `@cipherline/shared` to SOURCE (the API's jest resolves a built
 * `dist/` that may lag a branch), and the website and phones consume the same files.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import {
    BLUEPRINT_FEATURE_TAGS, BLUEPRINT_JSON_SCHEMA, BLUEPRINT_SCHEMA, CURRENT_BLUEPRINT_MAJOR, DEFAULT_MERGE, Permissions, RUNNER_BACKED_FEATURES, TEMPLATES, PROGRAM_EXTENSIONS, TEMPLATE_ORDER,
    diffBlueprint, mergeSafety, migrateBlueprint, normalizeDescribed, planIsEmpty, requiredFeatures, roleIsDangerousForAutomation, summarizeBlueprint,
    templateAvailability, toPortable, validateBlueprint, visibleTemplates, type BlueprintV1, type Op,
} from '@cipherline/shared';

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const gaming = (): BlueprintV1 => clone(TEMPLATES.find((t) => t.id === 'gaming')!.blueprint);
const ctx = { where: 'client' as const };
const codes = (doc: unknown, c = ctx) => validateBlueprint(doc, c).errors.map((e) => e.code);

describe('the templates', () => {
    it('ships exactly the approved templates, in gallery order (the two community templates right after Friends hangout)', () => {
        expect(TEMPLATE_ORDER).toEqual(['gaming', 'friends', 'community', 'private-community', 'study', 'creator', 'open-source', 'business', 'esports', 'book-club', 'support', 'family']);
        expect(TEMPLATES).toHaveLength(12);
    });

    it.each(TEMPLATE_ORDER.map((id) => [id]))('%s validates with no errors and no warnings, on the client and the server', (id) => {
        const bp = TEMPLATES.find((t) => t.id === id)!.blueprint;
        for (const where of ['client', 'server'] as const) {
            const v = validateBlueprint(bp, { where });
            expect(v.errors).toEqual([]);
            expect(v.warnings).toEqual([]);
        }
    });

    // Owner 2026-11-28: "the moderator role doesn't have any call permissions". Every role a template makes that can moderate text
    // (kick / ban / time out / delete messages) must also be able to moderate calls, and be able to be in one.
    it.each(TEMPLATE_ORDER.map((id) => [id]))('%s: every moderator role can moderate calls', (id) => {
        const s = TEMPLATES.find((t) => t.id === id)!.blueprint.structure!;
        const everyone = new Set<string>(s.everyone_permissions ?? []);
        for (const r of s.roles ?? []) {
            const p = new Set<string>(r.permissions);
            if (!['KICK_MEMBERS', 'BAN_MEMBERS', 'MUTE_MEMBERS', 'MANAGE_MESSAGES'].some((x) => p.has(x))) continue;
            expect([r.name, p.has('MODERATE_CALL_MEDIA'), p.has('MANAGE_CALL_MEMBERS')]).toEqual([r.name, true, true]);
            expect([r.name, p.has('CONNECT') || everyone.has('CONNECT'), p.has('SPEAK') || everyone.has('SPEAK')]).toEqual([r.name, true, true]);
        }
    });

    it('the generated data.ts agrees with the JSON files (edit the JSON, then run templates/build-data.cjs)', () => {
        const dir = join(__dirname, '../../../../../packages/shared/blueprint/templates');
        const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
        expect(files.map((f) => f.slice(0, -5)).sort()).toEqual([...TEMPLATE_ORDER].sort());
        for (const f of files) expect(TEMPLATES.find((t) => `${t.id}.json` === f)!.blueprint).toEqual(JSON.parse(readFileSync(join(dir, f), 'utf8'),
            // The one value not written in the files: the list of program files (templates.ts fills it).
            (_key, v) => (v?.id === 'preset.risky_files' ? { ...v, params: { ...v.params, deny_ext: [...PROGRAM_EXTENSIONS] } } : v)));
    });

    it.each(TEMPLATE_ORDER.map((id) => [id]))('%s: no role, menu, automation, welcome or onboarding step can ever hand out a dangerous role (decision 19)', (id) => {
        const bp = TEMPLATES.find((t) => t.id === id)!.blueprint;
        const danger = new Set(bp.structure!.roles.filter((r) => roleIsDangerousForAutomation(BigInt(r.permissions.reduce((a, p) => a | Permissions[p], 0n)))).map((r) => r.ref));
        const granted: string[] = [];
        for (const m of bp.role_menus ?? []) for (const o of (m.menu as { options: Array<{ role_id: string }> }).options) granted.push(o.role_id);
        for (const a of bp.automations ?? []) for (const act of (a.doc as { actions: Array<{ type: string; role_id?: string }> }).actions) if (act.type === 'add_role' && act.role_id) granted.push(act.role_id);
        for (const r of bp.welcome?.starting_roles ?? []) granted.push(r);
        for (const q of (bp.welcome?.onboarding as { questions?: Array<{ options: Array<{ role_ids: string[] }> }> } | undefined)?.questions ?? []) for (const o of q.options) granted.push(...o.role_ids);
        expect(granted.filter((r) => danger.has(r))).toEqual([]);
    });

    it.each(TEMPLATE_ORDER.map((id) => [id]))('%s: @everyone never has ADMINISTRATOR, no role carries it, and no rule carries a server action', (id) => {
        const bp = TEMPLATES.find((t) => t.id === id)!.blueprint;
        expect(bp.structure!.everyone_permissions).not.toContain('ADMINISTRATOR');
        expect(bp.structure!.roles.filter((r) => r.permissions.includes('ADMINISTRATOR'))).toEqual([]);
        for (const r of (bp.rules?.rules ?? []) as Array<{ actions?: Array<{ type: string }> }>) for (const a of r.actions ?? []) expect(['block', 'hide', 'flag', 'log']).toContain(a.type);
    });

    it('no template carries list entries or a custom word as plaintext; the crisis list is a placeholder the app seeds', () => {
        for (const t of TEMPLATES) for (const l of (t.blueprint.rules?.lists ?? []) as Array<Record<string, unknown>>) {
            expect(l.entries).toBeUndefined();
            expect(['preset', 'client_part']).toContain(l.source);
        }
        const support = TEMPLATES.find((t) => t.id === 'support')!.blueprint;
        const crisis = (support.rules!.lists as Array<{ id: string; starter?: string; source: string }>).find((l) => l.id === 'custom.words')!;
        expect(crisis).toMatchObject({ source: 'client_part', starter: 'crisis-words' });
        const rule = (support.rules!.rules as Array<{ id: string; actions: Array<{ type: string }> }>).find((r) => r.id === 'preset.custom_words')!;
        expect(rule.actions).toEqual([{ type: 'flag' }]); // alert only: a person in crisis is never blocked
    });

    it('the per-template table of the plan holds', () => {
        const by = Object.fromEntries(TEMPLATES.map((t) => [t.id, t.blueprint]));
        expect(by.gaming.safety!.level).toBe('balanced');
        expect(by.friends.safety!.level).toBe('relaxed');
        expect(by.friends.automations).toBeUndefined();
        expect(by.study.safety!.overrides).toMatchObject({ join: { approval: 'always' }, dm: { friend_request_min_days: 3 } });
        for (const id of ['business', 'esports', 'support']) expect(by[id].safety!.level).toBe('strict');
        expect(by.support.safety!.rules_gate).toBe(true);
        expect(by.family.safety!.overrides).toMatchObject({ join: { approval: 'always' }, invites: 'mods_only' });
        expect(by['book-club'].role_menus![0].menu).toMatchObject({ mode: 'add_only' });
        const ch = (id: string) => by[id].structure!.channels.map((c) => c.name);
        expect(ch('gaming')).toEqual(expect.arrayContaining(['rules', 'announcements', 'welcome', 'pick-your-roles', 'looking-for-group', 'mod-log']));
        expect(ch('study')).toEqual(expect.arrayContaining(['homework-help', 'Office hours']));
        expect(ch('creator')).toEqual(expect.arrayContaining(['self-promo', 'Watch party', 'supporters-chat']));
        expect(ch('support')).toEqual(expect.arrayContaining(['resources', 'vent', 'Quiet room']));
        const hasChat = (id: string) => by[id].structure!.channels.some((c) => c.kind === 'huddle');
        for (const id of TEMPLATE_ORDER) expect(hasChat(id)).toBe(true);
    });

    it('Large public community: rules gate, bot screening, raid protection, no slow mode by default, mod roles, mod log, role pickers, and the spam / slur / invite filters', () => {
        const bp = TEMPLATES.find((t) => t.id === 'community')!.blueprint;
        expect(bp.safety).toMatchObject({ level: 'balanced', server_kind: 'public', rules_gate: true, overrides: { join: { pow_difficulty: 10 } } });
        expect(bp.safety!.rules!.length).toBeGreaterThanOrEqual(5);
        const mod = bp.moderation as Record<string, any>;
        expect(mod.ladder.enabled).toBe(true);
        expect(mod.protected_roles.all).toEqual(['r:admin', 'r:mods', 'r:helpers']);
        expect(mod.join_checks).toMatchObject({ generated_name: { enabled: true }, on_hit: 'queue' }); // queue, not refuse: a false positive waits for a person
        expect(mod.spam.flood).toMatchObject({ enabled: true, test_only: true }); // enabling never times anyone out until the owner says so
        expect(mod.mod_settings).toMatchObject({ require_reason: true, appeals: true });
        expect(bp.logs!.mod_log_channel).toBe('c:mod-log');
        const ids = (bp.rules!.rules as Array<{ id: string }>).map((r) => r.id);
        expect(ids).toEqual(expect.arrayContaining(['preset.invite_links', 'preset.scam_links', 'preset.slurs', 'preset.mention_spam', 'preset.repeat_spam', 'rule.links_new_members']));
        expect((bp.rules!.rules as Array<{ mode?: string }>).every((r) => r.mode !== 'test')).toBe(true);
        expect((bp.role_menus ?? []).map((m) => (m.menu as { name: string }).name)).toEqual(['Notifications', 'Region']);
        const ch = Object.fromEntries(bp.structure!.channels.map((c) => [c.name, c]));
        // Owner 2026-12-02: no template turns slow mode on; a channel's own setting stays available.
        for (const c of bp.structure!.channels) expect(c.slowmode_seconds ?? 0).toBe(0);
        for (const ro of ['welcome', 'rules', 'announcements', 'pick-your-roles']) expect(ch[ro].overrides.find((o) => o.subject === 'r:everyone')!.deny).toContain('SEND_MESSAGES');
        const staff = bp.structure!.categories.find((c) => c.ref === 'k:staff')!;
        expect(staff.overrides.find((o) => o.subject === 'r:everyone')!.deny).toContain('VIEW_CHANNEL');
        expect(bp.structure!.channels.filter((c) => c.category === 'k:staff').map((c) => c.name)).toEqual(['mod-chat', 'mod-log']);
    });

    it('no template makes its general chat approved-links-only (owner 2026-12-02: "turn off Only approved links in #general")', () => {
        for (const t of TEMPLATES) {
            const general = (t.blueprint.structure?.channels ?? []).find((c) => c.name === 'general');
            if (!general) continue;
            for (const r of (t.blueprint.rules?.rules ?? []) as Array<{ id: string; kind: string; params?: { mode?: string }; scope?: { channels: string; channel_ids?: string[] } }>) {
                if (r.kind !== 'links' || r.params?.mode !== 'allow') continue;
                const s = r.scope;
                const covers = !s || s.channels === 'all' || (s.channels === 'include' && (s.channel_ids ?? []).includes(general.ref))
                    || (s.channels === 'exclude' && !(s.channel_ids ?? []).includes(general.ref));
                expect(covers, `${t.id}: ${r.id} must not apply in #general`).toBe(false);
            }
        }
    });

    it('Private community: invite-only, every join approved, strict safety, newcomers held back, appeals to the mod inbox', () => {
        const bp = TEMPLATES.find((t) => t.id === 'private-community')!.blueprint;
        expect(bp.safety).toMatchObject({ level: 'strict', rules_gate: true, overrides: { join: { approval: 'always' }, dm: { friend_request_min_days: 7 } } });
        // invite-only: @everyone cannot make invites at all; the Strict level already keeps invites with moderators, and Mods can make them
        expect(bp.structure!.everyone_permissions).not.toContain('CREATE_INVITE');
        expect(bp.structure!.roles.find((r) => r.ref === 'r:mods')!.permissions).toEqual(expect.arrayContaining(['CREATE_INVITE', 'KICK_MEMBERS', 'BAN_MEMBERS']));
        const mod = bp.moderation as Record<string, any>;
        expect(mod.mod_settings.appeals).toBe(true); // appeals arrive end-to-end encrypted in the hidden mod inbox
        expect(mod.ladder.steps[0]).toMatchObject({ count: 2, action: 'timeout' }); // stricter than the public ladder
        const rules = bp.rules!.rules as Array<{ id: string; exempt_roles?: string[]; conditions?: Array<{ type: string; secs: number }> }>;
        expect(rules.map((r) => r.id)).toEqual(expect.arrayContaining(['preset.slurs', 'preset.invite_links', 'preset.risky_files', 'rule.links_new_members', 'rule.files_new_members']));
        for (const id of ['rule.links_new_members', 'rule.files_new_members']) {
            const r = rules.find((x) => x.id === id)!;
            expect(r.conditions).toEqual([{ type: 'member_age', op: 'lt', secs: 3 * 86400 }]);
            expect(r.exempt_roles).toEqual(['r:trusted']);
        }
        expect(bp.logs!.categories).toMatchObject({ invites: true });
    });

    it('every staff role in the community templates can join AND moderate calls (owner: "the moderator role doesn\u2019t have any call permissions"); no verified-email knob', () => {
        const CALL = ['CONNECT', 'START_CALLS', 'SPEAK', 'VIDEO', 'SCREEN_SHARE', 'ANNOTATE', 'PRIORITY_SPEAKER', 'MUTE_MEMBERS', 'MODERATE_CALL_MEDIA', 'MANAGE_CALL_MEMBERS'];
        const staff: Record<string, string[]> = { community: ['r:admin', 'r:mods', 'r:helpers'], 'private-community': ['r:admin', 'r:mods'] };
        for (const [id, refs] of Object.entries(staff)) {
            const bp = TEMPLATES.find((t) => t.id === id)!.blueprint;
            for (const ref of refs) {
                const r = bp.structure!.roles.find((x) => x.ref === ref)!;
                expect({ id, role: r.name, missing: CALL.filter((p) => !r.permissions.includes(p as never)) }).toEqual({ id, role: r.name, missing: [] });
            }
            // every account verifies its email to use the app, so a template never sets that knob (it is being removed: claude/mod-ux-once-over)
            expect(JSON.stringify(bp.safety)).not.toContain('require_verified_email');
        }
    });

    it('the two community templates turn on "Block slurs" (decision D5: on in Balanced and Strict) with the app-shipped list, never its words', () => {
        for (const id of ['community', 'private-community']) {
            const bp = TEMPLATES.find((t) => t.id === id)!.blueprint;
            const slurs = (bp.rules!.rules as Array<{ id: string; kind: string; params: { lists: string[] }; actions: Array<{ type: string }> }>).find((r) => r.id === 'preset.slurs')!;
            expect(slurs).toMatchObject({ kind: 'keywords', params: { lists: ['preset.slurs'] }, actions: [{ type: 'block' }, { type: 'flag' }] });
            expect(bp.rules!.lists).toEqual(expect.arrayContaining([{ id: 'preset.slurs', name: 'Slurs', kind: 'keywords', source: 'preset' }]));
            expect(['balanced', 'strict']).toContain(bp.safety!.level);
        }
    });

    it('the summary of each community template says what is switched on, in plain words', () => {
        const sum = (id: string) => summarizeBlueprint(TEMPLATES.find((t) => t.id === id)!.blueprint);
        const pub = sum('community');
        expect(pub.chips).toEqual(['Balanced protection', '15 channels', 'Role picker']);
        expect(pub.protection.extras).toEqual(expect.arrayContaining([
            'Members read and accept the rules before they can see any channel.',
            'A short puzzle on joining slows down bots.',
            'Accounts with machine-made-looking names wait for a moderator before they get in.',
            'The server spots message floods and reaction spam (it counts how often, never what) and tells the moderators.',
            'Members who are banned or timed out can appeal privately to the moderators.',
        ]));
        expect(pub.filters.map((f) => f.label)).toContain('Slurs');
        const priv = sum('private-community');
        expect(priv.chips).toEqual(['Strict protection', '11 channels', '3 roles']);
        expect(priv.protection.extras).toEqual(expect.arrayContaining(['Every new member waits for a moderator to say yes.', 'Members can send each other friend requests only after 7 days.']));
        expect(priv.filters.find((f) => f.label === 'Risky files')!.sentence).toMatch(/\.exe/);
    });

    it('private channels are private to the right roles (strats, spoilers, staff)', () => {
        const strats = TEMPLATES.find((t) => t.id === 'esports')!.blueprint.structure!.channels.find((c) => c.name === 'strats')!;
        expect(strats.overrides.find((o) => o.subject === 'r:everyone')!.deny).toContain('VIEW_CHANNEL');
        expect(strats.overrides.map((o) => o.subject)).toEqual(expect.arrayContaining(['r:roster', 'r:coach']));
        const spoilers = TEMPLATES.find((t) => t.id === 'book-club')!.blueprint.structure!.channels.find((c) => c.name === 'spoilers')!;
        expect(spoilers.overrides.find((o) => o.subject === 'r:finished-it')!.allow).toContain('VIEW_CHANNEL');
    });

    it('the gallery hides a template whose features are not live, never greys it out', () => {
        const all = [...BLUEPRINT_FEATURE_TAGS];
        expect(visibleTemplates(all)).toHaveLength(12);
        const noRunner = all.filter((t) => !(RUNNER_BACKED_FEATURES as readonly string[]).includes(t));
        const shown = visibleTemplates(noRunner).map((t) => t.id);
        // every other template has a welcome or an automation: it needs the job runner, so it is not offered where that is off. The community templates
        // are built without one ON PURPOSE (no welcome role, no automation) so a server without the runner still gets them.
        expect(shown).toEqual(['friends', 'community', 'private-community']);
        const noInfo = all.filter((t) => t !== 'info_cards@1');
        const hidden = TEMPLATES.filter((t) => !templateAvailability(t, noInfo).available).map((t) => t.id);
        expect(hidden).toEqual(expect.arrayContaining(['gaming', 'support']));
        expect(templateAvailability(TEMPLATES[0], noInfo).missing).toEqual(['info_cards@1']);
    });
});

describe('validateBlueprint: strict, with every problem and its path', () => {
    it('collects EVERY problem at once with a JSON path', () => {
        const bp = gaming();
        bp.structure!.roles[0].name = '';
        bp.structure!.channels[0].category = 'k:nope';
        (bp.structure!.channels[1] as unknown as Record<string, unknown>).surprise = 1;
        const v = validateBlueprint(bp, ctx);
        expect(v.ok).toBe(false);
        expect(v.errors.map((e) => e.path)).toEqual(expect.arrayContaining(['structure.roles[0].name', 'structure.channels[0].category', 'structure.channels[1].surprise']));
    });

    it('rejects unknown keys and unknown feature tags (fail closed), ignores x- keys', () => {
        const bp = gaming();
        (bp as unknown as Record<string, unknown>).wat = 1;
        expect(codes(bp)).toContain('UNKNOWN_FIELD');
        const ok = gaming();
        (ok as unknown as Record<string, unknown>)['x-note'] = 'hi';
        expect(codes(ok)).toEqual([]);
        const tag = gaming();
        tag.meta.features.push('hologram@1');
        expect(codes(tag)).toContain('UNKNOWN_FEATURE');
    });

    it('refuses a newer major and anything that is not a blueprint', () => {
        expect(codes({ schema: 'cipherline.blueprint/v2', meta: {} })).toEqual(['NEEDS_NEWER_APP']);
        expect(codes({ schema: 'something.else' })).toEqual(['INVALID_SCHEMA']);
        expect(codes('nope')).toEqual(['INVALID']);
    });

    it('refuses ADMINISTRATOR on @everyone and in any override; warns on a role that has it', () => {
        const a = gaming(); a.structure!.everyone_permissions!.push('ADMINISTRATOR');
        expect(codes(a)).toContain('EVERYONE_ADMIN');
        const b = gaming(); b.structure!.channels[0].overrides.push({ subject: 'r:member', allow: ['ADMINISTRATOR'], deny: [] });
        expect(codes(b)).toContain('OVERRIDE_ADMIN');
        const c = gaming(); c.structure!.roles[0].permissions.push('ADMINISTRATOR');
        const v = validateBlueprint(c, ctx);
        expect(v.ok).toBe(true);
        expect(v.warnings.map((w) => w.code)).toContain('ROLE_HAS_ADMINISTRATOR');
    });

    it('enforces the role safety rule on menus, automations, starting roles and onboarding', () => {
        const menu = gaming();
        (menu.role_menus![0].menu as { options: Array<{ role_id: string }> }).options[0].role_id = 'r:admin';
        expect(codes(menu)).toContain('ROLE_DANGEROUS');
        const auto = gaming();
        (auto.automations![0].doc as { actions: Array<{ role_id: string }> }).actions[0].role_id = 'r:mods';
        expect(codes(auto)).toContain('ROLE_DANGEROUS');
        const start = gaming(); start.welcome!.starting_roles = ['r:admin'];
        expect(codes(start)).toContain('ROLE_DANGEROUS');
        const everyone = gaming(); everyone.welcome!.starting_roles = ['r:everyone'];
        expect(codes(everyone)).toContain('ROLE_IS_EVERYONE');
        const onboard = clone(TEMPLATES.find((t) => t.id === 'study')!.blueprint);
        (onboard.welcome!.onboarding as { questions: Array<{ options: Array<{ role_ids: string[] }> }> }).questions[0].options[0].role_ids = ['r:teacher'];
        expect(codes(onboard)).toContain('ROLE_DANGEROUS');
    });

    it('catches automations that hand each other roles in a loop', () => {
        const bp = gaming();
        const mk = (name: string, from: string, to: string) => ({ ref: `a:${name}`, doc: { schema: 'cipherline.automation/v1', name, category: 'roles', enabled: true, mode: 'on', trigger: { kind: 'role_added', role_id: from }, conditions: [], actions: [{ type: 'add_role', role_id: to }] } });
        bp.automations = [mk('one', 'r:lfg', 'r:regular'), mk('two', 'r:regular', 'r:lfg')];
        expect(codes(bp)).toContain('AUTOMATION_CYCLE');
    });

    it('checks refs resolve and have the right kind', () => {
        const a = gaming(); a.welcome!.channel = 'r:member';
        expect(codes(a)).toContain('UNRESOLVED_REF');
        const b = gaming(); b.logs!.mod_log_channel = 'c:missing';
        expect(codes(b)).toContain('UNRESOLVED_REF');
        const c = gaming(); c.structure!.channels[0].overrides.push({ subject: 'r:ghost', allow: [], deny: ['SEND_MESSAGES'] });
        expect(codes(c)).toContain('UNRESOLVED_REF');
        const d = gaming(); d.structure!.channels[1].ref = d.structure!.channels[0].ref;
        expect(codes(d)).toContain('DUPLICATE_REF');
        const e = gaming(); e.moderation = { protected_roles: { all: ['r:nobody'] } };
        expect(codes(e)).toContain('UNRESOLVED_REF');
    });

    it('a call may sit in a text category and a text channel in a calls one, like in the channel list', () => {
        const bp = gaming();
        const voice = bp.structure!.channels.find((c) => c.kind === 'huddle')!; const callsCat = voice.category; voice.category = 'k:community';
        bp.structure!.channels.find((c) => c.kind === 'text')!.category = callsCat;
        expect(codes(bp)).toEqual([]);
        voice.category = 'k:nowhere';
        expect(codes(bp)).toContain('UNRESOLVED_REF');
    });

    it('a described server with placed calls is valid, and its file keeps the order the list draws', () => {
        // Text and calls categories count in different ranges on a server (channel-layout.ts TOP_BAND_BASE); a file has one plain order.
        const BASE = 1_000_000_000;
        const bp = gaming(); const cats = bp.structure!.categories; const drawn = [...cats].sort((a, b) => a.position - b.position).map((c) => c.ref);
        const server = clone(bp); for (const c of server.structure!.categories) if (c.kind === 'huddle') c.position += BASE;
        expect(validateBlueprint(server, { ...ctx, described: true }).errors).toEqual([]);
        expect(codes(server)).toContain('POSITION');
        const out = toPortable(server).doc;
        expect(codes(out)).toEqual([]);
        expect([...out.structure!.categories].sort((a, b) => a.position - b.position).map((c) => c.ref)).toEqual(drawn);
        // A server nobody has rearranged: its calls are drawn after its text categories, and that is what the file says too.
        const old = clone(bp); let t = 0, h = 0; for (const c of old.structure!.categories) c.position = c.kind === 'huddle' ? (h += 1000) : (t += 1000);
        const kinds = [...toPortable(old).doc.structure!.categories].sort((a, b) => a.position - b.position).map((c) => c.kind);
        expect(kinds.indexOf('huddle')).toBe(kinds.lastIndexOf('text') + 1);
    });

    it('word lists are never inline in a shared setup (only an explicit personal export may carry them)', () => {
        const bp = gaming();
        (bp.rules!.lists[0] as unknown as Record<string, unknown>).entries = ['secret'];
        expect(codes(bp)).toContain('LIST_ENTRIES_NOT_ALLOWED');
        expect(codes(bp, { where: 'client', allowListEntries: true } as never)).toEqual([]);
        const inline = gaming();
        (inline.rules!.lists[0] as unknown as Record<string, unknown>).source = 'inline';
        expect(codes(inline)).toContain('SOURCE');
    });

    it('a shared setup can never carry a server action in a rule', () => {
        const bp = gaming();
        (bp.rules!.rules[0] as { actions: unknown[] }).actions = [{ type: 'ban' }];
        expect(codes(bp)).toContain('ACTION_NOT_ALLOWED');
    });

    it('names, caps, slowmode and positions', () => {
        const a = gaming(); a.structure!.roles[1].position = a.structure!.roles[0].position;
        expect(codes(a)).toContain('DUPLICATE_POSITION');
        const b = gaming(); b.structure!.channels[0].slowmode_seconds = 7;
        expect(codes(b)).toContain('SLOWMODE');
        const c = gaming(); c.structure!.channels = Array.from({ length: 501 }, (_, i) => ({ ref: `c:x${i}`, name: `x${i}`, kind: 'text', category: null, position: i, overrides: [] }));
        expect(codes(c)).toContain('CAP');
        const d = gaming(); d.structure!.channels[0].overrides.push({ subject: 'r:member', allow: ['SEND_MESSAGES'], deny: ['SEND_MESSAGES'] });
        expect(codes(d)).toContain('ALLOW_AND_DENY');
    });

    it('feature liveness: a document needing a tag that is not live is refused with FEATURE_NOT_LIVE', () => {
        const live = BLUEPRINT_FEATURE_TAGS.filter((t) => t !== 'automations@1');
        expect(codes(gaming(), { where: 'server', liveFeatures: live } as never)).toContain('FEATURE_NOT_LIVE');
        expect(codes(gaming(), { where: 'server', liveFeatures: BLUEPRINT_FEATURE_TAGS } as never)).toEqual([]);
    });

    it('portable form carries no ids; the described form may', () => {
        const bp = gaming();
        (bp.structure!.roles[0] as { id?: string }).id = '11111111-1111-4111-8111-111111111111';
        expect(codes(bp)).toContain('ID_NOT_PORTABLE');
        expect(codes(bp, { where: 'server', described: true } as never)).toEqual([]);
    });
});

describe('versioning and migration hooks', () => {
    it('a current document passes through unchanged; a newer major fails closed; chained migrations run in order', () => {
        const doc = gaming() as unknown as Record<string, unknown>;
        const same = migrateBlueprint(doc);
        expect(same).toMatchObject({ ok: true, from: CURRENT_BLUEPRINT_MAJOR, steps: 0 });
        expect(migrateBlueprint({ schema: 'cipherline.blueprint/v9' })).toMatchObject({ ok: false, code: 'NEEDS_NEWER_APP' });
        expect(migrateBlueprint({ schema: 'nope' })).toMatchObject({ ok: false, code: 'INVALID_SCHEMA' });
        const chain = migrateBlueprint({ schema: 'cipherline.blueprint/v1', n: 0 }, { 1: (d) => ({ ...d, schema: 'cipherline.blueprint/v2', n: 1 }), 2: (d) => ({ ...d, schema: 'cipherline.blueprint/v3', n: 2 }) }, 3);
        expect(chain).toMatchObject({ ok: true, from: 1, steps: 2, doc: { schema: 'cipherline.blueprint/v3', n: 2 } });
        expect(migrateBlueprint({ schema: 'cipherline.blueprint/v1' }, {}, 2)).toMatchObject({ ok: false, code: 'MISSING_MIGRATION' });
    });
});

describe('the JSON Schema stays in step with the code', () => {
    it('lists the same feature tags, permission names and top-level sections', () => {
        const s = BLUEPRINT_JSON_SCHEMA as unknown as { properties: Record<string, { properties?: Record<string, { items?: { enum?: string[] } }> }> };
        expect(s.properties.meta.properties!.features.items!.enum).toEqual([...BLUEPRINT_FEATURE_TAGS]);
        expect(Object.keys(s.properties).sort()).toEqual(['activity', 'automations', 'info_cards', 'logs', 'meta', 'moderation', 'role_menus', 'rules', 'safety', 'schema', 'server', 'sticky_roles', 'structure', 'welcome'].sort());
        expect((s as unknown as { properties: { schema: { const: string } } }).properties.schema.const).toBe(BLUEPRINT_SCHEMA);
    });
});

describe('schema.json', () => {
    it('is the generated form of schema.ts (run packages/shared/blueprint/gen-schema.cjs after editing the schema)', () => {
        const file = JSON.parse(readFileSync(join(__dirname, '../../../../../packages/shared/blueprint/schema.json'), 'utf8'));
        expect(file).toEqual(JSON.parse(JSON.stringify(BLUEPRINT_JSON_SCHEMA)));
    });
});

describe('diffBlueprint: pure, never deletes, ordered', () => {
    const asDescribed = (bp: BlueprintV1): BlueprintV1 => {
        // a described server: ids on every object plus @everyone, as the API export emits
        const d = clone(bp);
        let n = 0;
        const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
        d.structure!.roles = [{ ref: 'r:everyone', id: id(), name: '@everyone', color: null, hoisted: false, mentionable: false, permissions: d.structure!.everyone_permissions!, position: 0 }, ...d.structure!.roles.map((r) => ({ ...r, id: id() }))];
        d.structure!.categories = d.structure!.categories.map((c) => ({ ...c, id: id() }));
        d.structure!.channels = d.structure!.channels.map((c) => ({ ...c, id: id() }));
        return d;
    };
    const resolve = (level: string, ov: unknown) => {
        const base: Record<string, Record<string, unknown>> = {
            relaxed: { join: { min_account_age_hours: 0, require_verified_email: false, pow_difficulty: 0, approval: 'off' }, raid: { mode: 'alert', joins_per_minute: 25, lockdown_minutes: 30 }, antinuke: { mode: 'alert', budgets: { channel_delete: 3, kick: 10 } }, invites: 'as_set' as never, dm: { friend_request_min_days: 0, pause_in_lockdown: true } },
            strict: { join: { min_account_age_hours: 168, require_verified_email: true, pow_difficulty: 14, approval: 'failing_gate' }, raid: { mode: 'lockdown', joins_per_minute: 8, lockdown_minutes: 60 }, antinuke: { mode: 'strip', budgets: { channel_delete: 2, kick: 6 } }, invites: 'mods_only' as never, dm: { friend_request_min_days: 3, pause_in_lockdown: true } },
        };
        const pick = clone(base[level === 'strict' ? 'strict' : 'relaxed']);
        for (const [k, v] of Object.entries((ov ?? {}) as Record<string, unknown>)) pick[k] = typeof v === 'object' && v ? { ...(pick[k] as object), ...(v as object) } : (v as never);
        return pick;
    };

    it('an export that carries the build 3A `moderation.spam` section validates (it is a portable setting, `ai_changes` is not)', () => {
        const bp = gaming() as unknown as { moderation: Record<string, unknown> };
        bp.moderation = { ...(bp.moderation ?? {}), spam: { flood: { enabled: true, messages: 5, window_s: 10, action: 'alert', timeout_s: 60, test_only: true } } };
        expect(codes(bp)).not.toContain('UNKNOWN_FIELD');
        bp.moderation = { ...bp.moderation, ai_changes: 'blocked' };
        expect(codes(bp)).toContain('UNKNOWN_FIELD');
    });

    it('a server whose log categories carry a key the template never named (build 3A `settings`) still re-plans as no change', () => {
        const t = TEMPLATES.find((x) => x.id === 'gaming')!.blueprint;
        const cur = asDescribed(t);
        cur.logs = { ...cur.logs, categories: { ...(cur.logs?.categories ?? {}), settings: false } };
        const plan = diffBlueprint(cur, t, { resolveSafety: resolve });
        expect(plan.ops.filter((o) => o.op === 'set_logs')).toEqual([]);
        // ...but a category the template DOES name and the server has differently is still a change.
        const flipped = clone(t); flipped.logs = { ...flipped.logs, categories: { ...(flipped.logs?.categories ?? {}), invites: !(cur.logs?.categories?.invites) } };
        expect(diffBlueprint(cur, flipped, { resolveSafety: resolve }).ops.some((o) => o.op === 'set_logs')).toBe(true);
    });

    it('diff(x, x) is empty (idempotent)', () => {
        for (const t of TEMPLATES) {
            const plan = diffBlueprint(asDescribed(t.blueprint), t.blueprint, { resolveSafety: resolve });
            expect(plan.ops.filter((o) => o.op !== 'publish_rules' && o.op !== 'post_info_card')).toEqual([]);
            expect(plan.counts.new_channels).toBe(0);
        }
    });

    it('against nothing, everything is created, in an order where a ref exists before it is used', () => {
        const plan = diffBlueprint(null, gaming());
        const kinds = plan.ops.map((o) => o.op);
        const first = (k: string) => kinds.indexOf(k as Op['op']);
        expect(first('create_role')).toBeLessThan(first('create_category'));
        expect(first('create_category')).toBeLessThan(first('create_channel'));
        expect(first('create_channel')).toBeLessThan(first('set_safety'));
        expect(first('set_safety')).toBeLessThan(first('create_automation'));
        expect(kinds.lastIndexOf('create_role_menu')).toBeLessThan(first('set_welcome'));
        expect(kinds.indexOf('post_info_card')).toBeGreaterThan(first('set_welcome'));
        expect(plan.counts.new_roles).toBe(10);
        expect(plan.counts.new_channels).toBe(gaming().structure!.channels.length);
    });

    it('never emits a delete; what the server has and the template lacks is reported as left alone', () => {
        const cur = asDescribed(gaming());
        cur.structure!.channels.push({ ref: 'c:my-own', id: 'cccccccc-0000-4000-8000-000000000001', name: 'my-own', kind: 'text', category: null, position: 9, overrides: [] });
        const plan = diffBlueprint(cur, gaming());
        expect(plan.ops.some((o) => /delete|remove/.test(o.op))).toBe(false);
        expect(plan.left_alone).toContainEqual(expect.objectContaining({ kind: 'channel', name: 'my-own' }));
    });

    it('matches an existing role by name and offers keep-yours / use-the-template’s, never overwriting silently', () => {
        const cur = asDescribed(gaming());
        const mods = cur.structure!.roles.find((r) => r.name === 'Mods')!; mods.permissions = ['KICK_MEMBERS'];
        const keep = diffBlueprint(cur, gaming());
        expect(keep.ops.find((o) => o.op === 'conflict' && o.kind === 'role')).toMatchObject({ name: 'Mods', resolution: 'keep_mine' });
        expect(keep.ops.some((o) => o.op === 'update_role')).toBe(false);
        const use = diffBlueprint(cur, gaming(), { choices: { 'r:mods': 'use_template' } });
        expect(use.ops.find((o) => o.op === 'update_role')).toMatchObject({ name: 'Mods', id: mods.id });
        expect(use.matched.roles['r:mods']).toBe(mods.id);
    });

    it('a moderation section that differs is a decision: "Use the template’s" replaces it, but only when chosen for THAT section', () => {
        const cur = asDescribed(gaming());
        const want = gaming();
        want.moderation = { ...(want.moderation ?? {}), mod_settings: { require_reason: true, appeals: true } };
        cur.moderation = { ...(cur.moderation ?? {}), mod_settings: { require_reason: false, appeals: false } };
        const keep = diffBlueprint(cur, want, { parts: ['moderation'] });
        const c = keep.ops.find((o) => o.op === 'conflict' && o.kind === 'moderation');
        expect(c).toMatchObject({ ref: 'moderation.mod_settings', resolution: 'keep_mine' });
        // the copy bug: "Your mod settings settings are already set up differently."
        expect((c as { message: string }).message).toBe('Your moderator settings are already set up differently.');
        // `merge.objects` alone (an assistant's batch) never overwrites it
        expect(diffBlueprint(cur, want, { parts: ['moderation'], merge: { objects: 'use_template' } }).ops.some((o) => o.op === 'conflict' && o.kind === 'moderation')).toBe(true);
        const use = diffBlueprint(cur, want, { parts: ['moderation'], choices: { 'moderation.mod_settings': 'use_template' } });
        expect(use.ops.some((o) => o.op === 'conflict' && o.kind === 'moderation')).toBe(false);
        expect(use.ops.find((o) => o.op === 'set_moderation')).toMatchObject({ sections: expect.arrayContaining(['mod_settings']) });
    });

    it('an existing welcome is kept unless "Use the template’s" is chosen for it', () => {
        const cur = asDescribed(gaming());
        cur.welcome = { ...(cur.welcome ?? {}), channel: undefined, starting_roles: [], after: 'join', notice: false };
        const keep = diffBlueprint(cur, gaming(), { parts: ['welcome'] });
        expect(keep.ops.find((o) => o.op === 'conflict' && o.kind === 'welcome')).toMatchObject({ ref: 'welcome', resolution: 'keep_mine' });
        const use = diffBlueprint(cur, gaming(), { parts: ['welcome'], choices: { welcome: 'use_template' } });
        expect(use.ops.some((o) => o.op === 'conflict')).toBe(false);
        expect(use.ops.some((o) => o.op === 'set_welcome')).toBe(true);
    });

    it('two objects with the same name are an ambiguity to resolve, never a guess', () => {
        const cur = asDescribed(gaming());
        const dup = clone(cur.structure!.channels.find((c) => c.name === 'general')!); dup.ref = 'c:general-2'; dup.id = 'dddddddd-0000-4000-8000-000000000001';
        cur.structure!.channels.push(dup);
        const plan = diffBlueprint(cur, gaming());
        expect(plan.ops.find((o) => o.op === 'conflict' && o.kind === 'ambiguous')).toMatchObject({ name: 'general' });
    });

    it('parts: choosing only Protection touches nothing else', () => {
        const plan = diffBlueprint(null, gaming(), { parts: ['safety'], resolveSafety: resolve });
        expect(plan.ops.map((o) => o.op)).toEqual(['set_safety']);
    });

    it('protection merges KEEP STRONGER by default: applying a template never weakens a server', () => {
        const strict = asDescribed(TEMPLATES.find((t) => t.id === 'support')!.blueprint);
        const plan = diffBlueprint(strict, TEMPLATES.find((t) => t.id === 'friends')!.blueprint, { resolveSafety: resolve });
        const op = plan.ops.find((o) => o.op === 'set_safety');
        expect(op === undefined || (op.op === 'set_safety' && op.level.applied === 'strict')).toBe(true);
        if (op && op.op === 'set_safety') expect(op.changes.every((c) => !c.applied || c.kind === 'stronger')).toBe(true);
        const use = diffBlueprint(strict, TEMPLATES.find((t) => t.id === 'friends')!.blueprint, { resolveSafety: resolve, merge: { safety: 'use_template' } });
        const u = use.ops.find((o) => o.op === 'set_safety');
        expect(u && u.op === 'set_safety' && u.level.applied).toBe('relaxed');
        expect(u && u.op === 'set_safety' && u.changes.some((c) => c.kind === 'weaker' && c.applied)).toBe(true);
    });

    it('mergeSafety: per knob, the stricter wins; a weaker template value is flagged and not applied', () => {
        const { merged, changes } = mergeSafety({ join: { min_account_age_hours: 168, approval: 'always' }, raid: { joins_per_minute: 8 } }, { join: { min_account_age_hours: 24, approval: 'failing_gate' }, raid: { joins_per_minute: 25 } }, DEFAULT_MERGE.safety);
        expect(merged).toMatchObject({ 'join.min_account_age_hours': 168, 'join.approval': 'always', 'raid.joins_per_minute': 8 });
        expect(changes.every((c) => c.kind === 'weaker' && !c.applied)).toBe(true);
    });

    it('a no-op plan is recognised', () => {
        const d = asDescribed(gaming());
        const plan = diffBlueprint(d, gaming(), { parts: ['structure'] });
        expect(planIsEmpty(plan)).toBe(true);
    });
});

describe('portable form and summary', () => {
    it('toPortable strips every id, drops @everyone from the role list and rewrites ids inside documents as refs', () => {
        const d = gaming();
        const rid = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
        d.structure!.roles = [{ ref: 'r:everyone', id: rid(0), name: '@everyone', color: null, hoisted: false, mentionable: false, permissions: [], position: 0 }, ...d.structure!.roles.map((r, i) => ({ ...r, id: rid(i + 1) }))];
        const idOf = (ref: string) => d.structure!.roles.find((r) => r.ref === ref)!.id!;
        (d.automations![0].doc as { actions: Array<{ role_id: string }> }).actions[0].role_id = idOf('r:regular');
        const { doc } = toPortable(d);
        expect(JSON.stringify(doc)).not.toMatch(/aaaaaaaa-0000/);
        expect(doc.structure!.roles.some((r) => r.ref === 'r:everyone')).toBe(false);
        expect((doc.automations![0].doc as { actions: Array<{ role_id: string }> }).actions[0].role_id).toBe('r:regular');
    });

    it('an item pointing at something that no longer exists is left out with a warning, never exported half-broken', () => {
        const d = gaming();
        (d.automations![0].doc as { actions: Array<{ role_id: string }> }).actions[0].role_id = 'ffffffff-0000-4000-8000-000000000009';
        const { doc, warnings } = normalizeDescribed(d);
        expect(doc.automations!.map((a) => a.ref)).not.toContain(d.automations![0].ref);
        expect(warnings[0]).toMatch(/no longer exists/);
    });

    it('summarises in plain language: protection, channels, roles, filters, and what runs where', () => {
        const s = summarizeBlueprint(TEMPLATES.find((t) => t.id === 'support')!.blueprint);
        expect(s.protection.label).toBe('Strict protection');
        expect(s.protection.extras.join(' ')).toMatch(/waits for a moderator/);
        expect(s.groups.find((g) => g.name === 'STAFF')!.private).toBe(true);
        expect(s.filters.find((f) => f.label === 'Crisis words (alert only)')!.alertOnly).toBe(true);
        expect(s.steps.some((x) => x.runsOn === 'devices')).toBe(true);
        expect(s.notes.join(' ')).toMatch(/Icons and emojis aren’t included/);
        const g = summarizeBlueprint(gaming());
        expect(g.chips).toEqual(['Balanced protection', `${gaming().structure!.channels.length} channels`, 'Role picker']);
        // Gaming switches all its filters on (owner 2026-12-19); open-source still ships two in Test only.
        expect(g.filters.some((f) => f.testOnly)).toBe(false);
        const os = summarizeBlueprint(clone(TEMPLATES.find((t) => t.id === 'open-source')!.blueprint));
        expect(os.filters.some((f) => f.testOnly)).toBe(true);
    });

    it('requiredFeatures covers the sections used', () => {
        expect(requiredFeatures(gaming() as never).sort()).toEqual(['automations@1', 'info_cards@1', 'logs@1', 'mod@1', 'role_menus@1', 'rules@1', 'safety@1', 'structure@1', 'welcome@1'].sort());
    });
});

describe('template defaults the owner set (2026-12-02)', () => {
    it.each(TEMPLATE_ORDER.map((id) => [id]))('%s turns slow mode on for no channel and uses no pronoun example', (id) => {
        const bp = TEMPLATES.find((t) => t.id === id)!.blueprint;
        for (const c of bp.structure!.channels) expect(c.slowmode_seconds ?? 0).toBe(0);
        expect(JSON.stringify(bp).toLowerCase()).not.toContain('pronoun');
    });
});
