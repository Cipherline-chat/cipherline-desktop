/**
 * "Who can see this form" (contract §26), the host side. A restricted form is not in the app's shared log: it is one
 * sealed record per box, under the same channel key as the log, that the server hands only to the people on its list and
 * to the people who edit forms. This file seals and opens those records and draws the window that picks the list. The
 * app never learns who is on a list: people who may change it are told role names and a count.
 */
import { Miniapps } from '@cipherline/shared';
import { MiniappError, type MiniappManifest } from '../contract';
import type { Handler } from '../bridge/router';
import type { InstallMe } from '../api';
import { docsApi, type Authors, type DocsApi, type ServerDoc } from '../dataApi';
import { MiniappsApiError } from '../api';
import type { InboxSheet, SheetAnswer } from '../inbox/sheetState';
import { askForAppKey, authorKeyOk, rememberSelf, sealHere, toAppUserIds, toUserIds, type RecordScope } from './records';
import type { RecordCtx } from '../host';
import { bridgeError, mapped } from './dataErrors';

const DOC_TYPE = 'inbox.doc';
/** Never a session id (the ':'), so a form's record can not pass for an entry of the log, or one form for another. */
export const docSessionId = (box: string): string => `inbox-doc:${box}`;
export interface RoleInfo { role_id: string; name: string; color: number; is_everyone?: boolean }

export interface InboxDocsDeps {
    scope: () => RecordScope;
    manifest: MiniappManifest;
    me: InstallMe;
    serverId: string;
    token: string;
    /** Has the member list and roles at hand before the window opens. */
    loadRoster: () => Promise<unknown>;
    /** The server's roles as Cipherline knows them, for the names in "Moderators and 2 people". */
    roles: () => RoleInfo[];
    sheet: (s: InboxSheet) => Promise<SheetAnswer>;
    newId: () => string;
    api?: DocsApi;
}

interface Held { rev: number; body: unknown; roleIds?: string[]; userIds?: string[] }

