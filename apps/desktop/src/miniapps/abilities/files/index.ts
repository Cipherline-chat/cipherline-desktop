/**
 * The `files` ability on this host (contract §32). The router has already checked the press, the capability and the
 * parameters; the main process checks the capability and the approved sites again against the signed release.
 */
import { Miniapps } from '@cipherline/shared';
import { MiniappError } from '../../contract';
import { setPickedFileReader } from '../helper/picked';
import { isAbilityOff } from '../off';
import type { PickedBytes } from '../helper/env';
import type { AbilityDeps, DesktopAbility } from '../types';
import { callFiles, callMany, nativeFiles, unwrap, type FrameRef, type PickedInfo } from './native';
import { abandonMany, askMany, closeMany, manyBusy, setMany, setManyItem, type ManyReason, type ManyState } from './many';
import { openShare } from './share';
import { removeDropTarget, setDropTarget } from './targets';
import { listenForTransfers, onTransferChange, runningCount, type TransferView } from './transfers';
import { savePlace } from './save';

const LIMITS = Miniapps.FilesLimits;
/** How long after a frame closes before the app counts as closed (a room change opens the next one at once). */
const CLOSED_AFTER_MS = 1_500;

interface Frame {
    ref: FrameRef; unsubscribe: () => void; picking: boolean;
    /** The `files.saveMany` of this frame: its job, and whether each name is still the one the app offered. */
    many?: { job: string; kept: boolean[] };
}
const frames = new Map<object, Frame>();
/** Open frames per install: an app is closed when its last one is gone. */
const openInstalls = new Map<string, number>();

const has = (d: AbilityDeps, cap: 'files.pick' | 'net.transfer') => d.me.capabilities.includes(cap) && d.manifest.capabilities.includes(cap);

const eventOf = (t: TransferView) => ({
    transfer: t.id, state: t.state, done: t.done, total: t.total, resumable: t.resumable,
    ...(t.status && t.status >= 100 && t.status <= 599 ? { status: t.status } : {}),
    ...(t.body !== undefined && t.state !== 'running' ? { body: t.body.slice(0, LIMITS.TRANSFER_RESPONSE_CHARS) } : {}),
});

/** What a frame holds here; made on first use and again after the ability was off. */
function frameOf(d: AbilityDeps): Frame {
    const known = frames.get(d.owner);
    if (known) return known;
    if (!nativeFiles()) throw new MiniappError('MINIAPP_UNSUPPORTED', 'files are not available here', 'not_here');
    listenForTransfers();
    const ref: FrameRef = { owner: d.newId(), release_id: d.view.releaseId, install_id: d.view.installId };
    const unsubscribe = onTransferChange((t) => { if (t.installId === ref.install_id && has(d, 'net.transfer')) d.emit('transfer.progress', eventOf(t)); });
    const f: Frame = { ref, unsubscribe, picking: false };
    frames.set(d.owner, f);
    openInstalls.set(ref.install_id, (openInstalls.get(ref.install_id) ?? 0) + 1);
    if (has(d, 'files.pick') && d.surface !== 'settings') {
        setDropTarget(ref.owner, {
            frame: ref, appName: d.manifest.name,
            dropped: (files: PickedInfo[]) => { if (files.length) d.emit('files.dropped', { files }); },
        });
    }
    return f;
}

/** One picker or save window per frame at a time. */
async function alone<T>(f: Frame, work: () => Promise<T>): Promise<T> {
    if (f.picking) throw new MiniappError('MINIAPP_RATE_LIMITED', 'a file window is already open');
    f.picking = true;
    try { return await work(); } finally { f.picking = false; }
}

/** What the main process says of one file of a `saveMany`. */
interface Written { state: 'more' | 'saved' | 'failed' | 'canceled'; name?: string; reason?: ManyReason }

/**
 * What the app is told. `renamed` only when the offered name itself could not be used (cleaned, or twice in the list):
 * that the folder already had a file of that name is for the member to see, not the app.
 */
const told = (w: Written, kept: boolean): { state: ManyState; reason?: ManyReason } =>
    w.state === 'saved' ? { state: kept ? 'saved' : 'renamed' } : { state: w.state as ManyState, ...(w.reason ? { reason: w.reason } : {}) };

/** The row of one file in the host's window. */
function showWritten(owner: object, index: number, w: Written, kept: boolean): void {
    const state = told(w, kept).state;
    setManyItem(owner, index, { state, ...(w.reason ? { reason: w.reason } : {}), ...(w.name ? { finalName: w.name } : {}) });
}

