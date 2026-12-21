import { describe, expect, it } from 'vitest';
import { manifestShape, validateManifest } from '../index';

const base = () => ({
    manifest_version: 1,
    id: 'cl.example',
    name: 'Example',
    version: '1.0.0',
    description: 'An example app',
    icon: 'icon.png',
    age_rating: '0+',
    kind: 'on_device',
    bridge: 1,
    entry: 'index.html',
    platforms: ['desktop'],
    sessions: { shared: true },
    layouts: ['center'],
    capabilities: [],
    actions: [{ id: 'things.add', label: 'Add things', default: 'everyone' }],
}) as Record<string, any>;

const withFiles = () => ({
    ...base(),
    capabilities: ['files', 'call.sound'],
    actions: [
        { id: 'sounds.add', label: 'Add', default: 'managers' },
        { id: 'sounds.remove_any', label: 'Remove', default: 'managers', risky: true },
    ],
    files: { accept: ['audio'], max_bytes: 1_000_000, max_audio_seconds: 10, upload_action: 'sounds.add', delete_any_action: 'sounds.remove_any', prefetch: 'on_call_join' },
});

describe('validateManifest: valid', () => {
    it('accepts a minimal manifest', () => expect(validateManifest(base())).toMatchObject({ ok: true }));
    it('accepts shelf, private sessions, settings', () => {
        const m: any = withFiles();
        m.sessions = { shared: false, private: { min: 2, max: 2, spectators: true } };
        m.settings = [
            { id: 'sound', label: 'Sound', type: 'switch', default: true },
            { id: 'cap', label: 'Cap', type: 'number', default: 5, min: 1, max: 10 },
            { id: 'motd', label: 'Message', type: 'text', default: 'hi', max_length: 20 },
            { id: 'theme', label: 'Theme', type: 'choice', default: 'a', choices: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
        ];
        m.layouts = ['right_panel', 'center'];
        m.platforms = ['desktop', 'phone'];
        m.min_host = '0.1.12';
        m.banner = 'banner.webp';
        expect(validateManifest(m)).toMatchObject({ ok: true });
    });
});

type Case = [string, (m: any) => void, RegExp];
const bad: Case[] = [
    ['unknown top field', (m) => { m.extra = 1; }, /unknown field "extra"/],
    ['missing id', (m) => { delete m.id; }, /missing field "id"/],
    ['missing actions', (m) => { delete m.actions; }, /missing field "actions"/],
    ['manifest_version 2', (m) => { m.manifest_version = 2; }, /manifest_version/],
    ['id uppercase', (m) => { m.id = 'CL.Example'; }, /id:/],
    ['id single segment', (m) => { m.id = 'example'; }, /id:/],
    ['name too short', (m) => { m.name = 'A'; }, /name:/],
    ['name too long', (m) => { m.name = 'x'.repeat(33); }, /name:/],
    ['name padded', (m) => { m.name = ' Example'; }, /name:/],
    ['outside app claims Cipherline', (m) => { m.id = 'acme.thing'; m.name = 'Cipherline Games'; }, /look like/],
    ['outside app look-alike', (m) => { m.id = 'acme.thing'; m.name = 'C1pherline Pro'; }, /look like|not allowed/],
    ['outside app claims staff', (m) => { m.id = 'acme.thing'; m.name = 'Official Support'; }, /look like/],
    ['profane name', (m) => { m.id = 'acme.thing'; m.name = 'Fuck Fun'; }, /not allowed/],
    ['version not semver', (m) => { m.version = '1.0'; }, /version/],
    ['version prerelease', (m) => { m.version = '1.0.0-beta'; }, /version/],
    ['description empty', (m) => { m.description = ''; }, /description/],
    ['description too long', (m) => { m.description = 'x'.repeat(201); }, /description/],
    ['icon traversal', (m) => { m.icon = '../icon.png'; }, /icon/],
    ['banner absolute', (m) => { m.banner = '/b.png'; }, /banner/],
    ['entry not html', (m) => { m.entry = 'app.js'; }, /entry/],
    ['age rating', (m) => { m.age_rating = '21+'; }, /age_rating/],
    ['unknown kind', (m) => { m.kind = 'remote'; }, /kind/],
    ['connected without domains', (m) => { m.kind = 'connected'; }, /domains: 1-8/],
    ['connected with an IP', (m) => { m.kind = 'connected'; m.domains = ['10.0.0.1']; }, /IP addresses/],
    ['connected with a bare wildcard', (m) => { m.kind = 'connected'; m.domains = ['*.com']; }, /2-10 labels/],
    ['connected pointing at us', (m) => { m.kind = 'connected'; m.domains = ['api.cipherline.chat']; }, /not allowed/],
    ['connected with a scheme', (m) => { m.kind = 'connected'; m.domains = ['https://quiz.example.org']; }, /labels/],
    ['connected with too many', (m) => { m.kind = 'connected'; m.domains = Array.from({ length: 9 }, (_, i) => `a${i}.quiz.org`); }, /1-8/],
    ['domains on device', (m) => { m.domains = ['quiz.example.org']; }, /only connected/],
    ['bot application', (m) => { m.bot_application_id = 'x'; }, /reserved/],
    ['bridge 2', (m) => { m.bridge = 2; }, /bridge/],
    ['min_host bad', (m) => { m.min_host = 'new'; }, /min_host/],
    ['platforms empty', (m) => { m.platforms = []; }, /platforms/],
    ['platforms unknown', (m) => { m.platforms = ['tv']; }, /platforms/],
    ['platforms duplicate', (m) => { m.platforms = ['desktop', 'desktop']; }, /platforms/],
    ['layouts empty', (m) => { m.layouts = []; }, /layouts/],
    ['layouts unknown', (m) => { m.layouts = ['popout']; }, /layouts/],
    ['shape unknown', (m) => { m.shape = 'window'; }, /shape/],
    ['shape not a string', (m) => { m.shape = 1; }, /shape/],
    ['no session kind', (m) => { m.sessions = { shared: false }; }, /shared or a private/],
    ['sessions extra field', (m) => { m.sessions = { shared: true, bogus: 1 }; }, /unknown field/],
    ['private min 0', (m) => { m.sessions = { shared: false, private: { min: 0, max: 2, spectators: false } }; }, /min <= max/],
    ['private max < min', (m) => { m.sessions = { shared: false, private: { min: 3, max: 2, spectators: false } }; }, /min <= max/],
    ['private max 9', (m) => { m.sessions = { shared: false, private: { min: 2, max: 9, spectators: false } }; }, /min <= max/],
    ['private no spectators flag', (m) => { m.sessions = { shared: false, private: { min: 2, max: 2 } }; }, /spectators/],
    ['unknown capability', (m) => { m.capabilities = ['camera']; }, /capabilities/],
    ['duplicate capability', (m) => { m.capabilities = ['members.names', 'members.names']; }, /capabilities/],
    ['files capability without decl', (m) => { m.capabilities = ['files']; }, /requires a files declaration/],
    ['call.sound without files', (m) => { m.capabilities = ['call.sound']; }, /requires "files"/],
    ['duplicate action', (m) => { m.actions.push({ ...m.actions[0] }); }, /duplicate/],
    ['bad action id', (m) => { m.actions[0].id = 'Bad Id'; }, /action id/],
    ['bad action default', (m) => { m.actions[0].default = 'admins'; }, /default/],
    ['action extra field', (m) => { m.actions[0].secret = 1; }, /unknown field/],
    ['action risky non-bool', (m) => { m.actions[0].risky = 'yes'; }, /risky/],
    ['action label empty', (m) => { m.actions[0].label = ''; }, /label/],
    ['too many actions', (m) => { m.actions = Array.from({ length: 33 }, (_, i) => ({ id: `act.n${i}`, label: 'x', default: 'nobody' })); }, /at most 32/],
];
describe('validateManifest: rejects (table)', () => {
    it.each(bad)('%s', (_n, mutate, re) => {
        const m = base();
        mutate(m);
        const r = validateManifest(m);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.errors.join('\n')).toMatch(re);
    });
    it.each([null, undefined, 5, 'x', [], [1]])('rejects non-object %j', (v) => expect(validateManifest(v).ok).toBe(false));
});