export function createInboxDocs(d: InboxDocsDeps): { handlers: Record<string, Handler> } {
    const api = d.api ?? docsApi;
    const held = new Map<string, Held>();
    const canManage = () => !!d.manifest.inbox && d.me.actions.includes(d.manifest.inbox.manage_action);
    const needManage = () => { if (!canManage()) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'only somebody who edits forms can do that', 'no_action'); };

    const hex = (color: number) => (color >= 0 ? `#${color.toString(16).padStart(6, '0')}` : null);
    /** Deleted roles drop out of the words; they match nobody anyway. */
    const summary = (h: { roleIds?: string[]; userIds?: string[] }) => {
        if (!h.roleIds || !h.userIds) return undefined;
        const all = d.roles();
        const roles = h.roleIds.flatMap((id) => {
            const r = all.find((x) => x.role_id === id);
            return r ? [{ name: r.name.slice(0, 100), color: hex(r.color) }] : [];
        });
        return { roles, people: h.userIds.length };
    };

    async function open(doc: ServerDoc, authors: Authors, retried = false): Promise<unknown> {
        const s = d.scope();
        const r = doc.record!;
        const pub = authors[r.author_user_id]?.devices?.[r.author_device_id];
        const claimed = authors[r.author_user_id]?.app_user_id;
        if (claimed) rememberSelf(s.installId, r.author_user_id, claimed);
        const author = (await toAppUserIds(s.token, s.installId, [r.author_user_id])).get(r.author_user_id);
        if (!pub || !author || !(await authorKeyOk(s.token, r.author_user_id, r.author_device_id, pub))) return undefined;
        const ctx: RecordCtx = {
            channel_id: s.channelId, epoch: r.epoch, install_id: s.installId, session_id: docSessionId(doc.box), kind: 'event',
            author_user_id: r.author_user_id, author_device_id: r.author_device_id, client_event_id: r.client_event_id,
        };
        try {
            const out = await s.host.open(ctx, { nonce_b64: r.nonce, ciphertext_b64: r.ct, signature_b64: r.sig }, pub);
            const b = out.body as { box?: unknown; rev?: unknown; doc?: unknown } | null;
            // The author signed which form and which version this is: the server can not move or relabel it.
            if (out.h?.a !== author || out.type !== DOC_TYPE || b?.box !== doc.box || b.rev !== doc.rev) return undefined;
            return b.doc;
        } catch (err) {
            if (!retried && String((err as { code?: string })?.code ?? '').includes('NO_KEY')) {
                await askForAppKey(s.channelId);
                return open(doc, authors, true);
            }
            return undefined;
        }
    }

    /** Everything this member may see, newest from the server, opened once per version. */
    async function read(): Promise<{ boxes: string[]; hidden: string[] }> {
        const s = d.scope();
        const tried = new Set<string>();
        for (;;) {
            const r = await api.docs(s.token, s.installId, [...[...held].map(([box, h]) => `${box}:${h.rev}`), ...tried]);
            let more = false;
            for (const doc of r.docs) {
                const had = held.get(doc.box);
                if (had?.rev === doc.rev) { had.roleIds = doc.role_ids; had.userIds = doc.user_ids; continue; }
                if (tried.has(`${doc.box}:${doc.rev}`)) continue;
                if (!doc.record) { more = true; continue; }
                const body = await open(doc, r.authors);
                tried.add(`${doc.box}:${doc.rev}`);
                if (body === undefined) held.delete(doc.box);
                else held.set(doc.box, { rev: doc.rev, body, roleIds: doc.role_ids, userIds: doc.user_ids });
            }
            const here = new Set(r.docs.map((x) => x.box));
            for (const box of [...held.keys()]) if (!here.has(box)) held.delete(box);
            if (!more) return { boxes: r.docs.map((x) => x.box).filter((b) => held.has(b)), hidden: r.hidden };
        }
    }

    async function put(p: Record<string, unknown>, lists?: { role_ids: string[]; user_ids: string[] }): Promise<{ rev: number }> {
        const s = d.scope();
        const box = p.box as string;
        const rev = (p.rev as number) + 1;
        const sealed = await sealHere({ ...s, sessionId: docSessionId(box) }, 'event', DOC_TYPE, { box, rev, doc: p.body }, d.newId());
        const out = await api.putDoc(s.token, s.installId, box, {
            rev: p.rev, ...sealed, ...(lists ?? {}), ...(p.also ? { also: p.also } : {}), ...(p.files ? { file_ids: p.files } : {}), ...(p.like ? { like: p.like } : {}),
        });
        const had = held.get(box);
        held.set(box, { rev: out.rev, body: p.body, roleIds: lists?.role_ids ?? had?.roleIds, userIds: lists?.user_ids ?? had?.userIds });
        return out;
    }

    const handlers: Record<string, Handler> = mapped({
        'inbox.docs': async (p: Record<string, unknown>) => {
            let got: { boxes: string[]; hidden: string[] };
            try { got = await read(); } catch (e) {
                // An API from before restricted forms: there are none.
                if (e instanceof MiniappsApiError && e.status === 404) got = { boxes: [], hidden: [] };
                else throw bridgeError(e);
            }
            const have = new Set(((p.have as Array<{ box: string; rev: number }> | undefined) ?? []).map((h) => `${h.box}:${h.rev}`));
            const docs: Array<Record<string, unknown>> = [];
            let size = 0;
            let more = false;
            for (const box of got.boxes) {
                const h = held.get(box)!;
                const audience = summary(h);
                const out: Record<string, unknown> = { box, rev: h.rev, ...(audience ? { audience } : {}) };
                if (!have.has(`${box}:${h.rev}`)) {
                    const n = JSON.stringify(h.body).length;
                    if (size && size + n > Miniapps.MiniappLimits.BRIDGE_PAGE_BYTES / 2) { more = true; continue; }
                    size += n;
                    out.body = h.body;
                }
                docs.push(out);
            }
            return { docs, hidden: got.hidden.slice(0, 5000), more };
        },
        'inbox.doc.put': async (p: Record<string, unknown>) => { needManage(); return put(p); },
        'inbox.doc.delete': async (p: Record<string, unknown>) => {
            needManage();
            const s = d.scope();
            await api.deleteDoc(s.token, s.installId, p.box as string);
            held.delete(p.box as string);
        },
        'inbox.doc.filter': async (p: Record<string, unknown>) => {
            const s = d.scope();
            const ids = await toUserIds(s.token, s.installId, p.ids as never);
            if (!ids.size) return { ids: [] };
            const { user_ids } = await api.docFilter(s.token, s.installId, p.box as string, [...ids.values()]);
            const can = new Set(user_ids);
            return { ids: (p.ids as string[]).filter((a) => { const u = ids.get(a as never); return !!u && can.has(u); }) };
        },
        'inbox.audience': async (p: Record<string, unknown>) => {
            needManage();
            await read();
            const now = held.get(p.box as string);
            // What is there now has to be what the app is about to replace, or somebody's newer words would be lost.
            if ((now?.rev ?? 0) !== p.rev) throw new MiniappError('MINIAPP_BAD_REQUEST', 'doc_changed');
            await d.loadRoster().catch(() => undefined);
            const everyone = d.roles().find((r) => r.is_everyone)?.role_id;
            const a = await d.sheet({
                kind: 'audience', app: d.manifest.name, serverId: d.serverId, token: d.token, restricted: !!now,
                roleIds: (now?.roleIds ?? []).filter((id) => id !== everyone), userIds: now?.userIds ?? [],
            });
            const was = { changed: false, restricted: !!now, rev: now?.rev ?? 0, ...(now && summary(now) ? { audience: summary(now) } : {}) };
            if (!a.ok) return was;
            if (!a.restricted) return { changed: !!now, restricted: false, rev: now?.rev ?? 0 };
            // Roles that are gone leave the list here.
            const known = new Set(d.roles().map((r) => r.role_id));
            const lists = { role_ids: (a.roleIds ?? []).filter((id) => !known.size || known.has(id)), user_ids: a.userIds ?? [] };
            const { rev } = await put(p, lists);
            return { changed: true, restricted: true, rev, audience: summary(held.get(p.box as string)!) ?? { roles: [], people: lists.user_ids.length } };
        },
    });

    return { handlers };
}
