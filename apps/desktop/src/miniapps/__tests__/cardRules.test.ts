// @vitest-environment jsdom
// An app card is judged by the server's rules exactly as the same words typed by the same person (owner 2026-12-24: "I couldn't share a form in a channel").
// Real rules engine and runtime; the roster is NOT cached when the card is sent, which is what happens for a server that was not opened yet or was pushed out.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../utils/franking', () => ({ frankForSend: async (json: string) => ({ contentJson: json }), frankingHeaders: () => ({}) }));
const get = vi.fn();
const post = vi.fn();

const { loadRulesEngine } = await import('../../utils/rules/index');
const { RulesRuntime } = await import('../../utils/rules/rulesRuntime');
const reg = await import('../../utils/rules/rulesRegistry');
const roster = await import('../../utils/serverRosterCache');
const kit = await import('../../utils/rules/rulesTestKit');
const { sendCard, sendWords, registerMiniappCardSender } = await import('../cards/sendCard');
const { inviteFailText } = await import('../cards/inviteSend');
const axios = (await import('axios')).default;

type Engine = Awaited<ReturnType<typeof loadRulesEngine>>;
let engine: Engine;
beforeAll(async () => { engine = await loadRulesEngine(); });

const SID = kit.SERVER;
const CH = '11111111-1111-4111-8111-111111111111';
const ME = 'me';
let myRoles: string[] | string = [];
const rts: InstanceType<typeof RulesRuntime>[] = [];

beforeEach(() => {
    vi.spyOn(axios, 'get').mockImplementation(get as never);
    vi.spyOn(axios, 'post').mockImplementation(post as never);
    get.mockImplementation(async (url: string) => {
        const me = { user_id: ME, username: 'Me', discriminator: 1, joined_at: '2020-01-01T00:00:00Z', role_ids: myRoles };
        if (url.includes('/members/page')) return { data: { members: [me], next_cursor: null } };
        if (url.includes('/members')) return { data: [me] };
        return { data: [] };
    });
    post.mockResolvedValue({ data: { id: 'm1' } });
    (window as unknown as { electronAPI: unknown }).electronAPI = { encryptChannelMessage: async () => ({ epoch: 1, nonce_b64: 'n', ciphertext_b64: 'c', signature_b64: 's' }) };
    registerMiniappCardSender({ token: 't', userId: ME, deviceId: 'd', onSent: () => undefined });
    myRoles = [];
});
afterEach(() => {
    while (rts.length) rts.pop()!.dispose();
    reg.resetRulesRegistryForTests(); roster.__resetRosterCache(); registerMiniappCardSender(null);
    vi.restoreAllMocks(); get.mockReset(); post.mockReset();
});

const rule = (kind: string, params: unknown) => ({ id: `r.${kind}`, name: kind, kind, params, actions: [{ type: 'block' }], explanation: 'House rule.', exempt_roles: ['role-mod'] });
async function loaded(r: unknown) {
    const mod = kit.makeDevice();
    const server = new kit.FakeServer();
    server.signers = [kit.signerOf(mod)];
    server.publish(engine, kit.signDoc(engine, kit.bodyOf(1, null, mod, [r] as never), mod));
    const rt = new RulesRuntime({ serverId: SID, engine, api: server.api, cache: new kit.MemoryCache(), now: () => 1_800_000_100 });
    rts.push(rt);
    await vi.waitFor(async () => { await rt.refresh(); expect(rt.getState().version).toBe(1); }, { timeout: 2000 });
    reg.setRuntimeForTests(SID, rt, [CH]);
    return rt;
}

const card = (title: string, body: string) => ({ type: 'app_card', app_id: 'a', install_id: 'i', title, body, button: { label: 'Fill in', payload: '{}' }, client_msg_id: 'c1' }) as never;

const CASES: [string, unknown, string, string, number?][] = [
    ['a blocked word', rule('keywords', { words: ['raid'] }), 'Raid sign up', 'Tell us when you can.'],
    ['a phrase that would span the two lines', rule('regex', { patterns: ['sign\\s+up'] }), 'Sign', 'up below'],
    ['a link', rule('links', { mode: 'deny', block_invites: true }), 'Join us', 'https://discord.gg/abcdef'],
    ['capital letters', rule('caps', {}), 'MODERATOR CHECK IN', 'ANSWER BEFORE FRIDAY PLEASE'],
    ['emoji', rule('emoji', { max: 2 }), 'Party \u{1F389}\u{1F389}', 'Come \u{1F389}'],
    ['the same words again', rule('duplicate', { count: 2 }), 'Weekly check-in', 'Fill it in here.', 3],
];

describe.each(CASES)('%s', (_name, r, title, body, sentBefore) => {
    const before = (rt: InstanceType<typeof RulesRuntime>) => { for (let i = 0; i < (sentBefore ?? 0); i++) rt.noteMessage(CH, ME, `${title}\n${body}`); };

    it('stops a member with no exempt role, names the rule, and sends nothing', async () => {
        const rt = await loaded(r); before(rt);
        const typed = rt.evaluate(CH, { text: `${title}\n${body}` }, 'pre_send', { user_id: ME, roles: [], member_joined_at: 1_577_836_800 });
        expect(typed?.outcome).toBe('block');
        const e = await sendCard(SID, CH, card(title, body)).catch((x: unknown) => x);
        expect(e).toMatchObject({ why: 'rules_blocked' });
        expect(inviteFailText(e)).toContain('House rule.');
        expect(post).not.toHaveBeenCalled();
    });

    it('lets an exempt role share it although the member list is not loaded', async () => {
        myRoles = ['role-mod'];
        const rt = await loaded(r); before(rt);
        expect(roster.peekRoster(SID)).toBeNull();
        await expect(sendCard(SID, CH, card(title, body))).resolves.toBe('m1');
        expect(post).toHaveBeenCalledTimes(1);
    });
});

it('reads roles the way the composer does when they arrive as a database array string', async () => {
    myRoles = '{role-x,role-mod}';
    await loaded(rule('keywords', { words: ['raid'] }));
    await expect(sendWords(SID, CH, 'raid tonight', 'c2')).resolves.toBe('m1');
});

it('asks for the member list only when rules are running here', async () => {
    await sendWords(SID, CH, 'hello', 'c3');
    expect(get).not.toHaveBeenCalled();
});
