/**
 * The renderer host's side of the private inbox (contract §16.3 to §16.6). Keys, signatures and seals are the platform
 * host's (`host.inbox`, Electron main / the Next process); this side fetches, asks the member on a sheet drawn outside
 * the frame, and decides what the app is told. Two rules hold here: a key leaves this device only after the member
 * confirmed a sheet naming every person (or in a removal, which can only take devices away), and an answer is sealed
 * to exactly the reader list that sheet showed.
 */
import { Miniapps } from '@cipherline/shared';
import { status as directoryStatus } from '../../utils/deviceDirectory';
import { MiniappError, type AppUserId, type HostEventName, type MiniappManifest } from '../contract';
import type { Handler } from '../bridge/router';
import type { InstallMe } from '../api';
import { dataApi, type Authors, type Candidate, type DataApi, type KeyShare, type ServerItem, type SignedCertRow } from '../dataApi';
import { MiniappHostCallError } from '../host';
import { encodeImage } from '../encode/image';
import { sniff } from '../encode/sniff';
import { EncodeError } from '../encode/errors';
import type { InboxSheet, SheetAnswer, SheetPerson } from '../inbox/sheetState';
import { authorKeyOk, miniappsIdentity, rememberSelf, toAppUserIds, type RecordScope } from './records';
import { mapped } from './dataErrors';
import { storageFetch } from './apiErrors';

const FILE_INPUT_BYTES = 10 * 1024 * 1024;
const REMOVAL_CHECK_MS = 60_000;
const ITEMS_KEPT = 500;

/** What the platform host's `verify` answers about a reader list it checked from the first certificate. */
export interface VerifiedList {
    n: number; hash: string; g: number; code: string; kind: string; t: number; by: { u: string; dv: string };
    readers: Array<{ u: string; d: Array<{ id: string; ik: string }> }>;
    listed: boolean; has_key: boolean; have: number[]; resets: number[];
    confirmed: { n: number; hash: string; readers: Array<{ u: string; d: string[] }> } | null;
}
type Verified = VerifiedList | { n: 0 };
const exists = (v: Verified): v is VerifiedList => v.n > 0;

export interface InboxPush { box: string | null; ids: string[]; what: 'new' | 'status' | 'deleted' | 'config' | 'readers' }

export interface InboxDeps {
    scope: () => RecordScope;
    manifest: MiniappManifest;
    me: InstallMe;
    memberName: (userId: string) => string | null;
    sheet: (s: InboxSheet) => Promise<SheetAnswer>;
    newId: () => string;
    /** One of Cipherline's own apps, checked against the store keys: pressing Send in it sends (contract §16.5). Absent = no. */
    firstParty?: () => boolean;
    /** The server's clock, for a form's opening and closing times. */
    serverNow: () => number;
    api?: DataApi;
    encode?: typeof encodeImage;
    fetchBytes?: (url: string) => Promise<ArrayBuffer>;
    putBytes?: (url: string, body: Uint8Array) => Promise<void>;
}