const badFiles: Case[] = [
    ['files without capability', (m) => { m.capabilities = ['call.sound']; }, /requires the "files" capability|requires "files"/],
    ['accept empty', (m) => { m.files.accept = []; }, /accept/],
    ['accept video', (m) => { m.files.accept = ['video']; }, /accept/],
    ['max_bytes 0', (m) => { m.files.max_bytes = 0; }, /max_bytes/],
    ['max_bytes over 100MB', (m) => { m.files.max_bytes = 100 * 1024 * 1024 + 1; }, /max_bytes/],
    ['max_bytes fractional', (m) => { m.files.max_bytes = 1.5; }, /max_bytes/],
    ['audio seconds negative', (m) => { m.files.max_audio_seconds = -1; }, /max_audio_seconds/],
    ['audio seconds with image only', (m) => { m.files.accept = ['image']; }, /only with accept audio/],
    ['upload action undeclared', (m) => { m.files.upload_action = 'nope.nope'; }, /upload_action/],
    ['delete action missing', (m) => { delete m.files.delete_any_action; }, /delete_any_action/],
    ['bad prefetch', (m) => { m.files.prefetch = 'always'; }, /prefetch/],
    ['extra files field', (m) => { m.files.exe = true; }, /unknown field/],
    ['play action undeclared', (m) => { m.files.play_action = 'sounds.nope'; }, /play_action: must name a declared action/],
    ['play action not a string', (m) => { m.files.play_action = 5; }, /play_action/],
    ['play action without call.sound', (m) => { m.capabilities = ['files']; m.files.play_action = 'sounds.add'; }, /play_action: only with the "call.sound"/],
];
describe('validateManifest: play_action', () => {
    it('accepts a declared play action on a call.sound app', () => {
        const m: any = withFiles();
        m.actions.push({ id: 'sounds.play', label: 'Play', default: 'everyone' });
        m.files.play_action = 'sounds.play';
        expect(validateManifest(m)).toMatchObject({ ok: true });
    });
    it('stays optional (older call.sound manifests still validate)', () => expect(validateManifest(withFiles())).toMatchObject({ ok: true }));
});
describe('validateManifest: file shelf', () => {
    it.each(badFiles)('%s', (_n, mutate, re) => {
        const m: any = withFiles();
        mutate(m);
        const r = validateManifest(m);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.errors.join('\n')).toMatch(re);
    });
});