async function saveMany(d: AbilityDeps, f: Frame, files: Array<{ name: string; size: number }>): Promise<{ job: string | null }> {
    if (manyBusy()) throw new MiniappError('MINIAPP_RATE_LIMITED', 'files are already being saved');
    const plan = await callMany<{ job: string; names: string[] }>('plan', { frame: f.ref, files });
    const end = () => callMany('end', { frame: f.ref, job: plan.job }).then(() => undefined, () => undefined);
    if (frames.get(d.owner) !== f || manyBusy()) { await end(); return { job: null }; }
    f.many = { job: plan.job, kept: plan.names.map((n, i) => n === files[i].name) };
    const kept = f.many.kept;
    const cancel = () => {
        void callMany<Written[]>('cancel', { frame: f.ref, job: plan.job })
            .then((all) => all.forEach((w, i) => showWritten(d.owner, i, w, kept[i])), () => closeMany(d.owner));
    };
    const yes = await askMany({ owner: d.owner, appName: d.manifest.name, items: plan.names.map((name, i) => ({ name, size: files[i].size, written: 0 })), cancel });
    let chosen = false;
    try {
        chosen = yes && await callMany<boolean>('folder', { frame: f.ref, job: plan.job });
    } finally {
        if (!chosen) { closeMany(d.owner); f.many = undefined; await end(); }
    }
    if (!chosen) return { job: null };
    setMany(d.owner, { phase: 'saving' });
    return { job: plan.job };
}

export const filesAbility: DesktopAbility = {
    name: 'files',
    methods: Object.keys(Miniapps.ABILITIES.files.methods),
    features(d) {
        // Asked for every frame, also while switched off: a frame that may not use this gets no drop zone and holds nothing.
        if (!nativeFiles() || isAbilityOff('files') || Miniapps.parseAbilitiesOff(d.me.abilities_blocked).includes('files')) return [];
        frameOf(d);
        return [
            'files.save',
            ...(nativeFiles()?.filesMany ? ['files.saveMany'] : []),
            ...(has(d, 'files.pick') ? ['files.pick', 'chat.shareFile'] : []),
            ...(has(d, 'net.transfer') ? ['net.transfer'] : []),
            ...(d.me.capabilities.includes('files') && d.manifest.files?.accept.includes('any') ? ['files.any'] : []),
        ];
    },
    handlers(d) {
        const mine = (transfer: unknown, op: 'resume' | 'cancel') => callFiles(op, { id: transfer, install_id: d.view.installId }).then(() => undefined);
        const room = () => {
            if (runningCount(d.view.installId) >= LIMITS.TRANSFERS_PER_APP) throw new MiniappError('MINIAPP_RATE_LIMITED', `at most ${LIMITS.TRANSFERS_PER_APP} transfers at once`);
        };
        return {
            'files.pick': (p) => alone(frameOf(d), () => callFiles('pick', { frame: frameOf(d).ref, multiple: p.multiple, accept: p.accept, max_bytes: p.max_bytes })),
            'files.read': (p) => callFiles('read', { frame: frameOf(d).ref, h: p.h, at: p.at, len: p.len }),
            'files.save': (p) => alone(frameOf(d), async () => {
                const f = frameOf(d);
                const ticket = await savePlace(f.ref, d.manifest.name, p.name as string, {});
                if (!ticket) return { saved: false };
                await callFiles('save-bytes', { frame: f.ref, ticket, bytes: p.bytes });
                return { saved: true };
            }),
            'files.saveMany': (p) => alone(frameOf(d), () => saveMany(d, frameOf(d), p.files as Array<{ name: string; size: number }>)),
            'files.saveManyPiece': async (p) => {
                const f = frameOf(d);
                const bytes = p.bytes as ArrayBuffer | ArrayBufferView;
                const after = (p.at as number) + bytes.byteLength;
                const index = p.file as number;
                const w = await callMany<Written>('piece', { frame: f.ref, job: p.job, file: index, at: p.at, bytes });
                const kept = f.many?.job === p.job ? f.many!.kept[index] : true;
                if (w.state === 'more') { setManyItem(d.owner, index, { written: after }); return { state: 'more' }; }
                showWritten(d.owner, index, w, kept);
                return told(w, kept);
            },
            'files.saveManyEnd': async (p) => {
                const f = frameOf(d);
                const all = await callMany<Written[]>('end', { frame: f.ref, job: p.job });
                const kept = f.many?.job === p.job ? f.many!.kept : [];
                all.forEach((w, i) => showWritten(d.owner, i, w, kept[i] !== false));
                f.many = undefined;
                return { files: all.map((w, i) => told(w, kept[i] !== false)) };
            },
            'net.upload': async (p) => {
                room();
                return callFiles('upload', { frame: frameOf(d).ref, app_name: d.manifest.name, h: p.h, url: p.url, method: p.method, headers: p.headers, form: p.form });
            },
            'net.download': (p) => alone(frameOf(d), async () => {
                const f = frameOf(d);
                room();
                const ticket = await savePlace(f.ref, d.manifest.name, p.name as string, { for: 'download', url: p.url });
                if (!ticket) return { transfer: null };
                return callFiles('download', { frame: f.ref, app_name: d.manifest.name, ticket, url: p.url, headers: p.headers });
            }),
            'net.resume': (p) => mine(p.transfer, 'resume'),
            'net.cancel': (p) => mine(p.transfer, 'cancel'),
            'chat.shareFile': async (p) => {
                const f = frameOf(d);
                // The handle's name and size, from the host, never from the app.
                const head = await callFiles<{ name: string; size: number; mime: string }>('info', { frame: f.ref, h: p.h });
                if (head.size > LIMITS.FILES_SHARE_BYTES) throw new MiniappError('MINIAPP_TOO_LARGE', 'too large to share from an app; attach it in the chat');
                const load = async (progress: (x: number) => void): Promise<File> => {
                    const parts: ArrayBuffer[] = [];
                    for (let at = 0; at < head.size;) {
                        const piece = await callFiles<{ bytes: ArrayBuffer; eof: boolean }>('read', { frame: f.ref, h: p.h, at, len: LIMITS.FILES_READ_BYTES });
                        if (!piece.bytes.byteLength) break;
                        parts.push(piece.bytes);
                        at += piece.bytes.byteLength;
                        progress(at / head.size);
                    }
                    return new File(parts, head.name, { type: head.mime });
                };
                await new Promise<void>((done) => {
                    if (!openShare({ serverId: d.view.serverId, appName: d.manifest.name, name: head.name, size: head.size, load, done })) done();
                });
            },
        };
    },
    dispose(owner) {
        const f = frames.get(owner);
        if (!f) return;
        frames.delete(owner);
        f.unsubscribe();
        removeDropTarget(f.ref.owner);
        abandonMany(owner);
        const install = f.ref.install_id;
        openInstalls.set(install, (openInstalls.get(install) ?? 1) - 1);
        void callFiles('release', { owner: f.ref.owner }).catch(() => { /* window closing */ });
        setTimeout(() => {
            if ((openInstalls.get(install) ?? 0) > 0) return;
            openInstalls.delete(install);
            void callFiles('app-closed', { install_id: install }).catch(() => { /* window closing */ });
        }, CLOSED_AFTER_MS);
    },
};

