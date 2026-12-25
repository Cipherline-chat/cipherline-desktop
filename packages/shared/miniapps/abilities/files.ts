/** §32 Any file, up and down. */
import { OPAQUE_ID_RE } from '../ids';
import { s } from '../schema';
import type { AbilityContract } from './types';

export const FilesLimits = {
    FILES_PICK_MAX: 100,
    FILES_READ_BYTES: 4 * 1024 * 1024,
    /** `max_bytes` of a pick, and the largest file a transfer moves. */
    FILES_HANDLE_BYTES_MAX: 20 * 1024 * 1024 * 1024,
    FILES_PICK_NAME_MAX: 255,
    FILES_SAVE_BYTES: 100 * 1024 * 1024,
    /** `files.saveMany`: files in one question, and their sizes together. Each file is at most `FILES_SAVE_BYTES`. */
    FILES_SAVE_MANY_MAX: 50,
    FILES_SAVE_MANY_BYTES: 500 * 1024 * 1024,
    TRANSFERS_PER_APP: 3,
    TRANSFER_URL_MAX: 2048,
    TRANSFER_HEADERS_MAX: 20,
    TRANSFER_RESPONSE_CHARS: 16 * 1024,
    /** Files one open app may hold at once. */
    FILES_HANDLES_MAX: 500,
    TRANSFER_REDIRECTS: 5,
    /** A transfer with no bytes moving for this long ends. After an upload's last byte the site gets `TRANSFER_REPLY_MS`. */
    TRANSFER_STALL_MS: 30_000,
    TRANSFER_REPLY_MS: 120_000,
    TRANSFER_PROGRESS_MS: 100,
    /** The largest file `chat.shareFile` hands to the chat composer. */
    FILES_SHARE_BYTES: 500 * 1024 * 1024,
} as const;

export const FilesErrors = ['MINIAPP_BAD_HANDLE', 'MINIAPP_SITE_NOT_APPROVED', 'MINIAPP_TRANSFER_FAILED'] as const;

const handle = s.str({ re: OPAQUE_ID_RE });
const transfer = s.str({ re: OPAQUE_ID_RE });
const name = s.str({ min: 1, max: FilesLimits.FILES_PICK_NAME_MAX });
const url = s.str({ min: 9, max: FilesLimits.TRANSFER_URL_MAX, re: /^https:\/\/[^\s]+$/ });
const headerValue = s.str({ max: 1024, re: /^[^\r\n\0]*$/ });
/** Header names an app may not set are refused by the host (cookie, host, origin, x-cipherline-*, ...). */
const headers = s.rec(headerValue, { max: FilesLimits.TRANSFER_HEADERS_MAX, keyRe: /^[A-Za-z0-9-]{1,64}$/ });
export const PickedFileSchema = s.obj({ h: handle, name, size: s.int(0), mime: s.str({ max: 127 }) });
const bytes = s.int(0);
const job = s.str({ re: OPAQUE_ID_RE });
const saveReason = s.str({ oneOf: ['disk_full', 'no_permission', 'write'] });

