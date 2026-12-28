/**
 * The file shelf and call sound, host side (contract §8, §9.3). The app only ever hands over or receives plain bytes;
 * this file does the rest on the member's own device:
 *
 *   upload  sniff + re-encode (P8 encoder, `max_bytes` checked on the OUTPUT) → fresh AES-256-GCM file key, the chat
 *           attachment construction (utils/crypto.ts, IV bundled) → upload slot → PUT → sealed `file_meta` (name,
 *           labels, mime, seconds, the file key) committed under the channel key. The server sees class, sealed size
 *           and uploader only.
 *   list    opens every `file_meta` (M5: authored by the uploader's own device); unopenable rows are skipped.
 *   get     the platform host's shelf cache, else the presigned blob; decrypted here.
 *   play    `files.play_action` (when the manifest declares one) must be held; P8's call-sound host does the rest.
 *
 *   rename / label  the UPLOADER re-seals the same `file_meta` with the new name or labels and replaces it (the API lets
 *           only the uploader replace a committed meta; the file key and bytes never change).
 *
 * Not in v1 yet: the host-drawn report dialog. It answers MINIAPP_UNSUPPORTED.
 */
import { openCallChoice } from './callChoice';
import { decryptBlob, encryptBlob, exportKeyToBase64, generateAesGcmKey, importKeyFromBase64 } from '../../utils/crypto';
import { miniappsApi, type InstallMe, type ShelfRow } from '../api';
import { MiniappError, type AppUserId, type MiniappManifest } from '../contract';
import type { Handler } from '../bridge/router';
import { callSoundHost, shelfEncoder } from './extensions';
import { openRecord, sealHere, toAppUserIds, type RecordScope, askForAppKey } from './records';
import { storageFetch } from './apiErrors';
import { isAbilityOff } from '../abilities/off';

interface FileMeta { name: string; labels: string[]; mime: string; seconds?: number; key: string }
export interface OpenedFile { id: string; name: string; labels: string[]; class: 'audio' | 'image' | 'any'; bytes: number; seconds?: number; uploader: AppUserId; created: string; mime: string; key: string }

const isMeta = (v: unknown): v is FileMeta => {
    const m = v as FileMeta;
    return !!m && typeof m === 'object' && typeof m.name === 'string' && Array.isArray(m.labels) && m.labels.every(l => typeof l === 'string')
        && typeof m.mime === 'string' && typeof m.key === 'string' && (m.seconds === undefined || typeof m.seconds === 'number');
};

const ENCODE_TOO_LARGE = new Set(['input_too_big', 'output_too_big', 'too_long']);
const RAW_MIME = 'application/octet-stream';

/**
 * What goes on the shelf for these bytes. Sounds and pictures are converted as before. An app whose manifest says
 * `any` (§32) also keeps everything else, unchanged, unless Cipherline has switched the files ability off.
 */
async function prepare(input: ArrayBuffer, files: NonNullable<MiniappManifest['files']>): Promise<{ class: 'audio' | 'image' | 'any'; mime: string; bytes: Uint8Array; seconds?: number }> {
    const media = files.accept.filter((c): c is 'audio' | 'image' => c !== 'any');
    const raw = files.accept.includes('any') && !isAbilityOff('files');
    const asIs = () => {
        if (input.byteLength > files.max_bytes) throw new MiniappError('MINIAPP_TOO_LARGE', 'file too large for this app');
        return { class: 'any' as const, mime: RAW_MIME, bytes: new Uint8Array(input) };
    };
    const encode = shelfEncoder();
    if (raw && (!media.length || !encode)) return asIs();
    if (!media.length) throw new MiniappError('MINIAPP_UNSUPPORTED', 'Cipherline has switched this off for now', 'switched_off');
    if (!encode) throw new MiniappError('MINIAPP_UNSUPPORTED', 'this version of Cipherline cannot convert files', 'old_version');
    try {
        return await encode(input, { accept: media, maxBytes: files.max_bytes, ...(files.max_audio_seconds ? { maxAudioSeconds: files.max_audio_seconds } : {}) });
    } catch (e) {
        const code = (e as { code?: string })?.code ?? '';
        const message = (e as Error)?.message?.slice(0, 160);
        if (ENCODE_TOO_LARGE.has(code)) throw new MiniappError('MINIAPP_TOO_LARGE', message || 'file too large');
        if (raw) return asIs(); // not a sound or a picture
        throw new MiniappError('MINIAPP_BAD_REQUEST', message || 'file refused');
    }
}