/**
 * For `helper.sendFile` (§37): the bytes behind a handle, for the frame that was given it and nobody else. The main
 * process looks the handle up under this frame's own key, so another app's, a closed frame's and an old one are null.
 */
export async function readPickedFile(owner: object, h: string): Promise<PickedBytes | null> {
    const f = frames.get(owner);
    if (!f || isAbilityOff('files')) return null;
    try {
        const head = await callFiles<{ name: string; size: number; mime: string }>('info', { frame: f.ref, h });
        return {
            name: head.name, size: head.size, mime: head.mime,
            read: async (at, length) => {
                const parts: Uint8Array[] = [];
                let got = 0;
                const want = Math.max(0, Math.min(length, head.size - at));
                while (got < want) {
                    // Each piece is checked again: a frame that closed meanwhile reads nothing more.
                    const piece = await callFiles<{ bytes: ArrayBuffer }>('read', { frame: f.ref, h, at: at + got, len: Math.min(LIMITS.FILES_READ_BYTES, want - got) });
                    if (!piece.bytes.byteLength) break;
                    parts.push(new Uint8Array(piece.bytes));
                    got += piece.bytes.byteLength;
                }
                if (parts.length === 1) return parts[0];
                const all = new Uint8Array(got);
                parts.reduce((o, p) => { all.set(p, o); return o + p.length; }, 0);
                return all;
            },
        };
    } catch {
        return null;
    }
}
setPickedFileReader(readPickedFile);

/** For the drop zone: register what was really dropped with the frame it was dropped on. */
export async function takeDrop(frame: FrameRef): Promise<{ files: PickedInfo[]; skipped: number }> {
    const n = nativeFiles();
    if (!n) return { files: [], skipped: 0 };
    return unwrap(await n.filesTakeDrop(frame));
}