const badSettings: Case[] = [
    ['duplicate id', (m) => { m.settings.push({ ...m.settings[0] }); }, /duplicate/],
    ['bad id', (m) => { m.settings[0].id = 'Bad-Id'; }, /setting id/],
    ['unknown type', (m) => { m.settings[0].type = 'colour'; }, /type/],
    ['switch default not bool', (m) => { m.settings[0].default = 'on'; }, /boolean/],
    ['switch with min', (m) => { m.settings[0].min = 1; }, /not valid for a switch/],
    ['number default below min', (m) => { m.settings[1].default = 0; }, /below min/],
    ['number default above max', (m) => { m.settings[1].default = 99; }, /above max/],
    ['number min above max', (m) => { m.settings[1].min = 20; m.settings[1].default = 20; }, /min above max|above max/],
    ['text default too long', (m) => { m.settings[2].default = 'x'.repeat(30); }, /max_length/],
    ['text max_length huge', (m) => { m.settings[2].max_length = 5000; }, /max_length/],
    ['choice one option', (m) => { m.settings[3].choices = [{ id: 'a', label: 'A' }]; }, /choices/],
    ['choice default missing', (m) => { m.settings[3].default = 'zzz'; }, /one of the choices/],
    ['choice duplicate ids', (m) => { m.settings[3].choices = [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }]; }, /choices/],
    ['too many settings', (m) => { m.settings = Array.from({ length: 17 }, (_, i) => ({ id: `s${i}`, label: 'x', type: 'switch', default: true })); }, /at most 16/],
];
describe('validateManifest: settings', () => {
    const withSettings = () => ({
        ...base(),
        settings: [
            { id: 'sound', label: 'Sound', type: 'switch', default: true },
            { id: 'cap', label: 'Cap', type: 'number', default: 5, min: 1, max: 10 },
            { id: 'motd', label: 'Message', type: 'text', default: 'hi', max_length: 20 },
            { id: 'theme', label: 'Theme', type: 'choice', default: 'a', choices: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] },
        ],
    }) as Record<string, any>;
    it('baseline is valid', () => expect(validateManifest(withSettings()).ok).toBe(true));
    it.each(badSettings)('%s', (_n, mutate, re) => {
        const m = withSettings();
        mutate(m);
        const r = validateManifest(m);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.errors.join('\n')).toMatch(re);
    });
});

describe('manifest shape (owner 2026-12-12)', () => {
    it('accepts each shape', () => {
        for (const shape of ['text', 'full', 'panel']) expect(validateManifest({ ...base(), shape })).toMatchObject({ ok: true });
    });
    it('uses the declared shape', () => {
        expect(manifestShape({ layouts: ['right_panel'], shape: 'full' })).toBe('full');
        expect(manifestShape({ layouts: ['center'], shape: 'panel' })).toBe('panel');
    });
    it('defaults from the first layout when no shape is declared', () => {
        expect(manifestShape({ layouts: ['right_panel', 'center'] })).toBe('panel');
        expect(manifestShape({ layouts: ['center', 'right_panel'] })).toBe('text');
        expect(manifestShape({ layouts: ['split'] })).toBe('text');
    });
    it('ignores an unknown shape on a manifest that skipped validation', () => {
        expect(manifestShape({ layouts: ['center'], shape: 'window' as never })).toBe('text');
    });
});
