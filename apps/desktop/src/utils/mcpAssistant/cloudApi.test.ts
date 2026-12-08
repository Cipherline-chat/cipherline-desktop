/** The cloud connector routes (docs/plans/cloud-mcp.md 3.7 and 5): exact paths, the session header, defensive parsing, errors as { status, code }. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const ax = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('axios', () => ({ default: ax }));

const { realCloudApi, parseChangeSet, parseConnection, mcpConnectorUrl, CLOUD_TOOLS } = await import('./cloudApi');
const { parseAiChangeSetEvent } = await import('./cloudEvents');
const { API_BASE } = await import('../../constants');

const ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const SID = '11111111-1111-4111-8111-111111111111';
const raw = (over: Record<string, unknown> = {}) => ({
    id: ID, connection_id: 'c1', client_name: 'ChatGPT', server_id: SID, new_server: false, note: 'n',
    items: [{ key: 'k', tool: 'upsert_channel', args: { server_id: SID, name: 'x' } }], requested_at: '2026-12-07T10:00:00.000Z', expires_at: '2026-12-08T10:00:00.000Z', ...over,
});

beforeEach(() => { for (const f of Object.values(ax)) f.mockReset(); });

describe('realCloudApi', () => {
    it('calls the section 5 and 3.7 routes with the session (token read per call)', async () => {
        let token = 't1';
        const api = realCloudApi(() => token);
        ax.get.mockResolvedValueOnce({ data: [raw(), { id: 'bad' }] });
        const list = await api.listAwaiting();
        expect(ax.get).toHaveBeenCalledWith(`${API_BASE}/ai/change-sets`, expect.objectContaining({ params: { status: 'awaiting_approval' }, headers: { Authorization: 'Bearer t1' } }));
        expect(list.map((c) => c.id)).toEqual([ID]);
        token = 't2';
        ax.post.mockResolvedValue({ data: raw() });
        await api.claim(ID);
        expect(ax.post).toHaveBeenLastCalledWith(`${API_BASE}/ai/change-sets/${ID}/claim`, undefined, expect.objectContaining({ headers: { Authorization: 'Bearer t2' } }));
        await api.reject(ID, 'r'.repeat(400));
        expect(ax.post).toHaveBeenLastCalledWith(`${API_BASE}/ai/change-sets/${ID}/reject`, { reason: 'r'.repeat(300) }, expect.anything());
        await api.reject(ID);
        expect(ax.post).toHaveBeenLastCalledWith(`${API_BASE}/ai/change-sets/${ID}/reject`, {}, expect.anything());
        await api.result(ID, { status: 'failed', error: { code: 'X', message: 'm' } });
        expect(ax.post).toHaveBeenLastCalledWith(`${API_BASE}/ai/change-sets/${ID}/result`, { status: 'failed', error: { code: 'X', message: 'm' } }, expect.anything());
        await api.release(ID);
        expect(ax.post).toHaveBeenLastCalledWith(`${API_BASE}/ai/change-sets/${ID}/release`, undefined, expect.anything());
        ax.get.mockResolvedValueOnce({ data: [{ id: 'conn1', client_name: 'Claude', server_scope: 'all', server_ids: [], servers: [], created_at: '2026-12-01T00:00:00Z', last_used_at: null }] });
        expect((await api.connections())[0]).toMatchObject({ id: 'conn1', client_name: 'Claude', server_scope: 'all', last_used_at: null });
        expect(ax.get).toHaveBeenLastCalledWith(`${API_BASE}/ai/connections`, expect.anything());
        ax.patch.mockResolvedValueOnce({ data: {} });
        await api.updateConnection('conn1', { server_scope: 'selected', server_ids: [SID] });
        expect(ax.patch).toHaveBeenCalledWith(`${API_BASE}/ai/connections/conn1`, { server_scope: 'selected', server_ids: [SID] }, expect.anything());
        ax.delete.mockResolvedValueOnce({ data: {} });
        await api.disconnect('conn1');
        expect(ax.delete).toHaveBeenCalledWith(`${API_BASE}/ai/connections/conn1`, expect.anything());
    });

    it('claim, release and result carry X-Device-Id (no body on claim / release); reject and the reads do not', async () => {
        let dev: string | null = 'dev-1';
        const api = realCloudApi(() => 't', () => dev);
        ax.post.mockResolvedValue({ data: {} });
        ax.get.mockResolvedValue({ data: [] });
        const withDev = { headers: { Authorization: 'Bearer t', 'X-Device-Id': 'dev-1' }, timeout: 15_000 };
        await api.claim(ID);
        expect(ax.post).toHaveBeenLastCalledWith(`${API_BASE}/ai/change-sets/${ID}/claim`, undefined, withDev);
        await api.release(ID);
        expect(ax.post).toHaveBeenLastCalledWith(`${API_BASE}/ai/change-sets/${ID}/release`, undefined, withDev);
        await api.result(ID, { status: 'applied', outcome: { counts: {}, ref_map: {}, warnings: [], steps: {}, done: [], failed: [] } });
        expect(ax.post).toHaveBeenLastCalledWith(`${API_BASE}/ai/change-sets/${ID}/result`, expect.anything(), withDev);
        await api.reject(ID, 'no');
        expect(ax.post).toHaveBeenLastCalledWith(`${API_BASE}/ai/change-sets/${ID}/reject`, { reason: 'no' }, { headers: { Authorization: 'Bearer t' }, timeout: 15_000 });
        await api.listAwaiting();
        expect(ax.get.mock.calls.at(-1)![1].headers).toEqual({ Authorization: 'Bearer t' });
        dev = null; // no device id yet: the header is left off, never sent empty
        await api.claim(ID);
        expect(ax.post).toHaveBeenLastCalledWith(`${API_BASE}/ai/change-sets/${ID}/claim`, undefined, { headers: { Authorization: 'Bearer t' }, timeout: 15_000 });
    });

    it('an id can never leave its path segment', async () => {
        ax.post.mockResolvedValueOnce({ data: {} });
        await realCloudApi(() => 't').release('../../auth/me?x=1');
        expect(ax.post.mock.calls[0][0]).toBe(`${API_BASE}/ai/change-sets/..%2F..%2Fauth%2Fme%3Fx%3D1/release`);
    });

    it('errors become { status, code }', async () => {
        ax.post.mockRejectedValueOnce({ response: { status: 409, data: { code: 'NOT_AWAITING' } } });
        await expect(realCloudApi(() => 't').claim(ID)).rejects.toEqual({ status: 409, code: 'NOT_AWAITING' });
        ax.get.mockRejectedValueOnce(new Error('network'));
        await expect(realCloudApi(() => 't').listAwaiting()).rejects.toEqual({ status: 0 });
    });
});

describe('parsing', () => {
    it('a change set is read defensively', () => {
        const c = parseChangeSet(raw({ id: ID.toUpperCase(), client_name: `Chat${String.fromCharCode(0x202e)}GPT${String.fromCharCode(0)} ` }))!;
        expect(c).toMatchObject({ id: ID, client_name: 'ChatGPT', server_id: SID, requested_at: Date.parse('2026-12-07T10:00:00.000Z') });
        expect(parseChangeSet(raw({ server_id: null }))).toBeNull(); // an existing-server set needs a server
        expect(parseChangeSet(raw({ server_id: null, new_server: true }))).toMatchObject({ new_server: true, server_id: null });
        expect(parseChangeSet(raw({ server_id: 'x' }))).toBeNull();
        expect(parseChangeSet(raw({ expires_at: 'never' }))).toBeNull();
        // unreadable items keep the set (so it can be rejected) with NO items: never a partial list
        expect(parseChangeSet(raw({ items: [{ key: 'k', tool: 'upsert_channel', args: {} }, { key: 'k2', tool: 'Bad Tool', args: {} }] }))!.items).toEqual([]);
        expect(parseChangeSet(raw({ items: 'x' }))!.items).toEqual([]);
        expect(parseChangeSet(raw({ client_name: '' }))!.client_name).toBe('An AI assistant');
    });

    it('only the known write tools are readable: the 18 blueprint tools, the 14 direct ops and member_action', () => {
        // The API pins its draft list to this one (apps/api/src/ai-connector/mcp/cloud-mcp.spec.ts).
        expect(CLOUD_TOOLS.length).toBe(33);
        expect(new Set(CLOUD_TOOLS).size).toBe(33);
        // anything else (a forbidden or made-up tool) makes the WHOLE list unreadable: Reject only, never applied
        for (const tool of ['kick_member', 'delete_server', 'send_message', 'apply', 'upsert_channel ', 'UPSERT_CHANNEL']) {
            expect(parseChangeSet(raw({ items: [{ key: 'a', tool: 'upsert_channel', args: { server_id: SID } }, { key: 'b', tool, args: { server_id: SID } }] }))!.items).toEqual([]);
        }
    });

    it('item args are kept exactly as sent (member_user_id, icon_name), and every item must name the set\'s server', () => {
        const member = { key: 'member:m_1:timeout', tool: 'member_action', args: { server_id: SID, member: 'm_1', member_user_id: '22222222-2222-4222-8222-222222222222', action: 'timeout', duration_seconds: 600, reason: 'spam' } };
        const icon = { key: 'edit_channel:c1', tool: 'edit_channel', args: { server_id: SID.toUpperCase(), channel: 'c_1', icon_name: null } };
        expect(parseChangeSet(raw({ items: [member, icon] }))!.items).toEqual([member, icon]);
        // an item for ANOTHER server, with no server, or creating a server, inside an existing-server set: unreadable
        expect(parseChangeSet(raw({ items: [member, { key: 'x', tool: 'edit_channel', args: { server_id: '33333333-3333-4333-8333-333333333333', channel: 'c_1' } }] }))!.items).toEqual([]);
        expect(parseChangeSet(raw({ items: [{ key: 'x', tool: 'edit_channel', args: { channel: 'c_1' } }] }))!.items).toEqual([]);
        expect(parseChangeSet(raw({ items: [{ key: 'x', tool: 'create_server_from_template', args: { server_id: SID, template_id: 't' } }] }))!.items).toEqual([]);
        // a new-server set: create_server_from_template carries no server id
        const create = { key: 'new', tool: 'create_server_from_template', args: { template_id: 'gaming', name: 'Raid Night' } };
        expect(parseChangeSet(raw({ server_id: null, new_server: true, items: [create] }))!.items).toEqual([create]);
    });

    it('a connection is read defensively', () => {
        expect(parseConnection({ id: 'c', server_scope: 'weird', server_ids: [SID, 'x'], servers: [{ id: SID, name: 'Raid Night' }, { id: 'x' }] })).toMatchObject({ server_scope: 'selected', server_ids: [SID], servers: [{ id: SID, name: 'Raid Night' }], client_name: 'An AI assistant' });
        expect(parseConnection({})).toBeNull();
    });

    it('the WS poke carries an id and a status only', () => {
        expect(parseAiChangeSetEvent({ id: ID.toUpperCase(), status: 'awaiting_approval' })).toEqual({ id: ID, status: 'awaiting_approval' });
        expect(parseAiChangeSetEvent({ id: 'nope' })).toBeNull();
        expect(parseAiChangeSetEvent({ id: ID, status: '<b>' })).toEqual({ id: ID, status: '' });
        expect(parseAiChangeSetEvent(null)).toBeNull();
    });

    it('the address to paste is <MCP_PUBLIC_URL>/mcp, defaulting to the production host', () => {
        expect(mcpConnectorUrl(undefined)).toBe('https://mcp.cipherline.chat/mcp');
        expect(mcpConnectorUrl('http://localhost:3005/')).toBe('http://localhost:3005/mcp');
        expect(mcpConnectorUrl('https://mcp.example.test/mcp')).toBe('https://mcp.example.test/mcp');
        expect(mcpConnectorUrl('javascript:alert(1)')).toBe('https://mcp.cipherline.chat/mcp');
    });
});
