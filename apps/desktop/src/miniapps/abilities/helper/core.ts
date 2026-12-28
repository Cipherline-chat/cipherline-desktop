/**
 * §37.1 the member side of helpers, for one open frame. What the app asks is checked here, sealed in the main process
 * (no key is ever in this code except the one made for a single file), sent to the API, and the answer opened again.
 */
import { Miniapps } from '@cipherline/shared';
import { t } from '../../../i18n';
import type { Handler } from '../../bridge/router';
import { MiniappError, type HostEventName, type MiniappErrorCode } from '../../contract';
import type { AbilityDeps, AbilityPush } from '../types';
import type { HelperEnv, HelperRest } from './env';
import { PIECE, fileRefText, openPiece, parseFileRef, pieces, sealPiece, type FileKey } from './pieces';

/** Calls the helper itself answers: they need no declaration and are not listed. An app never gets them through a picked file. */
const CORE = new Set(['helper.info', 'helper.log', 'helper.jobs', 'helper.file']);
const EVENT_MAX_AGE_MS = 5 * 60_000;

interface Sealed { epoch: number; nonce: string; ct: string; sig: string }
export interface ApiHelper {
    id: string; name: string; online: boolean; last_seen_ms: number | null;
    record: Sealed; author_user_id: string; author_device_id: string; plugins: string[];
}
export interface ApiList { me: string; may_manage: boolean; channel_id: string; tier: string; helpers: ApiHelper[] }
interface Decl { name: string; label: string; ask?: string; action: string; risky?: boolean }
interface Reply { ok: boolean; result?: unknown; error?: { code?: string; message?: string }; changed?: boolean }

const declared = (deps: AbilityDeps): Map<string, Decl> =>
    new Map(((deps.manifest as { helper?: { calls?: Decl[] } }).helper?.calls ?? []).map((c) => [c.name, c]));

/** The API's words for why a call never reached the helper. */
export function helperError(e: unknown): never {
    const code = (e as { code?: string }).code;
    const messages: Record<string, string> = {
        MINIAPP_HELPER_NONE: 'No helper is connected to this app.',
        MINIAPP_HELPER_OFFLINE: Miniapps.ServerWords.helperOffline,
        MINIAPP_HELPER_TIMEOUT: 'The helper did not answer in time.',
        MINIAPP_HELPER_REFUSED: 'That call is not allowed.',
    };
    if (code && messages[code]) throw new MiniappError(code as MiniappErrorCode, messages[code]!);
    if (code === 'too_large') throw new MiniappError('MINIAPP_TOO_LARGE', 'The app’s room on the server is full.');
    throw e;
}

