/**
 * §37.1 what somebody who manages an app does with its helpers, without any drawing: pair, check, confirm, rename,
 * disconnect, and read the list of what was done. Cipherline's own windows use it; nothing here is reachable by an app.
 */
import { helperError, type ApiHelper, type ApiList } from './core';
import type { HelperEnv } from './env';

export interface HelperRowView { id: string; name: string; online: boolean; lastSeenMs: number | null; verified: boolean; plugins: string[] }
export interface PairStart { pairing: string; code: string; expiresAtMs: number }
export type PairState =
    | { state: 'waiting' | 'expired' | 'locked' | 'wrong_keys' }
    | { state: 'claimed'; words: string[]; claim: Claim };
export interface Claim { helper_id: string; sign_pub: string; box_pub: string; plugins: string[]; mac: string }
export interface LogView { id: number; atMs: number; userId: string | null; helper: string; name: string; outcome: 'done' | 'failed' | 'unknown' | 'unsigned' }
interface Sealed { epoch: number; nonce: string; ct: string; sig: string }

export interface ManageDeps {
    installId: string;
    token: string;
    env: HelperEnv;
    main: <T>(op: string, args: Record<string, unknown>) => Promise<T>;
}

export function createHelperManager(d: ManageDeps) {
    const rest = d.env.rest(d.token, d.installId);
    const send = async <T>(method: 'get' | 'post' | 'put' | 'delete', path: string, body?: unknown): Promise<T> => {
        try { return await rest.send<T>(method, path, body); } catch (e) { helperError(e); }
    };
    let channelId = '';
    let tier = 'unreviewed';
    const rows = new Map<string, ApiHelper>();
    const me = () => {
        const id = d.env.identity();
        if (!id) throw new Error('not signed in');
        return id;
    };
    const ctxOf = (helperId: string, epoch: number, author = me()) =>
        ({ channel_id: channelId, install_id: d.installId, helper_id: helperId, epoch, user_id: author.userId, device_id: author.deviceId });

    async function open(h: ApiHelper): Promise<boolean> {
        try {
            const pub = await d.env.authorKey(d.token, h.author_user_id, h.author_device_id);
            if (!pub) return false;
            await d.main('openRecord', { ctx: ctxOf(h.id, h.record.epoch, { userId: h.author_user_id, deviceId: h.author_device_id }), record: h.record, author_pub: pub });
            return true;
        } catch { return false; }
    }

    async function list(): Promise<{ helpers: HelperRowView[]; mayManage: boolean; tier: string }> {
        const got = await send<ApiList>('get', 'helpers');
        channelId = got.channel_id;
        tier = got.tier;
        rows.clear();
        const helpers: HelperRowView[] = [];
        for (const h of got.helpers) {
            rows.set(h.id, h);
            helpers.push({ id: h.id, name: h.name, online: h.online, lastSeenMs: h.last_seen_ms, verified: await open(h), plugins: h.plugins });
        }
        return { helpers, mayManage: got.may_manage, tier };
    }

    /** A new one-time code. The secret half of it never leaves this device and the helper. */
    async function start(): Promise<PairStart> {
        if (!channelId) await list();
        const c = await d.main<{ code: string; pairing: string; pass_hash: string }>('newCode', {});
        const made = await send<{ expires_at_ms: number }>('post', 'helpers-pairings', { pairing: c.pairing, pass_hash: c.pass_hash });
        return { pairing: c.pairing, code: c.code, expiresAtMs: made.expires_at_ms };
    }

    async function poll(p: PairStart): Promise<PairState> {
        const s = await send<{ state: 'waiting' | 'expired' | 'locked' | 'claimed' } & Partial<Claim>>('get', `helpers-pairings/${p.pairing}`);
        if (s.state !== 'claimed') return { state: s.state };
        const claim: Claim = { helper_id: s.helper_id!, sign_pub: s.sign_pub!, box_pub: s.box_pub!, plugins: s.plugins ?? [], mac: s.mac! };
        const checked = await d.main<{ ok: boolean; words: string[] }>('checkPairing', { code: p.code, ...claim });
        // Keys the code's secret does not vouch for came from somewhere else.
        return checked.ok ? { state: 'claimed', words: checked.words, claim } : { state: 'wrong_keys' };
    }

    async function confirm(p: PairStart, claim: Claim, name: string): Promise<void> {
        const epoch = await d.env.epoch(channelId);
        const made = await d.main<{ record: Sealed; welcome: unknown }>('confirm', {
            code: p.code, sign_pub: claim.sign_pub, box_pub: claim.box_pub, plugins: claim.plugins, mac: claim.mac, ctx: ctxOf(claim.helper_id, epoch), name, tier,
        });
        await send('post', `helpers-pairings/${p.pairing}/confirm`, { statement: true, name, device_id: me().deviceId, record: made.record, welcome: made.welcome });
    }

    const cancel = async (p: PairStart) => { await send('delete', `helpers-pairings/${p.pairing}`); };
    const disconnect = async (id: string) => { await send('delete', `helpers/${id}`); };

    async function rename(id: string, name: string): Promise<void> {
        if (!rows.has(id)) await list();
        const h = rows.get(id);
        if (!h || !(await open(h))) throw new Error('that helper does not check out on this device');
        const epoch = await d.env.epoch(channelId);
        const made = await d.main<{ record: Sealed; rekey: unknown }>('reseal', { ctx: ctxOf(id, epoch), name });
        await send('put', `helpers/${id}`, { name, device_id: me().deviceId, record: made.record, rekey: made.rekey });
    }

    async function log(before?: number): Promise<{ entries: LogView[]; next: number | null }> {
        if (!channelId) await list();
        type Note = Sealed & { device_id: string };
        const page = await send<{ entries: Array<{ id: number; at_ms: number; user_id: string | null; helper: string; name: string; note: Note | null; done: Note | null }>; next: number | null }>(
            'get', `helpers-log${before ? `?before=${before}` : ''}`);
        const entries: LogView[] = [];
        for (const e of page.entries) {
            // Nobody signed it: the server's word alone.
            if (!e.user_id || !e.note) { entries.push({ id: e.id, atMs: e.at_ms, userId: e.user_id, helper: e.helper, name: e.name, outcome: 'unsigned' }); continue; }
            const read = async (note: Note) => {
                const pub = await d.env.authorKey(d.token, e.user_id!, note.device_id);
                if (!pub) throw new Error('no key');
                return d.main<{ helper?: string; name?: string; ok?: boolean }>('openNote', { note, ctx: ctxOf(e.helper, note.epoch, { userId: e.user_id!, deviceId: note.device_id }), author_pub: pub });
            };
            const note = await read(e.note).catch(() => null);
            if (!note || note.name !== e.name || note.helper !== e.helper) { entries.push({ id: e.id, atMs: e.at_ms, userId: e.user_id, helper: e.helper, name: e.name, outcome: 'unsigned' }); continue; }
            const done = e.done ? await read(e.done).catch(() => null) : null;
            entries.push({ id: e.id, atMs: e.at_ms, userId: e.user_id, helper: e.helper, name: e.name, outcome: done?.name === e.name ? (done.ok ? 'done' : 'failed') : 'unknown' });
        }
        return { entries, next: page.next };
    }

    return { list, start, poll, confirm, cancel, disconnect, rename, log };
}
export type HelperManager = ReturnType<typeof createHelperManager>;
