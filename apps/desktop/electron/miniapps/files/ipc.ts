/**
 * `miniapps:files*` IPC (contract §32). The renderer names the frame it speaks for; this process checks that such a frame is
 * open in that window and reads capability and approved sites from the SIGNED release itself, never from the renderer.
 * Registered through the guarded `ipcMain`, like every other channel. Paths never leave this process: files come in
 * through the system's own picker, a real drop (the preload reads the path from the dropped file) or the save dialog.
 */
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { Miniapps } from '@cipherline/shared';
import { releaseDomains } from '../domains';
import { MiniappHostError } from '../errors';
import type { IpcLike } from '../ipc';
import type { MiniappRelease } from '../release';
import { HandleStore, dialogExtensions } from './handles';
import { markFromInternet } from './mark';
import { SaveMany, type SaveFs } from './saveMany';
import { Transfers, type TransferDeps, type TransferOwner, type UploadSpec } from './transfer';
import type { TransferView } from './types';

const LIMITS = Miniapps.FilesLimits;
/** The most `save-part` writes into one file: above any file a helper can offer. */
const SAVE_PARTS_BYTES = 4 * 1024 * 1024 * 1024;

interface Sender { id: number; send(channel: string, value: unknown): void; on?: (ev: string, fn: (...a: unknown[]) => void) => void }

export interface FilesIpcDeps {
    /** The release of a frame of that window, if one is open and the release is not revoked. */
    releaseFor: (wcId: number, releaseId: string) => MiniappRelease | null;
    isRevoked: (releaseId: string) => boolean;
    showOpen: (sender: Sender, o: { multiple: boolean; extensions: string[] }) => Promise<string[]>;
    showSave: (sender: Sender, o: { name: string; extension: string }) => Promise<string | null>;
    /** The system's folder window, for `files.saveMany`. */
    showFolder?: (sender: Sender) => Promise<string | null>;
    /** Where half-written files are noted, so a crash leaves none behind. */
    saveJournal?: string;
    saveFs?: Partial<SaveFs>;
    transfer: TransferDeps;
    mark?: (file: string) => Promise<void>;
}

interface Frame { key: string; wcId: number; owner: string; installId: string; rec: MiniappRelease }

const bad = (what: string): never => { throw new MiniappHostError('MINIAPP_BAD_INPUT', what); };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : bad('expected an object'));
const str = (v: unknown, what: string, max = 2048): string => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : bad(what));
const strings = (v: unknown, max: number, what: string): string[] | undefined =>
    v === undefined ? undefined : Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && x.length <= 100) ? v as string[] : bad(what);
const record = (v: unknown, what: string): Record<string, string> | undefined => {
    if (v === undefined) return undefined;
    const o = obj(v);
    const entries = Object.entries(o);
    return entries.length <= 20 && entries.every(([k, x]) => k.length <= 64 && typeof x === 'string' && x.length <= 2048) ? o as Record<string, string> : bad(what);
};

