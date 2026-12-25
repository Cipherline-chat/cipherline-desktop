/**
 * `net.upload` and `net.download` (contract §32): bytes go straight between the member's disk and a site the app's release
 * declares and the admin approved (§15). Nothing passes through Cipherline, no cookie and no Cipherline header is sent.
 *
 * Every hop (the first address and every redirect) must be https on the default port, on an approved host, and resolve to
 * public addresses only; the connection is pinned to the address that was checked. A download is written beside the place
 * the member chose and only takes that name when every byte is there.
 *
 * No `electron` import: `ipc.ts` wires it up, and the tests drive it against a local server.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import type http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { Readable, type Writable } from 'node:stream';
import { Miniapps } from '@cipherline/shared';
import { assertPublicHttpUrl, pinnedLookup, type ResolvedTarget } from '../../net-guard';
import { appUrlAllowed } from '../domains';
import { MiniappHostError } from '../errors';
import type { FileHandleRec } from './handles';
import type { TransferFail, TransferView } from './types';

const LIMITS = Miniapps.FilesLimits;
/** Room left on the disk after a download. */
const DISK_SPARE = 200 * 1024 * 1024;
const DISK_LOOK_EVERY = 64 * 1024 * 1024;
const FINISHED_KEPT = 30;

export interface TransferDeps {
    /** The SSRF guard: throws unless every address of the host is public; returns the one to connect to. */
    guard: (url: string) => Promise<ResolvedTarget>;
    request: (url: URL, options: https.RequestOptions) => http.ClientRequest;
    openSource: (file: string, size: number) => Readable;
    openSink: (file: string, at: number) => Writable;
    /** Bytes that are really in the part file (where a resume goes on). */
    partSize: (file: string) => Promise<number>;
    freeBytes: (dir: string) => Promise<number | null>;
    rename: (from: string, to: string) => Promise<void>;
    remove: (file: string) => Promise<void>;
    mark: (file: string) => Promise<void>;
    stallMs: number;
    replyMs: number;
    maxBytes: number;
}

export const realTransferDeps = (mark: (file: string) => Promise<void>): TransferDeps => ({
    guard: assertPublicHttpUrl,
    // With the member's proxy on, `https.globalAgent` IS the proxy (main.ts) and must be used. Without it, a connection of
    // our own: a pooled one could have been opened by a request that never passed the guard.
    request: (url, options) => https.request(url, https.globalAgent.constructor === https.Agent ? { ...options, agent: new https.Agent({ keepAlive: false }) } : options),
    openSource: (file, size) => (size === 0 ? Readable.from([]) : fs.createReadStream(file, { start: 0, end: size - 1, highWaterMark: 256 * 1024 })),
    openSink: (file, at) => fs.createWriteStream(file, at > 0 ? { flags: 'r+', start: at } : { flags: 'w' }),
    partSize: async (file) => (await fsp.stat(file).catch(() => null))?.size ?? 0,
    freeBytes: async (dir) => {
        try { const s = await fsp.statfs(dir); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
    },
    rename: (from, to) => fsp.rename(from, to),
    remove: (file) => fsp.rm(file, { force: true }),
    mark,
    stallMs: LIMITS.TRANSFER_STALL_MS,
    replyMs: LIMITS.TRANSFER_REPLY_MS,
    maxBytes: LIMITS.FILES_HANDLE_BYTES_MAX,
});

export interface TransferOwner { installId: string; appName: string; releaseId: string; owner: string; domains: readonly string[] }
export interface UploadSpec {
    file: FileHandleRec;
    url: string;
    method: 'PUT' | 'POST';
    headers?: Record<string, string>;
    form?: { file_field: string; fields?: Record<string, string> };
}
export interface DownloadSpec { url: string; headers?: Record<string, string>; dest: string }

interface Job {
    view: TransferView;
    from: TransferOwner;
    up?: UploadSpec;
    down?: DownloadSpec & { part: string; etag?: string };
    headers: Record<string, string>;
    /** Stops whatever is running for this job; set while it runs. */
    abort?: () => void;
    lastSent: number;
    timer?: NodeJS.Timeout;
}

class Failed extends Error {
    readonly why: TransferFail;
    readonly status?: number;
    readonly body?: string;
    constructor(why: TransferFail, status?: number, body?: string) { super(why); this.why = why; this.status = status; this.body = body; }
}

/** The app's headers, checked: names from the short list, values one plain line. */
export function cleanHeaders(headers: Record<string, string> | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers ?? {})) {
        if (!Miniapps.appHeaderAllowed(k) || typeof v !== 'string' || v.length > 1024 || !/^[\t\x20-\x7e\x80-\xff]*$/.test(v)) {
            throw new MiniappHostError('MINIAPP_BAD_INPUT', `the header "${k.slice(0, 40)}" is not allowed`);
        }
        out[k.toLowerCase()] = v;
    }
    return out;
}