export const filesContract: AbilityContract = {
    name: 'files',
    capabilities: ['files.pick', 'net.transfer'],
    methods: {
        'files.pick': {
            needs: 'files.pick',
            params: s.obj({
                multiple: s.bool,
                /** Endings (`.zip`) or kinds (`image/png`, `image/*`). */
                accept: s.arr(s.str({ re: /^(\.[A-Za-z0-9]{1,12}|[a-z]+\/[A-Za-z0-9.+*-]{1,80})$/ }), { max: 32 }),
                max_bytes: s.int(1, FilesLimits.FILES_HANDLE_BYTES_MAX),
            }, ['multiple', 'accept', 'max_bytes']),
            /** Empty when the member closed the picker. */
            result: s.obj({ files: s.arr(PickedFileSchema, { max: FilesLimits.FILES_PICK_MAX }) }),
        },
        'files.read': {
            needs: 'files.pick',
            params: s.obj({ h: handle, at: s.int(0), len: s.int(1, FilesLimits.FILES_READ_BYTES) }),
            result: s.obj({ bytes: s.bytes(FilesLimits.FILES_READ_BYTES), eof: s.bool }),
        },
        /** A file the app made itself, of any kind (`ui.saveFile` stays as it was, for the old hosts). Needs no capability. */
        'files.save': {
            params: s.obj({ name, mime: s.str({ max: 127, re: /^[a-z]+\/[A-Za-z0-9.+-]{1,100}$/ }), bytes: s.bytes(FilesLimits.FILES_SAVE_BYTES) }, ['mime']),
            result: s.obj({ saved: s.bool }),
            binaryBytes: FilesLimits.FILES_SAVE_BYTES,
        },
        /**
         * Several files of the app's own with one question (§32.7). Here the app says only names and sizes: the member is
         * asked, then chooses one folder. `job` is null when they said no. Needs no capability.
         */
        'files.saveMany': {
            params: s.obj({ files: s.arr(s.obj({ name, size: s.int(0, FilesLimits.FILES_SAVE_BYTES) }), { min: 1, max: FilesLimits.FILES_SAVE_MANY_MAX }) }),
            result: s.obj({ job: s.any(s.nul, job) }),
        },
        /** The next piece of a file of the job: the files in order, each from its first byte. */
        'files.saveManyPiece': {
            params: s.obj({ job, file: s.int(0, FilesLimits.FILES_SAVE_MANY_MAX - 1), at: s.int(0, FilesLimits.FILES_SAVE_BYTES), bytes: s.bytes(FilesLimits.FILES_READ_BYTES) }),
            result: s.obj({ state: s.str({ oneOf: ['more', 'saved', 'renamed', 'failed', 'canceled'] }), reason: saveReason }, ['reason']),
            binaryBytes: FilesLimits.FILES_READ_BYTES,
        },
        /** Ends the job and says what became of each file. What was not finished counts as canceled. */
        'files.saveManyEnd': {
            params: s.obj({ job }),
            result: s.obj({ files: s.arr(s.obj({ state: s.str({ oneOf: ['saved', 'renamed', 'failed', 'canceled'] }), reason: saveReason }, ['reason']), { max: FilesLimits.FILES_SAVE_MANY_MAX }) }),
        },
        'net.upload': {
            needs: 'net.transfer',
            params: s.obj({
                h: handle, url, method: s.str({ oneOf: ['PUT', 'POST'] }), headers,
                /** POST only: a multipart form; the file goes in the field named `file_field`. */
                form: s.obj({ file_field: s.str({ min: 1, max: 64 }), fields: s.rec(s.str({ max: 2048 }), { max: 20 }) }, ['fields']),
            }, ['headers', 'form']),
            result: s.obj({ transfer }),
        },
        /** The save dialog first; `transfer` is null when the member closed it. */
        'net.download': {
            needs: 'net.transfer',
            params: s.obj({ url, name, headers }, ['headers']),
            result: s.obj({ transfer: s.any(s.nul, transfer) }),
        },
        /** Goes on where a failed transfer stopped, when the site takes ranges. */
        'net.resume': { needs: 'net.transfer', params: s.obj({ transfer }), result: s.empty },
        'net.cancel': { needs: 'net.transfer', params: s.obj({ transfer }), result: s.empty },
        /** A picked file as an ordinary encrypted attachment, through Cipherline's share window. */
        'chat.shareFile': { needs: 'files.pick', params: s.obj({ h: handle }), result: s.empty },
    },
    events: {
        /** Files the member dropped on the app. */
        'files.dropped': s.obj({ files: s.arr(PickedFileSchema, { min: 1, max: FilesLimits.FILES_PICK_MAX }) }),
        'transfer.progress': s.obj({
            transfer,
            state: s.str({ oneOf: ['running', 'done', 'failed', 'canceled'] }),
            done: bytes,
            total: s.any(s.nul, bytes),
            /** `done` or `failed`: what the site answered. */
            status: s.int(100, 599),
            body: s.str({ max: FilesLimits.TRANSFER_RESPONSE_CHARS }),
            resumable: s.bool,
        }, ['status', 'body', 'resumable']),
    },
    eventNeeds: { 'files.dropped': 'files.pick' },
    press: ['files.pick', 'files.save', 'files.saveMany', 'net.upload', 'net.download', 'chat.shareFile'],
    person: ['files.pick', 'files.save', 'files.saveMany', 'files.saveManyPiece', 'files.saveManyEnd', 'net.download', 'chat.shareFile'],
    features: ['files.pick', 'files.save', 'files.saveMany', 'net.transfer', 'chat.shareFile', 'files.any'],
};