/** A file name fit to show and to save under: no paths, no control characters, and the extension of what it now is. */
export function cleanFileName(name: unknown, ext: string): string {
    const base = String(name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').split(/[\\/]/).pop()!.trim();
    const stem = base.replace(/\.[A-Za-z0-9]{1,8}$/, '').replace(/^\.+/, '').slice(0, 80) || 'file';
    return `${stem}.${ext}`;
}

export function createInbox(d: InboxDeps): { handlers: Record<string, Handler>; onPush: (p: InboxPush) => Array<[HostEventName, unknown]> } {
    const api = d.api ?? dataApi;
    const encode = d.encode ?? encodeImage;
    const decl = d.manifest.inbox;
    const fetchBytes = d.fetchBytes ?? (async (url: string) => (await storageFetch(url, 'download failed', { credentials: 'omit', referrerPolicy: 'no-referrer' })).arrayBuffer());
    const putBytes = d.putBytes ?? (async (url: string, body: Uint8Array) => {
        await storageFetch(url, 'upload failed', { method: 'PUT', body: body as BodyInit, credentials: 'omit', referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/octet-stream' } });
    });

    const canRead = () => !!decl && d.me.actions.includes(decl.read_action);
    const canManage = () => !!decl && d.me.actions.includes(decl.manage_action);
    const me = () => {
        const id = miniappsIdentity();
        if (!id) throw new MiniappError('MINIAPP_INTERNAL', 'not signed in');
        return id;
    };
    const supported = () => !!d.scope().host.inbox;
    const op = <T>(name: string, args: Record<string, unknown>): Promise<T> => {
        const s = d.scope();
        if (!s.host.inbox) throw new MiniappError('MINIAPP_UNSUPPORTED', 'this version of Cipherline can not do private forms', 'old_version');
        const id = me();
        return s.host.inbox<T>(name, { channel_id: s.channelId, install_id: s.installId, me: { user_id: id.userId, device_id: id.deviceId }, ...args });
    };

    const knownBoxes = new Set<string>();
    const sent = new Map<string, { id: string; created: number }>();
    const attached = new Map<string, { box: string; name: string }>();
    const items = new Map<string, ServerItem>();
    let chain: SignedCertRow[] = [];
    let sharesAsked = '';
    let removalAsked = { hash: '', at: 0 };

    const certArgs = () => chain.map((c) => ({ cert: c.cert, sig: c.sig }));
    const isBroken = (e: unknown) => e instanceof MiniappHostCallError && e.code === 'MINIAPP_INBOX_CHAIN';

    /** The whole list from the server (it only ever grows), checked by the platform host against what it remembers. */
    async function verified(): Promise<Verified> {
        const s = d.scope();
        let r = await api.certs(s.token, s.installId, chain.length);
        if (r.latest_n < chain.length) { chain = []; r = await api.certs(s.token, s.installId, 0); }
        chain = [...chain, ...r.certs];
        while (r.certs.length && chain.length < r.latest_n) {
            r = await api.certs(s.token, s.installId, chain.length);
            chain = [...chain, ...r.certs];
        }
        try { return await op<Verified>('verify', { certs: certArgs() }); } catch (e) {
            if (isBroken(e)) chain = [];
            throw e;
        }
    }

    /** `verified`, with the member offered to forget what this device remembered when the list does not check out. */
    async function verifiedAsked(): Promise<Verified> {
        try { return await verified(); } catch (e) {
            if (!isBroken(e)) throw e;
            const a = await d.sheet({ kind: 'broken', app: d.manifest.name });
            if (!a.ok) throw new MiniappError('MINIAPP_CANCELLED', 'cancelled');
            await op('forget', {});
            return verified();
        }
    }

    /** Take the key another reader sent to this device, if it is listed and still lacks one. */
    async function ensureKeys(v: Verified): Promise<Verified> {
        if (!exists(v) || !v.listed || (v.has_key && v.have.length >= v.g) || sharesAsked === v.hash) return v;
        const s = d.scope();
        const { shares } = await api.shares(s.token, s.installId, me().deviceId);
        if (v.has_key) sharesAsked = v.hash;
        if (!shares.length) return v;
        await op('takeShares', { certs: certArgs(), shares });
        return op<Verified>('verify', { certs: certArgs() });
    }

    // A reader with no device (a bot, or somebody who never finished signing in) makes the whole list refused.
    const readersFrom = (users: Candidate[]) => users.filter((u) => u.devices.length).map((u) => ({
        u: u.user_id,
        d: u.devices.map((x) => ({ id: x.device_id, ik: x.identity_key, spk: { public: x.signed_prekey.public, signature: x.signed_prekey.signature } })),
    }));
    const deviceCount = (rs: Array<{ d: unknown[] }>) => rs.reduce((n, r) => n + r.d.length, 0);

    async function writeCert(kind: 'genesis' | 'change' | 'reset', args: Record<string, unknown>): Promise<void> {
        const made = await op<{ cert: string; sig: string; shares: KeyShare[] }>('makeCert', { certs: certArgs(), kind, ...args });
        const s = d.scope();
        await api.writeCert(s.token, s.installId, { device_id: me().deviceId, cert: made.cert, sig: made.sig, shares: made.shares });
        sharesAsked = '';
    }

    /**
     * Somebody on the list is no longer allowed, or one of their devices is gone or has another identity key: a reader
     * device makes a new key without them, with no click (contract §16.4). It can only ever take devices away.
     */
    async function removeGone(v: Verified): Promise<Verified> {
        if (!exists(v) || !v.listed || !v.has_key || !canRead()) return v;
        if (removalAsked.hash === v.hash && Date.now() - removalAsked.at < REMOVAL_CHECK_MS) return v;
        removalAsked = { hash: v.hash, at: Date.now() };
        const s = d.scope();
        const id = me();
        try {
            const { users } = await api.candidates(s.token, s.installId);
            const now = new Map(readersFrom(users).map((r) => [r.u, new Map(r.d.map((x) => [x.id, x]))]));
            const kept = v.readers
                .map((r) => ({ u: r.u, d: r.d.flatMap((x) => { const n = now.get(r.u)?.get(x.id); return n && n.ik === x.ik ? [n] : []; }) }))
                .filter((r) => r.d.length);
            if (deviceCount(kept) >= deviceCount(v.readers)) return v;
            if (!kept.some((r) => r.u === id.userId && r.d.some((x) => x.id === id.deviceId))) return v;
            await writeCert('change', { mode: 'removal', readers: kept });
        } catch { return v; /* somebody else wrote first, or we are offline: the next look tries again */ }
        return verified();
    }

    async function readyForMe(): Promise<Verified> {
        const v = await verified();
        return canRead() ? removeGone(await ensureKeys(v)) : v;
    }
    /** Keys in hand and anybody gone taken off the list, before answers are read. What can not be opened reads as closed. */
    async function lookAsReader(): Promise<void> {
        if (!supported()) return;
        try { await readyForMe(); } catch { /* read with what this device already has */ }
    }

    // ── the sheets ──

    async function person(userId: string, devices: Array<{ id: string; ik: string }>, isNew: boolean): Promise<SheetPerson> {
        const ok = await Promise.all(devices.map((x) => authorKeyOk(d.scope().token, userId, x.id, x.ik)));
        return { name: d.memberName(userId) ?? '', devices: devices.length, isNew, warn: ok.includes(false) };
    }

    async function sendSheet(v: VerifiedList, body: unknown, labels: Miniapps.InboxLabels | undefined, files: string[]): Promise<InboxSheet> {
        const before = v.confirmed;
        const knew = (r: VerifiedList['readers'][number]) => !!before?.readers.some((c) => c.u === r.u && r.d.every((x) => c.d.includes(x.id)));
        return {
            kind: 'send', app: d.manifest.name, code: v.code, first: !before,
            reset: v.resets.some((n) => n > (before?.n ?? 0)),
            readers: await Promise.all(v.readers.map((r) => person(r.u, r.d, !!before && !knew(r)))),
            ...Miniapps.describeAnswer(body, labels),
            files,
        };
    }

    /**
     * The one thing in the send sheet that must be seen even where Send sends: the answers' key was reset, or a listed key is
     * not the one this device knows. '' = nothing to warn about. Said yes to once, the same warning stays quiet.
     */
    function warningOf(v: VerifiedList, sheet: Extract<InboxSheet, { kind: 'send' }>): string {
        const reset = sheet.reset ? Math.max(...v.resets) : 0;
        const odd = v.readers.filter((_, i) => sheet.readers[i]?.warn).map((r) => `${r.u}/${r.d.map((x) => `${x.id}.${x.ik}`).join(',')}`).sort();
        return reset || odd.length ? JSON.stringify([reset, odd]) : '';
    }
    const ackKey = () => `miniapp-inbox-warned:${me().userId}:${d.scope().installId}`;
    const acked = () => { try { return localStorage.getItem(ackKey()) ?? ''; } catch { return ''; } };
    const ack = (w: string) => { try { localStorage.setItem(ackKey(), w); } catch { /* it is shown again next time */ } };

    /** Ask on the host's own sheet, unless this is Cipherline's own app and there is nothing the member has to see. */
    async function confirmSend(v: VerifiedList, body: unknown, labels: Miniapps.InboxLabels | undefined, files: string[]): Promise<void> {
        const sheet = await sendSheet(v, body, labels, files) as Extract<InboxSheet, { kind: 'send' }>;
        const warning = warningOf(v, sheet);
        if (d.firstParty?.() && (!warning || warning === acked())) return;
        const answer = await d.sheet(sheet);
        if (!answer.ok) throw new MiniappError('MINIAPP_CANCELLED', 'cancelled');
        if (warning) ack(warning);
    }

    // ── answers ──

    const keep = (list: ServerItem[]) => {
        for (const i of list) { items.delete(i.id); items.set(i.id, i); }
        while (items.size > ITEMS_KEPT) items.delete(items.keys().next().value as string);
    };

    async function openItems(list: ServerItem[], authors: Authors, mineOnly: boolean) {
        const s = d.scope();
        keep(list);
        if (!list.length) return [];
        for (const [userId, a] of Object.entries(authors)) rememberSelf(s.installId, userId, a.app_user_id);
        const ids = await toAppUserIds(s.token, s.installId, list.flatMap((i) => [i.author_user_id, ...(i.reason ? [i.reason.by_user_id] : [])]));
        if (canRead() && list.some((i) => i.author_user_id !== me().userId)) await lookAsReader();
        const keyOf = (userId: string, deviceId: string) => authors[userId]?.devices?.[deviceId];
        const { items: opened } = await op<{ items: Array<{ id: string; body: unknown; files: Array<{ id: string; name: string; mime: string; size: number }>; a: string | null; signed: boolean }> }>(
            'open', { items: list.map((i) => ({ ...i, author_ik: keyOf(i.author_user_id, i.author_device_id) })) });
        const out = [];
        for (const i of list) {
            const o = opened.find((x) => x.id === i.id);
            const body = o ? o.body : null;
            const claimed = (ids.get(i.author_user_id) ?? authors[i.author_user_id]?.app_user_id ?? '') as AppUserId;
            const ik = keyOf(i.author_user_id, i.author_device_id);
            // What this device knew BEFORE looking again is what "never seen for this person" means.
            const known = ik ? directoryStatus(i.author_user_id, ik, i.author_device_id) : 'unknown';
            const verifiedAuthor = !!o?.signed && !!ik && body !== null && o.a === claimed && await authorKeyOk(s.token, i.author_user_id, i.author_device_id, ik);
            let reason: string | null = null;
            if (i.reason && body !== null) {
                const byIk = keyOf(i.reason.by_user_id, i.reason.by_device_id);
                if (byIk && await authorKeyOk(s.token, i.reason.by_user_id, i.reason.by_device_id, byIk)) {
                    reason = (await op<{ reason: string | null }>('openReason', { item: i, rev: i.rev, reason: i.reason, by_ik: byIk })).reason;
                }
            }
            const mine = {
                id: i.id, box: i.box, status: i.status, created: i.created, updated: i.updated, rev: i.rev, reason, body,
                files: body === null ? [] : (o?.files ?? []).filter((f) => i.files.some((x) => x.file_id === f.id))
                    .map((f) => ({ file_id: f.id, name: cleanFileName(f.name, 'webp'), mime: 'image/webp', bytes: f.size })),
            };
            out.push(mineOnly ? mine : { ...mine, author: verifiedAuthor ? claimed : null, claimed_author: claimed, verified: verifiedAuthor, unfamiliar: known !== 'match' });
        }
        return out;
    }

    async function page(p: Record<string, unknown>, mine: boolean) {
        const s = d.scope();
        if (p.box) knownBoxes.add(p.box as string);
        const r = await api.submissions(s.token, s.installId, {
            box: p.box as string | undefined, status: p.status as string | undefined, before: p.before as string | undefined, limit: p.limit as number | undefined, mine,
        });
        if (!mine && !r.items.length && canRead()) await lookAsReader();
        return { items: await openItems(r.items, r.authors, mine), next: r.next };
    }

    const handlers: Record<string, Handler> = mapped({
        'inbox.info': async (p: Record<string, unknown>) => {
            const s = d.scope();
            const box = p.box as string;
            knownBoxes.add(box);
            const b = await api.box(s.token, s.installId, box);
            let v: Verified = { n: 0 };
            if (supported() && !b.unavailable && b.latest_n > 0) {
                // A list that does not check out still counts as set up: sending then shows the sheet that says why.
                try { v = await readyForMe(); } catch (e) { if (!isBroken(e)) throw e; }
            }
            const ready = supported() && b.latest_n > 0;
            const now = d.serverNow();
            const why = !supported() || b.unavailable ? 'not_available' : !ready ? 'not_ready' : !b.open ? 'closed' : b.opens_at && now < b.opens_at ? 'not_yet'
                : b.closes_at && now >= b.closes_at ? 'over' : !b.may_submit_action ? 'action' : b.full ? 'full'
                : b.per_member && b.mine >= b.per_member ? 'limit' : undefined;
            const opensHere = canRead() && exists(v) && v.listed && v.has_key;
            // Somebody may read answers who could not when this member last sent one: the app says so beside its Send button.
            const last = exists(v) ? v.confirmed : null;
            const newReader = !!last && exists(v) && v.readers.some((r) => !last.readers.some((c) => c.u === r.u && r.d.every((x) => c.d.includes(x.id))));
            return {
                ready, open: b.open, ...(b.opens_at ? { opens_at: b.opens_at } : {}), ...(b.closes_at ? { closes_at: b.closes_at } : {}),
                per_member: b.per_member, per_member_counts: b.per_member_counts, ...(b.max_total ? { max_total: b.max_total } : {}),
                mine: b.mine, ...(canRead() && b.total !== null ? { total: b.total } : {}),
                can_read: canRead(), can_manage: canManage(), may_submit: !why, ...(why ? { why_not: why } : {}),
                can_open_here: opensHere, needs_access: supported() && !b.unavailable && canRead() && !opensHere,
                ...(newReader ? { new_reader: true } : {}),
            };
        },
        'inbox.configure': async (p: Record<string, unknown>) => {
            const s = d.scope();
            const { box, ...cfg } = p;
            knownBoxes.add(box as string);
            await api.setBox(s.token, s.installId, box as string, cfg);
        },
        'inbox.access': async () => {
            if (!supported()) throw new MiniappError('MINIAPP_UNSUPPORTED', 'this version of Cipherline can not do private forms', 'old_version');
            if (!canRead()) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'you can not read this form', 'no_action');
            const s = d.scope();
            const id = me();
            const v = await ensureKeys(await verifiedAsked());
            const { users } = await api.candidates(s.token, s.installId);
            const readers = readersFrom(users);
            const listed = exists(v) ? v.readers : [];
            const has = (u: string, x: { id: string; ik: string }) => !!listed.find((r) => r.u === u)?.d.some((y) => y.id === x.id && y.ik === x.ik);
            const rows = await Promise.all(readers.map((r) => person(r.u, r.d, exists(v) && r.d.some((x) => !has(r.u, x)))));
            const removed = listed.filter((r) => r.d.some((x) => !readers.find((c) => c.u === r.u)?.d.some((y) => y.id === x.id && y.ik === x.ik)))
                .map((r) => d.memberName(r.u) ?? '');
            const confirm = async (sheet: Extract<InboxSheet, { kind: 'access' }>) => {
                const a = await d.sheet(sheet);
                if (!a.ok) throw new MiniappError('MINIAPP_CANCELLED', 'cancelled');
                return a;
            };
            const base = { kind: 'access' as const, app: d.manifest.name, readers: rows, removed };
            const onList = readers.some((r) => r.u === id.userId && r.d.some((x) => x.id === id.deviceId));

            if (!exists(v)) {
                if (!canManage() || !onList) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'somebody who manages this form sets it up first', 'no_action');
                await confirm({ ...base, setup: true, locked: false, canReset: false });
                await writeCert('genesis', { readers });
                return { ready: true, changed: true };
            }
            if (!v.listed || !v.has_key) {
                // Only somebody who manages the form can start over, and only by choosing to.
                const a = await confirm({ ...base, setup: false, locked: true, canReset: canManage() && onList });
                if (!a.reset || !canManage()) return { ready: true, changed: false };
                await writeCert('reset', { readers });
                return { ready: true, changed: true };
            }
            const adding = readers.some((r) => r.d.some((x) => !has(r.u, x)));
            if (!adding && !removed.length) return { ready: true, changed: false };
            const a = await confirm({ ...base, setup: false, locked: false, canReset: false });
            await writeCert('change', { readers, new_key: removed.length > 0, history: a.history !== false });
            return { ready: true, changed: true };
        },
        'inbox.attach': async (p: Record<string, unknown>) => {
            if (!decl?.max_files) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'this app takes no files', 'no_capability');
            if (!supported()) throw new MiniappError('MINIAPP_UNSUPPORTED', 'this version of Cipherline can not do private forms', 'old_version');
            const input = p.bytes as ArrayBuffer;
            if (input.byteLength > FILE_INPUT_BYTES) throw new MiniappError('MINIAPP_TOO_LARGE', 'files are limited to 10 MB');
            const kind = sniff(input);
            if (kind.kind !== 'image') throw new MiniappError('MINIAPP_BAD_REQUEST', 'only pictures can be attached');
            let image: Uint8Array;
            try { image = (await encode(input, kind.mime)).bytes; } catch (e) {
                if (e instanceof EncodeError) throw new MiniappError(e.code === 'input_too_big' ? 'MINIAPP_TOO_LARGE' : 'MINIAPP_BAD_REQUEST', 'the picture could not be read');
                throw e;
            }
            const s = d.scope();
            const box = p.box as string;
            const name = cleanFileName(p.name, 'webp');
            const slot = await api.fileSlot(s.token, s.installId, { box, author_device_id: me().deviceId, bytes: image.byteLength + 16 });
            const { sealed } = await op<{ sealed: Uint8Array }>('sealFile', { box, file_id: slot.file_id, bytes: image, name, mime: 'image/webp' });
            await putBytes(slot.upload_url, sealed);
            attached.set(slot.file_id, { box, name });
            return { file_id: slot.file_id };
        },
        'inbox.submit': async (p: Record<string, unknown>) => {
            if (!supported()) throw new MiniappError('MINIAPP_UNSUPPORTED', 'this version of Cipherline can not do private forms', 'old_version');
            const s = d.scope();
            const box = p.box as string;
            const clientId = p.client_id as string;
            knownBoxes.add(box);
            const already = sent.get(clientId);
            if (already) return already;
            const fileIds = (p.files as string[] | undefined) ?? [];
            const names = fileIds.map((f) => {
                const a = attached.get(f);
                if (!a || a.box !== box) throw new MiniappError('MINIAPP_BAD_REQUEST', 'attach the file to this form first');
                return a.name;
            });
            const b = await api.box(s.token, s.installId, box);
            if (b.unavailable) throw new MiniappError('MINIAPP_UNSUPPORTED', 'apps Cipherline has not reviewed cannot collect forms', 'not_reviewed');
            if (!b.latest_n) throw new MiniappError('MINIAPP_INBOX_NOT_READY', 'nobody has set the form up yet');
            const now = d.serverNow();
            if (!b.open || (b.opens_at && now < b.opens_at) || (b.closes_at && now >= b.closes_at)) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'the form is not open', 'closed');
            if (!b.may_submit_action) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'you can not answer this form', 'no_action');
            // The server decides limits (it also recognises a repeat of an answer it already took).
            for (let attempt = 0; ; attempt++) {
                const v = await verifiedAsked();
                if (!exists(v)) throw new MiniappError('MINIAPP_INBOX_NOT_READY', 'nobody has set the form up yet');
                await confirmSend(v, p.body, p.labels as Miniapps.InboxLabels | undefined, names);
                const submissionId = d.newId();
                const sealed = await op<{ g: number; cert_hash: string; t: number; nonce: string; ct: string; wrapped: string; sig: string }>('seal', {
                    certs: certArgs(), cert_hash: v.hash, box, submission_id: submissionId, body: p.body, file_ids: fileIds, a: d.me.app_user_id,
                });
                try {
                    const r = await api.submit(s.token, s.installId, {
                        submission_id: submissionId, box, client_id: clientId, author_device_id: me().deviceId, ...sealed, ...(fileIds.length ? { files: fileIds } : {}),
                    });
                    const out = { id: r.id, created: r.created };
                    sent.set(clientId, out);
                    return out;
                } catch (e) {
                    // The list changed between the check and the send: check the new one (and show it, where a sheet is due).
                    if ((e as { code?: string })?.code !== 'MINIAPP_INBOX_KEY_CHANGED' || attempt) throw e;
                }
            }
        },
        'inbox.mine': (p: Record<string, unknown>) => page(p, true),
        'inbox.list': (p: Record<string, unknown>) => page(p, false),
        'inbox.get': async (p: Record<string, unknown>) => {
            const s = d.scope();
            const r = await api.submission(s.token, s.installId, p.id as string);
            return (await openItems([r.item], r.authors, false))[0];
        },
        'inbox.counts': async (p: Record<string, unknown>) => {
            const s = d.scope();
            return { counts: (await api.counts(s.token, s.installId, p.boxes as string[])).counts };
        },
        'inbox.file': async (p: Record<string, unknown>) => {
            const s = d.scope();
            const r = await api.submission(s.token, s.installId, p.id as string);
            await openItems([r.item], r.authors, false);
            const { url } = await api.fileUrl(s.token, s.installId, r.item.id, p.file_id as string);
            const sealed = new Uint8Array(await fetchBytes(url));
            const f = await op<{ bytes: Uint8Array; name: string }>('openFile', { submission_id: r.item.id, file_id: p.file_id, sealed });
            // The server could not look inside, so what is inside is checked again here before the app gets it.
            const clear = new Uint8Array(f.bytes).slice().buffer;
            const kind = sniff(clear);
            if (kind.kind !== 'image') throw new MiniappError('MINIAPP_BAD_REQUEST', 'that file is not a picture');
            const image = await encode(clear, kind.mime);
            return { name: cleanFileName(f.name, 'webp'), mime: 'image/webp', bytes: image.bytes.slice().buffer };
        },
        'inbox.setStatus': async (p: Record<string, unknown>) => {
            const s = d.scope();
            const ids = p.ids as string[];
            const status = p.status as string;
            const reason = p.reason as string | undefined;
            let out: Array<Record<string, unknown>> = ids.map((id) => ({ id, status }));
            if (reason) {
                await ensureKeys(await verified());
                out = [];
                for (const id of ids) {
                    const item = items.get(id) ?? (await api.submission(s.token, s.installId, id)).item;
                    keep([item]);
                    const sealed = await op<{ nonce: string; ct: string; sig: string }>('sealReason', { item, rev: item.rev + 1, reason });
                    out.push({ id, status, rev: item.rev + 1, reason: sealed });
                }
            }
            const { changed } = await api.setStatus(s.token, s.installId, { ...(reason ? { device_id: me().deviceId } : {}), items: out });
            // What we hold for these is now one step behind; the next look fetches them again.
            for (const id of changed) items.delete(id);
            return { changed };
        },
        'inbox.delete': async (p: Record<string, unknown>) => {
            const s = d.scope();
            await api.deleteSubmissions(s.token, s.installId, p.ids as string[]);
            for (const id of p.ids as string[]) items.delete(id);
        },
        'inbox.clear': async (p: Record<string, unknown>) => {
            const s = d.scope();
            await api.clearBox(s.token, s.installId, p.box as string);
        },
    });

    function onPush(p: InboxPush): Array<[HostEventName, unknown]> {
        if (p.what === 'readers') {
            sharesAsked = '';
            removalAsked = { hash: '', at: 0 };
            return [...knownBoxes].map((box) => ['inbox.changed', { box, ids: [], what: 'readers' }]);
        }
        if (!p.box) return [];
        for (const id of p.ids) items.delete(id);
        return [['inbox.changed', { box: p.box, ids: p.ids, what: p.what }]];
    }

    return { handlers, onPush };
}