export function createHelperClient(deps: AbilityDeps, env: HelperEnv) {
    const installId = deps.view.installId;
    const rest: HelperRest = env.rest(deps.token, installId);
    /** Helpers whose record verified on this device. Anything else does not exist for the app. */
    let known = new Map<string, ApiHelper>();
    let channelId = deps.view.channelId;
    let mayManage = false;
    let loaded = false;
    const lastN = new Map<string, number>();
    let asking: Promise<void> | null = null;
    let gone = false;

    const main = <T>(op: string, args: Record<string, unknown>): Promise<T> => {
        if (!deps.host.helper) throw new MiniappError('MINIAPP_UNSUPPORTED', 'not available on this device', 'not_here');
        return deps.host.helper<T>(op, args);
    };
    const send = async <T>(method: 'get' | 'post' | 'put' | 'delete', path: string, body?: unknown): Promise<T> => {
        try { return await rest.send<T>(method, path, body); } catch (e) { helperError(e); }
    };
    const me = () => {
        const id = env.identity();
        if (!id) throw new MiniappError('MINIAPP_OFFLINE', 'not signed in');
        return id;
    };
    const ctxOf = (helperId: string, epoch: number, author: { userId: string; deviceId: string }) =>
        ({ channel_id: channelId, install_id: installId, helper_id: helperId, epoch, user_id: author.userId, device_id: author.deviceId });

    async function refresh(): Promise<void> {
        const list = await send<ApiList>('get', 'helpers');
        channelId = list.channel_id;
        mayManage = list.may_manage;
        const next = new Map<string, ApiHelper>();
        for (const h of list.helpers) {
            try {
                const pub = await env.authorKey(deps.token, h.author_user_id, h.author_device_id);
                if (!pub) continue;
                const author = { userId: h.author_user_id, deviceId: h.author_device_id };
                await main('openRecord', { ctx: ctxOf(h.id, h.record.epoch, author), record: h.record, author_pub: pub });
                next.set(h.id, h);
            } catch { /* a record that does not check out is no helper */ }
        }
        known = next;
        loaded = true;
        if (mayManage) void rekey().catch(() => undefined);
    }

    /** After a key change a manager's device seals the record again and tells the helper the new box. */
    async function rekey(): Promise<void> {
        const epoch = await env.epoch(channelId);
        for (const h of known.values()) {
            if (h.record.epoch >= epoch) continue;
            const who = me();
            const made = await main<{ record: Sealed; rekey: unknown }>('reseal', { ctx: ctxOf(h.id, epoch, who) });
            await send('put', `helpers/${h.id}`, { device_id: who.deviceId, record: made.record, rekey: made.rekey });
            h.record = made.record;
        }
    }

    async function pick(helper: unknown): Promise<ApiHelper> {
        if (!loaded || (typeof helper === 'string' && !known.has(helper))) await refresh();
        if (typeof helper === 'string') {
            const h = known.get(helper);
            if (!h) throw new MiniappError('MINIAPP_HELPER_NONE', 'No such helper is connected to this app.');
            return h;
        }
        if (!known.size) await refresh();
        const all = [...known.values()];
        if (!all.length) throw new MiniappError('MINIAPP_HELPER_NONE', 'No helper is connected to this app.');
        if (all.length > 1) throw new MiniappError('MINIAPP_BAD_REQUEST', 'This app has several helpers: say which one.');
        return all[0]!;
    }

    /** Declared, and the member holds its action. The API and the helper both check it again. */
    function requireCall(name: string): Decl | null {
        const decl = declared(deps).get(name) ?? null;
        if (!decl) {
            if (CORE.has(name)) return null;
            throw new MiniappError('MINIAPP_HELPER_REFUSED', `"${name}" is not in this app's manifest (helper.calls).`);
        }
        if (decl.action !== 'use' && !deps.me.actions.includes(decl.action)) throw new MiniappError('MINIAPP_NOT_ALLOWED', `you need the "${decl.action}" action`, 'no_action');
        return decl;
    }

    interface CallOptions { idem?: string; rules?: unknown }
    async function relay(h: ApiHelper, name: string, args: unknown, o: CallOptions = {}): Promise<Reply> {
        const who = me();
        const idem = o.idem ?? deps.newId();
        // Everything the app asks a helper to do goes on the list, reading included. The server writes the row whatever this
        // device does; the two notes are this member's signature under it.
        const list = !CORE.has(name);
        const route = { install_id: installId, helper_id: h.id, member: deps.me.app_user_id, device_id: who.deviceId, name, idem };
        const { sealed, jti } = await main<{ sealed: unknown; jti: string }>('sealCall', { route, args: args ?? {} });
        const epoch = await env.epoch(channelId);
        const note = list ? await main<Sealed>('sealNote', { value: { helper: h.id, name, idem, at: Date.now() }, ctx: ctxOf(h.id, epoch, who) }) : undefined;
        jobNames.set(jti, { helper: h.id, name });
        if (jobNames.size > 100) jobNames.delete(jobNames.keys().next().value!);
        const answer = await send<{ reply: unknown; log_id: number | null }>('post', `helpers/${h.id}/calls`, {
            name, idem, envelope: sealed, ...(note ? { note } : {}), ...(Array.isArray(o.rules) && o.rules.length ? { rules: o.rules } : {}),
        });
        const reply = await main<Reply>('openReply', { jti, reply: answer.reply });
        if (answer.log_id !== null) {
            await main<Sealed>('sealNote', { value: { helper: h.id, name, idem, ok: reply.ok }, ctx: ctxOf(h.id, epoch, who) })
                .then((done) => send('put', `helpers-log/${answer.log_id}`, { device_id: who.deviceId, done }))
                .catch(() => undefined);
        }
        return reply;
    }
    const jobNames = new Map<string, { helper: string; name: string }>();

    const outcome = (r: Reply) => (r.ok
        ? { ok: true, result: r.result ?? null }
        : { ok: false, error: String(r.error?.message ?? 'The helper could not do that.').slice(0, 200), code: String(r.error?.code ?? 'failed') });

    /** Risky calls are asked about, and accepting a game character always is, whatever the app declares. */
    async function allowed(name: string, decl: Decl | null, helperName: string, args: unknown): Promise<boolean> {
        const accepts = name.endsWith('.link.confirm');
        if (!accepts && !decl?.risky) return true;
        return env.confirm({
            appName: deps.manifest.name, helperName, label: decl?.ask ?? decl?.label ?? name, args: args ?? {},
            ...(name === 'minecraft.link.confirm' ? { note: t('That player will be told your Cipherline name. Continue only if that character is yours.') } : {}),
        });
    }

    async function call(p: Record<string, unknown>) {
        const name = p.name as string;
        const decl = requireCall(name);
        const h = await pick(p.helper);
        if (!(await allowed(name, decl, h.name, p.args))) {
            throw new MiniappError('MINIAPP_CANCELLED', 'You said no.');
        }
        if (gone) throw new MiniappError('MINIAPP_CANCELLED', 'The app was closed.');
        return outcome(await relay(h, name, p.args, { idem: p.idem as string | undefined, rules: p.rules }));
    }

    async function openState(row: { helper: string; name: string; epoch: number; post: unknown; at_ms: number }) {
        const route = { install_id: installId, helper_id: row.helper, channel_id: channelId, epoch: row.epoch, kind: 'state', name: row.name };
        const out = await main<{ value: unknown; n: number }>('openPost', { route, post: row.post });
        const key = `${row.helper}\n${row.name}`;
        lastN.set(key, Math.max(lastN.get(key) ?? 0, out.n));
        return { helper: row.helper, name: row.name, value: out.value, at_ms: row.at_ms };
    }

    async function states(p: Record<string, unknown>) {
        await refresh();
        const got = await send<{ states: Array<{ helper: string; name: string; epoch: number; post: unknown; at_ms: number }> }>('get', `helpers-states${p.helper ? `?helper=${encodeURIComponent(String(p.helper))}` : ''}`);
        const out: Array<{ helper: string; name: string; value: unknown; at_ms: number }> = [];
        // A value sealed under a key this member does not have is left out, not an error.
        for (const row of got.states) if (known.has(row.helper)) await openState(row).then((s) => out.push(s), () => undefined);
        return { states: out };
    }

    async function log(p: Record<string, unknown>) {
        await refresh();
        type Note = Sealed & { device_id: string };
        const before = Number(p.before);
        const page = await send<{ entries: Array<{ id: number; at_ms: number; user_id: string | null; helper: string; name: string; note: Note | null; done: Note | null }>; next: number | null }>(
            'get', `helpers-log${Number.isSafeInteger(before) && before > 0 ? `?before=${before}` : ''}`);
        const users = await env.appUserIds(deps.token, installId, page.entries.map((e) => e.user_id).filter((x): x is string => !!x));
        const labels = declared(deps);
        const entries = [];
        for (const e of page.entries) {
            const line = (ok: boolean) => ({ id: String(e.id).padStart(8, '0'), at_ms: e.at_ms, by: (e.user_id && users.get(e.user_id)) || null, helper: e.helper, name: e.name, label: (labels.get(e.name)?.label ?? e.name).slice(0, 48), ok });
            // Nobody signed it (their device sent no note, or their account is gone): the server's word, marked as that.
            if (!e.user_id || !e.note) { entries.push({ ...line(false), unsigned: true }); continue; }
            const read = async (note: Note) => {
                const pub = await env.authorKey(deps.token, e.user_id!, note.device_id);
                if (!pub) throw new Error('no key');
                return main<{ helper?: string; name?: string; ok?: boolean }>('openNote', { note, ctx: ctxOf(e.helper, note.epoch, { userId: e.user_id!, deviceId: note.device_id }), author_pub: pub });
            };
            // A note that does not open, or says something else than the row, is no signature: the row stays, as unsigned.
            const note = await read(e.note).catch(() => null);
            if (!note || note.name !== e.name || note.helper !== e.helper) { entries.push({ ...line(false), unsigned: true }); continue; }
            const done = e.done ? await read(e.done).catch(() => null) : null;
            entries.push(line(done?.ok === true && done.name === e.name));
        }
        return { entries, next: page.next === null ? null : String(page.next) };
    }

    // ── files ──

    async function sendFile(p: Record<string, unknown>) {
        const name = p.name as string;
        // The helper's own calls take no file, and are not the app's to make this way.
        if (CORE.has(name)) throw new MiniappError('MINIAPP_HELPER_REFUSED', 'That call takes no file.');
        const decl = requireCall(name);
        if (!env.picked) throw new MiniappError('MINIAPP_UNSUPPORTED', 'sending files is not available on this device yet', 'not_here');
        const file = await env.picked(deps.owner, p.h as string);
        if (!file) throw new MiniappError('MINIAPP_NOT_FOUND', 'that file is no longer picked');
        const h = await pick(p.helper);
        if (!(await allowed(name, decl, h.name, p.args))) {
            throw new MiniappError('MINIAPP_CANCELLED', 'You said no.');
        }
        let started: { file_id: string; urls: string[] };
        try {
            started = await send('post', `helpers/${h.id}/files`, { name, size: file.size });
        } catch (e) {
            if ((e as { status?: number }).status === 413) throw new MiniappError('MINIAPP_TOO_LARGE', 'Too large, needs the direct way.');
            throw e;
        }
        const key: FileKey = { file_id: started.file_id, key: crypto.getRandomValues(new Uint8Array(32)), size: file.size };
        // A transfer that did not get to the helper gives its place back at once.
        const giveUp = () => send('delete', `helper-files/${started.file_id}`).catch(() => undefined);
        let out: ReturnType<typeof outcome>;
        try {
            for (let i = 0; i < pieces(file.size); i++) {
                if (gone) throw new MiniappError('MINIAPP_CANCELLED', 'The app was closed.');
                const plain = await file.read(i * PIECE, Math.min(PIECE, file.size - i * PIECE));
                await env.put(started.urls[i]!, await sealPiece(key, i, plain));
            }
            const args = { ...((p.args as object | undefined) ?? {}), file: fileRefText(key) };
            out = outcome(await relay(h, name, args, {}));
        } catch (e) {
            // No answer in time does not mean the helper is not still reading it.
            if ((e as { code?: string }).code !== 'MINIAPP_HELPER_TIMEOUT') await giveUp();
            throw e;
        }
        if (!out.ok && out.code !== 'timeout') await giveUp();
        const job = out.ok ? jobOf(out.result) : undefined;
        return { ...out, transfer: key.file_id, ...(job ? { job } : {}) };
    }
    const jobOf = (result: unknown): string | undefined => {
        const job = (result as { job?: unknown } | null)?.job;
        return typeof job === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(job) ? job : undefined;
    };

    /** The key comes back inside the sealed reply, to the member the file was made for and nobody else. */
    async function offered(p: Record<string, unknown>, max: number) {
        const h = await pick(p.helper);
        const r = await relay(h, 'helper.file', { file: p.file_id }, {});
        if (!r.ok && r.error?.code === 'forbidden') throw new MiniappError('MINIAPP_NOT_ALLOWED', 'You do not have the permission for that file.', 'no_action');
        const meta = r.ok ? (r.result as { ref?: unknown; name?: unknown; mime?: unknown } | null) : null;
        const ref = meta ? parseFileRef(meta.ref) : null;
        if (!ref || ref.file_id !== p.file_id) throw new MiniappError('MINIAPP_NOT_FOUND', 'That file is gone. Ask the helper for it again.');
        if (ref.size > max) throw new MiniappError('MINIAPP_TOO_LARGE', 'Too large to show here. It can still be saved.');
        const got = await send<{ size: number; urls: string[] }>('get', `helper-files/${ref.file_id}`).catch((e) => {
            if ((e as { status?: number }).status === 404) throw new MiniappError('MINIAPP_NOT_FOUND', 'That file is gone. Ask the helper for it again.');
            throw e;
        });
        const bytes = new Uint8Array(ref.size);
        for (let i = 0; i < pieces(ref.size); i++) bytes.set(await openPiece(ref, i, await env.get(got.urls[i]!)), i * PIECE);
        const drop = () => send('delete', `helper-files/${ref.file_id}`).catch(() => undefined);
        return { bytes, name: String(meta!.name ?? 'file').slice(0, 255), mime: String(meta!.mime ?? 'application/octet-stream').slice(0, 127), drop };
    }

    async function saveFile(p: Record<string, unknown>) {
        if (!env.save) throw new MiniappError('MINIAPP_UNSUPPORTED', 'saving files is not possible here', 'not_here');
        const f = await offered(p, Number.MAX_SAFE_INTEGER);
        const saved = await env.save({ releaseId: deps.view.releaseId, installId, appName: deps.manifest.name }, p.name as string, f.bytes);
        if (saved) await f.drop();
        return { saved };
    }

    async function readFile(p: Record<string, unknown>) {
        const f = await offered(p, Miniapps.HelperLimits.HELPER_READ_BYTES);
        await f.drop();
        return { name: f.name, mime: f.mime, bytes: f.bytes.buffer };
    }

    // ── pushes ──

    async function onPush(push: AbilityPush): Promise<Array<[HostEventName, unknown]>> {
        const d = push.data as { helper?: string; name?: string; epoch?: number; post?: unknown; jti?: string; sealed?: unknown };
        if (push.what === 'changed') {
            loaded = false;
            known = new Map();
            return [['helper.changed', {}]];
        }
        if (!loaded || (d.helper && !known.has(d.helper))) {
            // One read for all that arrive together: a helper that just came online says all its states at once.
            asking ??= refresh().catch(() => undefined).finally(() => { asking = null; });
            await asking;
        }
        if (!d.helper || !known.has(d.helper)) return [];
        // What does not check out (edited, moved, or not ours to read) is as if it was never sent.
        if (push.what === 'job') {
            type Job = { job: string; call: string; done: boolean; ok?: boolean; result?: unknown; error?: { code: string; message: string } };
            const job = await main<Job>('openReply', { jti: d.jti!, reply: d.sealed, use: 'job' }).catch(() => null);
            if (!job) return [];
            return [['helper.job', {
                helper: d.helper, job: job.job, name: job.call, done: job.done, ...(job.ok === undefined ? {} : { ok: job.ok }),
                ...(job.result === undefined || job.result === null ? {} : { result: job.result }),
                ...(job.error ? { error: job.error.message.slice(0, 200), code: job.error.code } : {}),
            }]];
        }
        if (push.what !== 'event' && push.what !== 'state' && push.what !== 'notice') return [];
        const key = `${d.helper}\n${push.what === 'state' ? d.name : push.what}`;
        if (push.what === 'state' && d.post === null) {
            return [['helper.state', { helper: d.helper, name: d.name, value: null, at_ms: Date.now() }]];
        }
        const route = { install_id: installId, helper_id: d.helper, channel_id: channelId, epoch: d.epoch, kind: push.what, name: d.name };
        const out = await main<{ value: unknown; n: number; at: number }>('openPost', { route, post: d.post }).catch(() => null);
        if (!out) return [];
        // Only newer: a server that sends one again, or an old value, is not heard.
        if (out.n <= (lastN.get(key) ?? 0)) return [];
        lastN.set(key, out.n);
        if (push.what === 'state') return [['helper.state', { helper: d.helper, name: d.name, value: out.value, at_ms: out.at }]];
        if (Math.abs(Date.now() - out.at) > EVENT_MAX_AGE_MS) return [];
        return [['helper.event', { helper: d.helper, name: d.name, data: out.value }]];
    }

    const handlers: Record<string, Handler> = {
        'helper.list': async () => {
            await refresh();
            return { helpers: [...known.values()].map((h) => ({ id: h.id, name: h.name, online: h.online, last_seen_ms: h.last_seen_ms })), may_manage: mayManage };
        },
        'helper.manage': async () => {
            if (!deps.me.can_manage) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'only people who manage apps can do that', 'no_action');
            const out = await env.manage(installId, deps.view.serverId);
            if (out.changed) { loaded = false; known = new Map(); }
            return out;
        },
        'helper.call': async (p) => call(p as Record<string, unknown>),
        'helper.states': async (p) => states(p as Record<string, unknown>),
        'helper.log': async (p) => log(p as Record<string, unknown>),
        'helper.sendFile': async (p) => sendFile(p as Record<string, unknown>),
        'helper.saveFile': async (p) => saveFile(p as Record<string, unknown>),
        'helper.readFile': async (p) => readFile(p as Record<string, unknown>),
    };
    return { handlers, onPush, dispose: () => { gone = true; known = new Map(); lastN.clear(); } };
}