// Control characters, invisible marks and the ones that turn writing around ("gpj.exe" read backwards).
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const HIDDEN_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const DEVICE_RE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i;
const NAME_CHARS = 200;

/**
 * The name a host offers in a save dialog for any kind of file (§32): only the last part of a path, no control or
 * direction characters, no name a system keeps for itself. Every ending stays, so `photo.jpg.exe` reads as what it is.
 */
export function cleanSaveName(wish: string): string {
    let name = wish.normalize('NFC').replace(HIDDEN_RE, '').split(/[\\/]+/).filter((p) => p && p !== '.' && p !== '..').pop() ?? '';
    name = name.replace(/[:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '');
    const chars = [...name];
    if (chars.length > NAME_CHARS) {
        const ext = /\.[^.]{1,16}$/.exec(name)?.[0] ?? '';
        name = chars.slice(0, NAME_CHARS - [...ext].length).join('').replace(/[.\s]+$/, '') + ext;
    }
    if (!name) return 'file';
    return DEVICE_RE.test(name.split('.')[0].trim()) ? `file ${name}` : name;
}

const APP_HEADERS = new Set(['accept', 'accept-language', 'authorization', 'content-disposition', 'content-md5', 'content-type', 'if-match', 'if-none-match']);
/** The headers an app may put on its own transfer: a short list, and `x-` names that claim nothing about who is calling. */
export function appHeaderAllowed(name: string): boolean {
    const n = name.toLowerCase();
    return APP_HEADERS.has(n) || (n.startsWith('x-') && !/^x-(cipherline|cl-|forwarded|real-ip|client-ip|http-method|original-)/.test(n));
}

/** File systems count a name in bytes (255); room is left for " (999)". */
const NAME_BYTES = 240;
const utf8 = (v: string): number => new TextEncoder().encode(v).length;
const splitName = (name: string): [string, string] => {
    const ext = /\.[^.]{1,16}$/.exec(name)?.[0] ?? '';
    return ext && ext.length < name.length ? [name.slice(0, -ext.length), ext] : [name, ''];
};

/** `name (2).pdf`. Below 2 it is the name itself. */
export function numberedSaveName(name: string, n: number): string {
    if (n < 2) return name;
    const [stem, ext] = splitName(name);
    return `${stem} (${n})${ext}`;
}

/** The same name on a disk that ignores case (Windows, macOS). */
export const foldSaveName = (name: string): string => name.normalize('NFC').toLowerCase();

/** The cleaned names of one `files.saveMany`; two that would be one file on disk get different ones (§32.7). */
export function planSaveNames(wishes: readonly string[]): string[] {
    const clean = wishes.map((w) => {
        const [stem, ext] = splitName(cleanSaveName(w));
        const chars = [...stem];
        while (chars.length && utf8(chars.join('') + ext) > NAME_BYTES) chars.pop();
        return chars.join('').replace(/[.\s]+$/, '') + ext || 'file';
    });
    const all = new Set(clean.map(foldSaveName));
    const taken = new Set<string>();
    return clean.map((name) => {
        let out = name;
        // A number must not take a name another file of the list arrived with.
        for (let n = 2; taken.has(foldSaveName(out)) || (out !== name && all.has(foldSaveName(out))); n++) out = numberedSaveName(name, n);
        taken.add(foldSaveName(out));
        return out;
    });
}