const quoted = (s: string): string => s.replace(/[\r\n]+/g, ' ').replace(/"/g, '%22');

/** The text around the file in a `multipart/form-data` body. */
export function multipart(form: NonNullable<UploadSpec['form']>, fileName: string, mime: string, boundary: string): { head: Buffer; tail: Buffer } {
    let head = '';
    for (const [k, v] of Object.entries(form.fields ?? {})) head += `--${boundary}\r\nContent-Disposition: form-data; name="${quoted(k)}"\r\n\r\n${v}\r\n`;
    head += `--${boundary}\r\nContent-Disposition: form-data; name="${quoted(form.file_field)}"; filename="${quoted(fileName)}"\r\nContent-Type: ${mime}\r\n\r\n`;
    return { head: Buffer.from(head, 'utf8'), tail: Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8') };
}

export class Transfers {
    private readonly jobs = new Map<string, Job>();

    private readonly deps: TransferDeps;
    private readonly onChange: (v: TransferView) => void;
    constructor(deps: TransferDeps, onChange: (v: TransferView) => void = () => {}) { this.deps = deps; this.onChange = onChange; }

    list(): TransferView[] { return [...this.jobs.values()].map((j) => ({ ...j.view })); }
    releaseOf(id: string): string | undefined { return this.jobs.get(id)?.from.releaseId; }

    private running(installId: string): number {
        return [...this.jobs.values()].filter((j) => j.view.installId === installId && j.view.state === 'running').length;
    }

    private requireRoomFor(installId: string): void {
        if (this.running(installId) >= LIMITS.TRANSFERS_PER_APP) throw new MiniappHostError('MINIAPP_RATE_LIMITED', `at most ${LIMITS.TRANSFERS_PER_APP} transfers at once`);
    }

    /** The address as the app gave it must already be acceptable: a refusal here is an answer, not a failed transfer. */
    requireApproved(url: string, domains: readonly string[]): URL {
        if (!appUrlAllowed(url, domains)) throw new MiniappHostError('MINIAPP_SITE_NOT_APPROVED', 'that website is not on this app\'s approved list');
        return new URL(url);
    }

    private add(from: TransferOwner, url: URL, name: string, direction: 'up' | 'down', total: number | null, extra: Partial<Job>): Job {
        const done = [...this.jobs.values()].filter((j) => j.view.state !== 'running');
        while (done.length >= FINISHED_KEPT) void this.remove(done.shift()!.view.id);
        const id = `t-${randomBytes(12).toString('hex')}`;
        const view: TransferView = { id, installId: from.installId, appName: from.appName, name, direction, site: url.hostname, state: 'running', waiting: true, done: 0, total, resumable: false, keep: false };
        const job: Job = { view, from, headers: {}, lastSent: 0, ...extra };
        this.jobs.set(id, job);
        return job;
    }

    startUpload(from: TransferOwner, spec: UploadSpec): string {
        const url = this.requireApproved(spec.url, from.domains);
        const headers = cleanHeaders(spec.headers);
        if (spec.form && spec.method !== 'POST') throw new MiniappHostError('MINIAPP_BAD_INPUT', 'a form is sent with POST');
        this.requireRoomFor(from.installId);
        const job = this.add(from, url, spec.file.name, 'up', spec.file.size, { up: spec, headers });
        this.run(job);
        return job.view.id;
    }

    startDownload(from: TransferOwner, spec: DownloadSpec): string {
        const url = this.requireApproved(spec.url, from.domains);
        const headers = cleanHeaders(spec.headers);
        this.requireRoomFor(from.installId);
        const part = `${spec.dest}.${randomBytes(3).toString('hex')}.clpart`;
        const job = this.add(from, url, path.basename(spec.dest), 'down', null, { down: { ...spec, part }, headers });
        this.run(job);
        return job.view.id;
    }

    resume(id: string): void {
        const job = this.jobs.get(id);
        if (!job) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'no such transfer');
        if (job.view.state !== 'failed' || !job.view.resumable || !job.down) throw new MiniappHostError('MINIAPP_TRANSFER_FAILED', 'this transfer cannot go on');
        this.requireRoomFor(job.view.installId);
        Object.assign(job.view, { state: 'running', waiting: true, status: undefined, fail: undefined });
        this.run(job);
    }

    cancel(id: string): void {
        const job = this.jobs.get(id);
        if (!job || (job.view.state !== 'running' && job.view.state !== 'failed')) return;
        Object.assign(job.view, { state: 'canceled', waiting: false, resumable: false, fail: undefined });
        if (job.abort) job.abort(); // its clean-up removes the part file
        else if (job.down) void this.deps.remove(job.down.part).catch(() => {});
        this.send(job, true);
    }

    async remove(id: string): Promise<void> {
        const job = this.jobs.get(id);
        if (!job) return;
        this.cancel(id);
        this.jobs.delete(id);
        if (job.down && job.view.state !== 'done') await this.deps.remove(job.down.part).catch(() => {});
    }

    setKeep(id: string, keep: boolean): void {
        const job = this.jobs.get(id);
        if (job) { job.view.keep = keep; this.send(job, true); }
    }

    /** The app's frame is gone: what the member did not say may go on, stops (a failed one can't be resumed by it either). */
    cancelWhere(pick: (view: TransferView, from: TransferOwner) => boolean): void {
        for (const j of [...this.jobs.values()]) if (pick(j.view, j.from)) this.cancel(j.view.id);
    }

    private send(job: Job, now = false): void {
        const wait = job.lastSent + LIMITS.TRANSFER_PROGRESS_MS - Date.now();
        if (now || wait <= 0) {
            if (job.timer) clearTimeout(job.timer);
            job.timer = undefined;
            job.lastSent = Date.now();
            this.onChange({ ...job.view });
        } else if (!job.timer) job.timer = setTimeout(() => { job.timer = undefined; this.send(job, true); }, wait);
    }

    private run(job: Job): void {
        this.send(job, true);
        const work = job.up ? this.upload(job) : this.download(job);
        work.then(() => {
            if (job.view.state !== 'running') return;
            Object.assign(job.view, { state: 'done', waiting: false, resumable: false });
        }).catch(async (e: unknown) => {
            if (job.view.state !== 'running') return;
            const f = e instanceof Failed ? e : new Failed('connection');
            Object.assign(job.view, { state: 'failed', waiting: false, fail: f.why, ...(f.status ? { status: f.status } : {}), ...(f.body !== undefined ? { body: f.body } : {}) });
            if (job.down) {
                // Only a part file that can be continued is kept.
                const have = await this.deps.partSize(job.down.part).catch(() => 0);
                job.view.resumable = (f.why === 'connection' || f.why === 'stalled' || f.why === 'length') && !!job.down.etag && job.view.total !== null && have > 0 && have < job.view.total;
                if (job.view.resumable) job.view.done = have;
                else await this.deps.remove(job.down.part).catch(() => {});
            }
        }).finally(async () => {
            job.abort = undefined;
            if (job.view.state === 'canceled' && job.down) await this.deps.remove(job.down.part).catch(() => {});
            if (this.jobs.has(job.view.id)) this.send(job, true);
        });
    }

    /**
     * One request and its answer. `write` sends the body (and calls `end`); `read` takes the answer. Ends with a `Failed`
     * when nothing moves for `stallMs`, on any connection trouble, or when the job is canceled.
     */
    private async hop<T>(
        job: Job, url: URL, method: string, headers: Record<string, string | number>,
        write: (req: http.ClientRequest, moved: (ms?: number) => void) => void,
        read: (res: http.IncomingMessage, moved: (ms?: number) => void, done: (v: T) => void, fail: (e: Failed) => void) => void,
    ): Promise<T> {
        if (!appUrlAllowed(url.href, job.from.domains)) throw new Failed('not_approved');
        const target = await this.deps.guard(url.href).catch(() => { throw new Failed('not_approved'); });
        if (job.view.state !== 'running') throw new Failed('connection');
        return new Promise<T>((resolve, reject) => {
            let over = false;
            let stall: NodeJS.Timeout | undefined;
            const req = this.deps.request(url, { method, headers, lookup: pinnedLookup(target) as never });
            const end = (act: () => void) => {
                if (over) return;
                over = true;
                clearTimeout(stall);
                req.destroy();
                act();
            };
            const fail = (e: Failed) => end(() => reject(e));
            const moved = (ms = this.deps.stallMs) => {
                clearTimeout(stall);
                if (!over) stall = setTimeout(() => fail(new Failed('stalled')), ms);
            };
            job.abort = () => fail(new Failed('connection'));
            moved();
            req.on('error', () => fail(new Failed('connection')));
            req.on('response', (res) => {
                job.view.waiting = false;
                moved();
                res.on('error', () => fail(new Failed('connection')));
                read(res, moved, (v) => end(() => resolve(v)), fail);
            });
            write(req, moved);
        });
    }

    private async upload(job: Job): Promise<void> {
        const up = job.up!;
        const st = await fsp.stat(up.file.path).catch(() => null);
        if (!st || st.size !== up.file.size || st.mtimeMs !== up.file.mtimeMs) throw new Failed('changed');
        let url = new URL(up.url);
        let appHeaders = { ...job.headers };
        for (let hops = 0; ; hops++) {
            const boundary = up.form ? `cl${randomBytes(18).toString('hex')}` : '';
            const around = up.form ? multipart(up.form, up.file.name, up.file.mime, boundary) : { head: Buffer.alloc(0), tail: Buffer.alloc(0) };
            const headers: Record<string, string | number> = {
                ...appHeaders,
                'content-length': around.head.length + up.file.size + around.tail.length,
                ...(up.form ? { 'content-type': `multipart/form-data; boundary=${boundary}` } : appHeaders['content-type'] ? {} : { 'content-type': up.file.mime }),
            };
            job.view.done = 0;
            let source: Readable | undefined;
            const res = await this.hop<{ status: number; location?: string; body: string }>(job, url, up.method, headers,
                (req, moved) => {
                    let sent = 0;
                    source = this.deps.openSource(up.file.path, up.file.size);
                    const fail = () => req.destroy(new Error('source'));
                    if (around.head.length) req.write(around.head);
                    source.on('data', (chunk: Buffer) => {
                        sent += chunk.length;
                        const more = req.write(chunk, () => { job.view.done = sent; moved(); this.send(job); });
                        if (!more) { source!.pause(); req.once('drain', () => source!.resume()); }
                    });
                    source.on('error', fail);
                    source.on('end', () => {
                        if (sent !== up.file.size) { fail(); return; }
                        req.end(around.tail, () => moved(this.deps.replyMs));
                    });
                },
                (answer, moved, done, fail) => {
                    source?.destroy(); // a site may answer before it has everything
                    const chunks: Buffer[] = [];
                    let size = 0;
                    const finish = () => done({ status: answer.statusCode ?? 0, location: answer.headers.location, body: Buffer.concat(chunks).toString('utf8').slice(0, LIMITS.TRANSFER_RESPONSE_CHARS) });
                    answer.on('data', (c: Buffer) => {
                        moved();
                        if (size < LIMITS.TRANSFER_RESPONSE_CHARS * 3) { chunks.push(c); size += c.length; } else finish();
                    });
                    answer.on('end', () => (answer.complete ? finish() : fail(new Failed('connection'))));
                    answer.on('aborted', () => fail(new Failed('connection')));
                }).finally(() => source?.destroy());
            job.view.status = res.status;
            if ((res.status === 307 || res.status === 308) && res.location) {
                if (hops >= LIMITS.TRANSFER_REDIRECTS) throw new Failed('redirect', res.status);
                const next = new URL(res.location, url);
                if (next.host !== url.host) appHeaders = {};
                url = next;
                continue;
            }
            // 303 after a form is the usual "got it, now look here".
            if ((res.status >= 200 && res.status < 300) || res.status === 303) {
                Object.assign(job.view, { done: up.file.size, body: res.body });
                return;
            }
            throw new Failed(res.status >= 300 && res.status < 400 ? 'redirect' : 'status', res.status, res.body);
        }
    }

    private async download(job: Job): Promise<void> {
        const d = job.down!;
        let url = new URL(d.url);
        let appHeaders = { ...job.headers };
        for (let hops = 0; ; hops++) {
            const have = d.etag && job.view.total !== null ? await this.deps.partSize(d.part) : 0;
            const headers: Record<string, string> = {
                ...appHeaders, 'accept-encoding': 'identity',
                ...(have > 0 ? { range: `bytes=${have}-`, 'if-range': d.etag! } : {}),
            };
            let sink: Writable | undefined;
            let closed: Promise<void> = Promise.resolve();
            const next = await this.hop<string | null>(job, url, 'GET', headers, (req) => req.end(), (res, moved, done, fail) => {
                const status = res.statusCode ?? 0;
                job.view.status = status;
                if (status >= 300 && status < 400 && res.headers.location) { done(res.headers.location); return; }
                let at = 0;
                let total: number | null = null;
                const length = /^\d{1,15}$/.test(res.headers['content-length'] ?? '') ? Number(res.headers['content-length']) : null;
                if (status === 206 && have > 0) {
                    const r = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers['content-range'] ?? '');
                    if (!r || Number(r[1]) !== have || Number(r[3]) !== job.view.total) { fail(new Failed('length', status)); return; }
                    at = have;
                    total = job.view.total;
                } else if (status === 200) total = length;
                else { fail(new Failed('status', status)); return; }
                const coding = String(res.headers['content-encoding'] ?? 'identity').toLowerCase();
                if (coding !== 'identity' && !(coding === 'gzip' && /\.t?gz$/i.test(d.dest))) { fail(new Failed('encoding', status)); return; }
                if (total !== null && total > this.deps.maxBytes) { fail(new Failed('too_large', status)); return; }
                const etag = res.headers.etag;
                const ranges = status === 206 || String(res.headers['accept-ranges'] ?? '').toLowerCase() === 'bytes';
                d.etag = ranges && etag && !etag.startsWith('W/') ? etag : undefined;
                Object.assign(job.view, { total, done: at, resumable: !!d.etag && total !== null });
                this.send(job);
                res.pause();
                void (async () => {
                    const free = await this.deps.freeBytes(path.dirname(d.dest));
                    if (free !== null && (total ?? 0) - at + DISK_SPARE > free) { fail(new Failed('no_space', status)); return; }
                    if (res.destroyed) return;
                    let written = at;
                    let looked = at;
                    sink = this.deps.openSink(d.part, at);
                    closed = new Promise<void>((ok) => sink!.once('close', () => ok()));
                    sink.on('error', (e: NodeJS.ErrnoException) => fail(new Failed(e.code === 'ENOSPC' ? 'no_space' : 'disk')));
                    res.on('data', (chunk: Buffer) => {
                        written += chunk.length;
                        if (written > this.deps.maxBytes) { fail(new Failed('too_large', status)); return; }
                        moved();
                        job.view.done = written;
                        this.send(job);
                        if (!sink!.write(chunk)) { res.pause(); sink!.once('drain', () => { moved(); res.resume(); }); }
                        if (written - looked > DISK_LOOK_EVERY) {
                            looked = written;
                            void this.deps.freeBytes(path.dirname(d.dest)).then((n) => { if (n !== null && n < DISK_SPARE) fail(new Failed('no_space')); });
                        }
                    });
                    res.on('aborted', () => fail(new Failed('connection')));
                    res.on('end', () => {
                        if (!res.complete) { fail(new Failed('connection')); return; }
                        if (total !== null && written !== total) { fail(new Failed('length', status)); return; }
                        sink!.end(() => done(null));
                    });
                    res.resume();
                })().catch(() => fail(new Failed('disk')));
            }).catch(async (e) => {
                // What arrived is flushed before anybody measures the part file.
                sink?.end();
                await closed;
                throw e;
            });
            await closed;
            if (next === null) break;
            if (hops >= LIMITS.TRANSFER_REDIRECTS) throw new Failed('redirect', job.view.status);
            const to = new URL(next, url);
            if (to.host !== url.host) appHeaders = {};
            url = to;
        }
        if (job.view.state !== 'running') return;
        await this.deps.mark(d.part);
        await this.deps.rename(d.part, d.dest).catch(() => { throw new Failed('disk'); });
    }
}