export function registerFilesIpc(ipc: IpcLike, d: FilesIpcDeps) {
    const handles = new HandleStore();
    const senders = new Map<number, Sender>();
    const mark = d.mark ?? markFromInternet;
    const many = new SaveMany({ mark, journal: d.saveJournal, fs: d.saveFs });
    if (d.saveJournal) void many.sweep();
    /** Save places chosen but not used yet. */
    const tickets = new Map<string, { key: string; dest: string }>();
    /** `save-part`: a file too large for one message, under a temporary name until its last piece is there. */
    const parts = new Map<string, { key: string; dest: string; temp: string; written: number }>();
    const dropPart = async (ticket: string): Promise<void> => {
        const p = parts.get(ticket);
        if (!p) return;
        parts.delete(ticket);
        await fsp.unlink(p.temp).catch(() => undefined);
    };
    /** Which window started each transfer. */
    const transferOwner = new Map<string, number>();

    const transfers: Transfers = new Transfers(d.transfer, (v: TransferView) => {
        const at = transferOwner.get(v.id);
        // The kill switch reaches what is already running.
        const releaseId = transfers.releaseOf(v.id);
        if (v.state === 'running' && releaseId && d.isRevoked(releaseId)) { queueMicrotask(() => transfers.cancel(v.id)); return; }
        if (at === undefined) return;
        try { senders.get(at)?.send('miniapps:transfer', v); } catch { /* window gone */ }
    });

    /** A frame is gone: its handles and unused save places with it. A whole window gone: its transfers too, unless kept. */
    function gone(wcId: number, owner?: string): void {
        const prefix = `${wcId}:`;
        if (owner === undefined) handles.releasePrefix(prefix); else handles.release(`${prefix}${owner}`);
        void many.drop((key) => key.startsWith(owner === undefined ? prefix : `${prefix}${owner}\n`));
        for (const [t, v] of tickets) if (v.key.startsWith(prefix) && (owner === undefined || v.key === `${prefix}${owner}`)) tickets.delete(t);
        for (const [t, v] of parts) if (v.key.startsWith(prefix) && (owner === undefined || v.key === `${prefix}${owner}`)) void dropPart(t);
        if (owner === undefined) closed(wcId);
    }

    /** The app is closed: what the member did not say may go on, stops. */
    function closed(wcId: number, installId?: string): void {
        transfers.cancelWhere((v) => transferOwner.get(v.id) === wcId && (installId === undefined || v.installId === installId) && !v.keep);
    }

    function watch(sender: Sender): void {
        if (senders.get(sender.id) === sender) return;
        senders.set(sender.id, sender);
        // A reload or a crash takes every frame with it.
        sender.on?.('did-start-navigation', (...a: unknown[]) => {
            const e = a[0] as { isMainFrame?: boolean; isSameDocument?: boolean } | undefined;
            const main = e && typeof e.isMainFrame === 'boolean' ? e.isMainFrame : a[3] === true;
            const same = e && typeof e.isSameDocument === 'boolean' ? e.isSameDocument : a[2] === true;
            if (main && !same) gone(sender.id);
        });
        sender.on?.('render-process-gone', () => gone(sender.id));
        sender.on?.('destroyed', () => { gone(sender.id); senders.delete(sender.id); });
    }

    function frameOf(sender: Sender, v: unknown, capability?: 'files.pick' | 'net.transfer'): Frame {
        const o = obj(v);
        const owner = str(o.owner, 'owner', 64);
        const rec = d.releaseFor(sender.id, str(o.release_id, 'release_id', 64));
        if (!rec) throw new MiniappHostError('MINIAPP_NOT_ALLOWED', 'the app is not open');
        if (capability && !((rec.manifest.capabilities ?? []) as readonly string[]).includes(capability)) throw new MiniappHostError('MINIAPP_NOT_ALLOWED', 'capability not granted');
        watch(sender);
        return { key: `${sender.id}:${owner}`, wcId: sender.id, owner, installId: str(o.install_id, 'install_id', 64), rec };
    }

    const from = (f: Frame, appName: unknown): TransferOwner => ({
        installId: f.installId, appName: str(appName, 'app_name', 80), releaseId: f.rec.release_id, owner: f.owner, domains: releaseDomains(f.rec.manifest),
    });

    const wrap = (fn: () => Promise<unknown> | unknown) => Promise.resolve().then(fn).then(
        (value) => ({ ok: true as const, value }),
        (e: unknown) => e instanceof MiniappHostError
            ? { ok: false as const, code: e.code, message: e.message.replace(/^\[[A-Z_]+\] /, '') }
            : { ok: false as const, code: 'MINIAPP_BAD_INPUT', message: 'request failed' },
    );

    const ticketFor = (f: Frame, t: unknown): string => {
        const id = str(t, 'ticket', 64);
        const at = tickets.get(id);
        if (!at || at.key !== f.key) return bad('ticket');
        tickets.delete(id);
        return at.dest;
    };

    ipc.handle('miniapps:files', (e, arg) => wrap(async () => {
        const sender = e.sender as unknown as Sender;
        const { op, args } = obj(arg);
        const a = obj(args ?? {});
        switch (op) {
            case 'pick': {
                const f = frameOf(sender, a.frame, 'files.pick');
                const accept = strings(a.accept, 32, 'accept');
                const multiple = a.multiple === true;
                const maxBytes = typeof a.max_bytes === 'number' && a.max_bytes >= 1 ? a.max_bytes : undefined;
                const paths = await d.showOpen(sender, { multiple, extensions: dialogExtensions(accept) });
                const r = await handles.add(f.key, paths, { accept, maxBytes, multiple });
                if (r.tooLarge) throw new MiniappHostError('MINIAPP_TOO_LARGE', 'that file is larger than the app takes');
                return { files: r.files };
            }
            case 'info': {
                const f = frameOf(sender, a.frame, 'files.pick');
                const { name, size, mime } = handles.get(f.key, str(a.h, 'h', 64));
                return { name, size, mime };
            }
            case 'read': {
                const f = frameOf(sender, a.frame, 'files.pick');
                return handles.read(f.key, str(a.h, 'h', 64), a.at as number, a.len as number);
            }
            case 'release': { gone(sender.id, str(a.owner, 'owner', 64)); return true; }
            case 'app-closed': { closed(sender.id, str(a.install_id, 'install_id', 64)); return true; }
            case 'save-pick': {
                const f = frameOf(sender, a.frame, a.for === 'download' ? 'net.transfer' : undefined);
                // Checked before the member is asked where to put it.
                if (a.for === 'download') {
                    transfers.requireApproved(str(a.url, 'url', LIMITS.TRANSFER_URL_MAX), releaseDomains(f.rec.manifest));
                }
                const name = Miniapps.cleanSaveName(str(a.name, 'name', LIMITS.FILES_PICK_NAME_MAX));
                const dest = await d.showSave(sender, { name, extension: path.extname(name).slice(1) });
                if (!dest) return null;
                const ticket = randomBytes(16).toString('hex');
                tickets.set(ticket, { key: f.key, dest });
                if (tickets.size > 50) tickets.delete(tickets.keys().next().value!);
                return { ticket, name: path.basename(dest) };
            }
            case 'save-drop': { tickets.delete(str(a.ticket, 'ticket', 64)); return true; }
            case 'save-bytes': {
                const f = frameOf(sender, a.frame);
                if (!(a.bytes instanceof ArrayBuffer || ArrayBuffer.isView(a.bytes))) bad('bytes');
                const raw = a.bytes as ArrayBuffer | ArrayBufferView;
                const data = ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array(raw);
                if (data.byteLength > LIMITS.FILES_SAVE_BYTES) throw new MiniappHostError('MINIAPP_TOO_LARGE', 'at most 100 MB');
                const dest = ticketFor(f, a.ticket);
                await fsp.writeFile(dest, data);
                await mark(dest);
                return true;
            }
            case 'save-part': {
                const f = frameOf(sender, a.frame);
                if (!(a.bytes instanceof ArrayBuffer || ArrayBuffer.isView(a.bytes))) bad('bytes');
                const raw = a.bytes as ArrayBuffer | ArrayBufferView;
                const data = ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array(raw);
                if (data.byteLength > LIMITS.FILES_READ_BYTES) throw new MiniappHostError('MINIAPP_TOO_LARGE', 'a piece is at most 4 MB');
                const id = str(a.ticket, 'ticket', 64);
                let p = parts.get(id);
                if (!p) {
                    // The first piece spends the ticket.
                    const dest = ticketFor(f, id);
                    p = { key: f.key, dest, temp: path.join(path.dirname(dest), `.cl-save-${randomBytes(16).toString('hex')}.clpart`), written: 0 };
                    parts.set(id, p);
                    await (await fsp.open(p.temp, 'wx')).close();
                }
                if (p.key !== f.key || a.at !== p.written) return bad('pieces come in order');
                if (p.written + data.byteLength > SAVE_PARTS_BYTES) { await dropPart(id); throw new MiniappHostError('MINIAPP_TOO_LARGE', 'too large'); }
                try {
                    await fsp.appendFile(p.temp, data);
                    p.written += data.byteLength;
                    if (a.last !== true) return true;
                    await mark(p.temp);
                    // The member chose this name in the system's window, which asked before replacing.
                    await fsp.rename(p.temp, p.dest);
                    parts.delete(id);
                } catch (e) { await dropPart(id); throw e; }
                return true;
            }
            case 'download': {
                const f = frameOf(sender, a.frame, 'net.transfer');
                const owner = from(f, a.app_name);
                const url = str(a.url, 'url', LIMITS.TRANSFER_URL_MAX);
                const headers = record(a.headers, 'headers');
                const id = transfers.startDownload(owner, { url, headers, dest: ticketFor(f, a.ticket) });
                transferOwner.set(id, f.wcId);
                sender.send('miniapps:transfer', transfers.list().find((t) => t.id === id));
                return { transfer: id };
            }
            case 'upload': {
                const f = frameOf(sender, a.frame, 'net.transfer');
                const form = a.form === undefined ? undefined : obj(a.form);
                const spec: UploadSpec = {
                    file: handles.get(f.key, str(a.h, 'h', 64)),
                    url: str(a.url, 'url', LIMITS.TRANSFER_URL_MAX),
                    method: a.method === 'PUT' || a.method === 'POST' ? a.method : bad('method'),
                    headers: record(a.headers, 'headers'),
                    ...(form ? { form: { file_field: str(form.file_field, 'file_field', 64), fields: record(form.fields, 'fields') } } : {}),
                };
                const id = transfers.startUpload(from(f, a.app_name), spec);
                transferOwner.set(id, f.wcId);
                sender.send('miniapps:transfer', transfers.list().find((t) => t.id === id));
                return { transfer: id };
            }
            // What follows is for the window's own transfers list, and for the app's cancel and resume of ITS transfers.
            case 'resume': case 'cancel': case 'keep': case 'remove': {
                const id = str(a.id, 'id', 64);
                const at = transferOwner.get(id);
                const view = transfers.list().find((t) => t.id === id);
                if (at !== sender.id || !view) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'no such transfer');
                if (a.install_id !== undefined && a.install_id !== view.installId) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'no such transfer');
                if (op === 'resume') transfers.resume(id);
                else if (op === 'cancel') transfers.cancel(id);
                else if (op === 'keep') transfers.setKeep(id, a.keep === true);
                else { await transfers.remove(id); transferOwner.delete(id); }
                return true;
            }
            case 'list': { watch(sender); return transfers.list().filter((t) => transferOwner.get(t.id) === sender.id); }
            case 'cancel-all': {
                transfers.cancelWhere((v) => transferOwner.get(v.id) === sender.id);
                for (const t of transfers.list()) if (transferOwner.get(t.id) === sender.id) { await transfers.remove(t.id); transferOwner.delete(t.id); }
                return true;
            }
            default: return bad('op');
        }
    }));

    // Several files into one folder (§32.7): plan (names and sizes), folder, pieces, end. No answer carries a path.
    ipc.handle('miniapps:files-many', (e, arg) => wrap(async () => {
        const sender = e.sender as unknown as Sender;
        const { op, args } = obj(arg);
        const a = obj(args ?? {});
        const f = frameOf(sender, a.frame);
        // Tied to the release and the install too, so a reused owner name is not enough.
        const key = `${f.key}\n${f.rec.release_id}\n${f.installId}`;
        switch (op) {
            case 'plan': return many.plan(key, a.files);
            case 'folder': {
                const ask = d.showFolder;
                if (!ask) return bad('op');
                return many.choose(key, a.job, () => ask(sender));
            }
            case 'piece': {
                if (!(a.bytes instanceof ArrayBuffer || ArrayBuffer.isView(a.bytes))) bad('bytes');
                const raw = a.bytes as ArrayBuffer | ArrayBufferView;
                const data = ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : new Uint8Array(raw);
                return many.piece(key, a.job, a.file, a.at, data);
            }
            case 'cancel': return many.cancel(key, a.job);
            case 'end': return many.end(key, a.job);
            default: return bad('op');
        }
    }));

    // Only the preload's own drop listener calls this, with paths it read from files the member really dropped.
    ipc.handle('miniapps:files-drop', (e, arg) => wrap(async () => {
        const a = obj(arg);
        const f = frameOf(e.sender as unknown as Sender, a.frame, 'files.pick');
        const paths = Array.isArray(a.paths) && a.paths.length <= 1000 ? a.paths.filter((p): p is string => typeof p === 'string') : bad('paths');
        const r = await handles.add(f.key, paths, {});
        return { files: r.files, skipped: paths.length - r.files.length };
    }));

    return {
        handles, transfers, many,
        /** Quitting: stop everything and take the part files with us. */
        async closeAll(): Promise<void> {
            many.closeNow();
            for (const t of transfers.list()) await transfers.remove(t.id);
        },
    };
}
