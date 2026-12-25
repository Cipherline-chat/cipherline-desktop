/**
 * The files a member handed to an open app (contract §32). The app and the renderer only ever hold the handle; the path
 * stays here. A handle belongs to one frame of one window and dies with it.
 */
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { Miniapps } from '@cipherline/shared';
import { MiniappHostError } from '../errors';

const LIMITS = Miniapps.FilesLimits;

export interface FileHandleRec { h: string; path: string; name: string; size: number; mtimeMs: number; mime: string }
export interface PickedInfo { h: string; name: string; size: number; mime: string }

const MIMES: Record<string, string> = {
    '7z': 'application/x-7z-compressed', aac: 'audio/aac', avi: 'video/x-msvideo', bmp: 'image/bmp', csv: 'text/csv', doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', flac: 'audio/flac', gif: 'image/gif', gz: 'application/gzip',
    ics: 'text/calendar', ini: 'text/plain', jpeg: 'image/jpeg', jpg: 'image/jpeg', json: 'application/json', log: 'text/plain', m4a: 'audio/mp4',
    md: 'text/markdown', mkv: 'video/x-matroska', mov: 'video/quicktime', mp3: 'audio/mpeg', mp4: 'video/mp4', ogg: 'audio/ogg', pdf: 'application/pdf',
    png: 'image/png', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', rar: 'application/vnd.rar',
    svg: 'image/svg+xml', tar: 'application/x-tar', txt: 'text/plain', wav: 'audio/wav', webm: 'video/webm', webp: 'image/webp',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xml: 'application/xml', yaml: 'text/yaml', yml: 'text/yaml', zip: 'application/zip',
};

const extOf = (name: string): string => path.extname(name).slice(1).toLowerCase();
/** By the ending only: the host never reads a file to guess. */
export const mimeOf = (name: string): string => MIMES[extOf(name)] ?? 'application/octet-stream';

/** `accept`: endings (`.zip`) and kinds (`image/png`, `image/*`). Empty = everything. */
export function accepts(accept: readonly string[] | undefined, name: string): boolean {
    if (!accept?.length) return true;
    const mime = mimeOf(name);
    return accept.some((a) => a.startsWith('.') ? name.toLowerCase().endsWith(a.toLowerCase())
        : a.endsWith('/*') ? mime.startsWith(a.slice(0, -1)) : mime === a);
}

/** The endings to offer in the system's picker; empty = no filter (a kind we have no ending for must not hide files). */
export function dialogExtensions(accept: readonly string[] | undefined): string[] {
    const out = new Set<string>();
    for (const a of accept ?? []) {
        if (a.startsWith('.')) { out.add(a.slice(1).toLowerCase()); continue; }
        const found = Object.entries(MIMES).filter(([, m]) => (a.endsWith('/*') ? m.startsWith(a.slice(0, -1)) : m === a)).map(([e]) => e);
        if (!found.length) return [];
        found.forEach((e) => out.add(e));
    }
    return [...out];
}

export class HandleStore {
    private readonly byOwner = new Map<string, Map<string, FileHandleRec>>();

    /** Takes real, ordinary files only (no folders, no devices). `too_large` = at least one was bigger than asked for. */
    async add(owner: string, paths: readonly string[], opts: { accept?: readonly string[]; maxBytes?: number; multiple?: boolean } = {}): Promise<{ files: PickedInfo[]; tooLarge: boolean }> {
        const max = Math.min(opts.maxBytes ?? LIMITS.FILES_HANDLE_BYTES_MAX, LIMITS.FILES_HANDLE_BYTES_MAX);
        const files: PickedInfo[] = [];
        let tooLarge = false;
        for (const p of paths.slice(0, opts.multiple === false ? 1 : LIMITS.FILES_PICK_MAX)) {
            if (typeof p !== 'string' || !path.isAbsolute(p)) continue;
            const name = path.basename(p).slice(0, LIMITS.FILES_PICK_NAME_MAX);
            if (!accepts(opts.accept, name)) continue;
            const st = await fsp.stat(p).catch(() => null);
            if (!st?.isFile()) continue;
            if (st.size > max) { tooLarge = true; continue; }
            const map = this.byOwner.get(owner) ?? new Map<string, FileHandleRec>();
            this.byOwner.set(owner, map);
            if (map.size >= LIMITS.FILES_HANDLES_MAX) throw new MiniappHostError('MINIAPP_TOO_LARGE', 'too many files are open in this app');
            const rec: FileHandleRec = { h: `f-${randomBytes(12).toString('hex')}`, path: p, name, size: st.size, mtimeMs: st.mtimeMs, mime: mimeOf(name) };
            map.set(rec.h, rec);
            files.push({ h: rec.h, name, size: rec.size, mime: rec.mime });
        }
        return { files, tooLarge };
    }

    get(owner: string, h: string): FileHandleRec {
        const rec = this.byOwner.get(owner)?.get(h);
        if (!rec) throw new MiniappHostError('MINIAPP_BAD_HANDLE', 'that file is no longer open');
        return rec;
    }

    async read(owner: string, h: string, at: number, len: number): Promise<{ bytes: ArrayBuffer; eof: boolean }> {
        const rec = this.get(owner, h);
        if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(len) || len < 1 || len > LIMITS.FILES_READ_BYTES) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'at or len');
        const want = Math.max(0, Math.min(len, rec.size - at));
        const buf = new Uint8Array(want);
        let got = 0;
        if (want) {
            const fd = await fsp.open(rec.path, 'r').catch(() => { throw new MiniappHostError('MINIAPP_BAD_HANDLE', 'that file can no longer be read'); });
            try {
                while (got < want) {
                    const r = await fd.read(buf, got, want - got, at + got);
                    if (!r.bytesRead) break;
                    got += r.bytesRead;
                }
            } finally { await fd.close(); }
        }
        return { bytes: buf.buffer.slice(0, got), eof: at + got >= rec.size || got < want };
    }

    release(owner: string): void { this.byOwner.delete(owner); }
    releasePrefix(prefix: string): void { for (const k of [...this.byOwner.keys()]) if (k.startsWith(prefix)) this.byOwner.delete(k); }
    count(owner: string): number { return this.byOwner.get(owner)?.size ?? 0; }
}