/** Opened shelf metadata per install, for this session (holds file keys in memory only, like an open chat). */
const opened = new Map<string, Map<string, OpenedFile>>();
/** The sealed meta each opened file came from: a changed `ct` (someone renamed it) means re-open. */
const openedCt = new Map<string, string>();
export function _resetShelfForTests(): void { opened.clear(); }

const publicInfo = (f: OpenedFile) => ({
    id: f.id, name: f.name, labels: f.labels, class: f.class, bytes: f.bytes, ...(f.seconds !== undefined ? { seconds: f.seconds } : {}), uploader: f.uploader, created: f.created,
});

export interface ShelfDeps {
    scope: () => RecordScope;
    serverId: string;
    manifest: MiniappManifest;
    me: InstallMe;
    /** Cipherline's own app (verified): call sound then works in every call. */
    own?: () => boolean;
    /** The platform host's local shelf cache (Electron P3 `shelfGet/shelfPut`); absent = always fetch. */
    cache?: { get(installId: string, fileId: string): Promise<Uint8Array | null>; put(installId: string, fileId: string, sealed: Uint8Array): Promise<void> };
    fetchBytes?: (url: string) => Promise<ArrayBuffer>;
    putBytes?: (url: string, body: Blob) => Promise<void>;
}

export function createShelfHandlers(d: ShelfDeps): Record<string, Handler> {
    const files = d.manifest.files;
    const fetchBytes = d.fetchBytes ?? (async (url) => (await storageFetch(url, 'download failed', { credentials: 'omit', referrerPolicy: 'no-referrer' })).arrayBuffer());
    const putBytes = d.putBytes ?? (async (url, body) => {
        await storageFetch(url, 'upload failed', { method: 'PUT', body, credentials: 'omit', referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/octet-stream' } });
    });

    async function list(): Promise<Map<string, OpenedFile>> {
        const s = d.scope();
        const { files: rows } = await miniappsApi.files(s.token, s.installId);
        const authors = await toAppUserIds(s.token, s.installId, rows.map(r => r.uploader_user_id));
        const map = new Map<string, OpenedFile>();
        const prev = opened.get(s.installId);
        for (const r of rows) {
            const author = authors.get(r.uploader_user_id);
            if (!author) continue;
            const hit = prev?.get(r.file_id);
            if (hit && openedCt.get(`${s.installId}/${r.file_id}`) === r.meta.ct) { map.set(r.file_id, hit); continue; }
            const f = await openRow(s, r, author);
            if (f) { map.set(r.file_id, f); openedCt.set(`${s.installId}/${r.file_id}`, r.meta.ct); }
        }
        opened.set(s.installId, map);
        return map;
    }

    async function openRow(s: RecordScope, r: ShelfRow, author: AppUserId): Promise<OpenedFile | null> {
        // The meta is a record of the install's shared session, client_event_id = the file id (one meta per file).
        const look = () => openRecord({ ...s, sessionId: s.installId }, { seq: 0, author, sealed: { ...r.meta, client_event_id: r.file_id } }, 'file_meta');
        let o = await look();
        // Somebody who has just joined may not have the channel's key yet (a picture in Verification's waiting room, §28.4): ask for it.
        if (!o.ok && o.reason === 'no_key') { await askForAppKey(s.channelId); o = await look(); }
        if (!o.ok || o.signer !== author || !isMeta(o.body)) return null;
        const m = o.body;
        return {
            id: r.file_id, name: m.name.slice(0, 128) || 'file', labels: m.labels.slice(0, 8).map(l => l.slice(0, 64)).filter(Boolean),
            class: r.class, bytes: r.bytes, ...(typeof m.seconds === 'number' ? { seconds: m.seconds } : {}), uploader: author, created: String(r.created_at).slice(0, 40), key: m.key,
            // §32: an unconverted file is only ever bytes to the host, whatever its uploader says it is.
            mime: r.class === 'any' ? RAW_MIME : m.mime,
        };
    }

    async function fileOf(id: string): Promise<OpenedFile> {
        const s = d.scope();
        const f = opened.get(s.installId)?.get(id) ?? (await list()).get(id);
        if (!f) throw new MiniappError('MINIAPP_NOT_FOUND', 'no such file');
        return f;
    }

    async function bytesOf(f: OpenedFile): Promise<ArrayBuffer> {
        const s = d.scope();
        let sealed = await d.cache?.get(s.installId, f.id).catch(() => null) ?? null;
        if (!sealed) {
            const { url } = await miniappsApi.fileBlob(s.token, s.installId, f.id);
            sealed = new Uint8Array(await fetchBytes(url));
            void d.cache?.put(s.installId, f.id, sealed).catch(() => { /* cache is best-effort */ });
        }
        const key = await importKeyFromBase64(f.key);
        const plain = await decryptBlob(new Blob([sealed as BlobPart]), key, null, f.mime);
        return plain.arrayBuffer();
    }

    const callSound = (f: OpenedFile) => ({ key: `${d.scope().installId}/${f.id}`, load: () => bytesOf(f) });
    /** contract §9.3: the manifest's play action when it names one; otherwise SPEAK in the call is enough. */
    const viewer = () => ({ installId: d.scope().installId, appName: d.manifest.name, serverId: d.serverId, own: d.own?.() === true });
    const mayPlay = () => !files?.play_action || d.me.actions.includes(files.play_action);

    /** Rename / relabel: re-seal the file's meta (same key and mime) and replace it. Only the uploader can. */
    async function replaceMeta(id: string, change: { name?: string; labels?: string[] }): Promise<void> {
        const f = await fileOf(id);
        if (f.uploader !== d.me.app_user_id) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'only the person who added it can change it', 'no_action');
        const s = d.scope();
        const meta: FileMeta = {
            name: change.name ?? f.name, labels: change.labels ?? f.labels, mime: f.mime,
            ...(f.seconds !== undefined ? { seconds: f.seconds } : {}), key: f.key,
        };
        const sealed = await sealHere({ ...s, sessionId: s.installId }, 'file_meta', 'file_meta', meta, f.id);
        const { client_event_id: _drop, ...body } = sealed;
        void _drop;
        await miniappsApi.fileMeta(s.token, s.installId, f.id, body);
        opened.get(s.installId)?.set(f.id, { ...f, name: meta.name.slice(0, 128) || 'file', labels: meta.labels });
        openedCt.set(`${s.installId}/${f.id}`, body.ct);
    }

    const handlers: Record<string, Handler> = {
        'files.list': async p => {
            const all = [...(await list()).values()];
            // The board of an open soundboard: in a call these are decoded before anybody presses one.
            if (mayPlay()) callSoundHost()?.board?.(d.scope().installId, all.filter(f => f.class === 'audio').map(callSound));
            const label = typeof p.label === 'string' ? p.label : null;
            // Labels double as folders: "drums" matches "drums" and "drums/kick".
            return all.filter(f => !label || f.labels.some(l => l === label || l.startsWith(`${label}/`))).map(publicInfo);
        },
        'files.get': async p => {
            const f = await fileOf(p.id as string);
            return { mime: f.mime, bytes: await bytesOf(f) };
        },
        'files.upload': async p => {
            if (!files) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'this app has no file shelf', 'no_capability');
            if (files.upload_action && !d.me.actions.includes(files.upload_action)) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'you can\'t add files here', 'no_action');
            const enc = await prepare(p.bytes as ArrayBuffer, files);
            // Belt and braces: the encoder promises this, the host checks it (contract §8.2 step 3).
            if (enc.bytes.byteLength > files.max_bytes) throw new MiniappError('MINIAPP_TOO_LARGE', 'file too large after converting');
            const s = d.scope();
            const key = await generateAesGcmKey();
            const { encryptedBlob } = await encryptBlob(new Blob([enc.bytes as BlobPart], { type: enc.mime }), key, true);
            const slot = await miniappsApi.fileSlot(s.token, s.installId, { class: enc.class, bytes: encryptedBlob.size });
            await putBytes(slot.upload_url, encryptedBlob);
            const meta: FileMeta = {
                name: p.name as string, labels: Array.isArray(p.labels) ? p.labels as string[] : [], mime: enc.mime,
                ...(enc.seconds !== undefined ? { seconds: enc.seconds } : {}), key: await exportKeyToBase64(key),
            };
            const sealed = await sealHere({ ...s, sessionId: s.installId }, 'file_meta', 'file_meta', meta, slot.file_id);
            const { client_event_id: _drop, ...body } = sealed;
            void _drop;
            await miniappsApi.fileMeta(s.token, s.installId, slot.file_id, body);
            const f: OpenedFile = {
                id: slot.file_id, name: meta.name, labels: meta.labels, class: enc.class, bytes: encryptedBlob.size,
                ...(meta.seconds !== undefined ? { seconds: meta.seconds } : {}), uploader: d.me.app_user_id, created: new Date().toISOString(), mime: meta.mime, key: meta.key,
            };
            const map = opened.get(s.installId) ?? new Map<string, OpenedFile>();
            map.set(f.id, f); opened.set(s.installId, map);
            void d.cache?.put(s.installId, f.id, new Uint8Array(await encryptedBlob.arrayBuffer())).catch(() => { /* best-effort */ });
            return publicInfo(f);
        },
        'files.rename': p => replaceMeta(p.id as string, { name: p.name as string }),
        'files.label': p => replaceMeta(p.id as string, { labels: p.labels as string[] }),
        'files.delete': async p => {
            const s = d.scope();
            await miniappsApi.deleteFile(s.token, s.installId, p.id as string);
            opened.get(s.installId)?.delete(p.id as string);
        },
        'call.state': async () => callSoundHost()?.state(viewer()) ?? { in_call: false, can_speak: false },
        'call.playSound': async p => {
            const host = callSoundHost();
            if (!host) throw new MiniappError('MINIAPP_UNSUPPORTED', 'call sound is not available', 'old_version');
            if (!mayPlay()) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'you can\'t play sounds here', 'no_action');
            const f = await fileOf(p.file_id as string);
            if (f.class !== 'audio') throw new MiniappError('MINIAPP_BAD_REQUEST', 'not a sound');
            let why;
            host.use?.(d.scope().installId);
            try { why = await host.play(viewer(), callSound(f), typeof p.volume === 'number' ? p.volume : 1); }
            catch (e) {
                if (e instanceof MiniappError) throw e;
                // LiveKit refusing the sound track (an older server token), a sound that will not decode, or a dropped publish:
                // say so, rather than the bridge's blanket "internal error" (the Soundboard showed that for every one of them).
                const m = String((e as Error)?.message ?? e);
                if (/permission/i.test(m)) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'this call does not allow sounds right now; rejoin the call');
                if (/decode|EncodingError/i.test(m)) throw new MiniappError('MINIAPP_BAD_REQUEST', 'that sound could not be played');
                throw new MiniappError('MINIAPP_INTERNAL', 'the sound could not be sent into the call');
            }
            if (why) throw new MiniappError(why === 'rate_limited' ? 'MINIAPP_RATE_LIMITED' : 'MINIAPP_NOT_ALLOWED', why.replace('_', ' '), why === 'rate_limited' ? 'too_fast' : why);
        },
        'call.stopSound': async () => { callSoundHost()?.stop(d.scope().installId); },
        'call.join': async () => { openCallChoice(d.serverId); },
    };
    return handlers;
}
