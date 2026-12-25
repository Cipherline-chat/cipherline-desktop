/**
 * An in-memory stand-in for the miniapps REST API (apps/api/src/miniapps), faithful on the points the renderer host
 * depends on: who may read/write what, the error STATUSES the API answers with (the host must turn them into bridge
 * errors), idempotent appends, first-snapshot-wins and the "too early for a snapshot" rule, shelf slots and sealed meta.
 * The real API is covered separately by apps/api/src/miniapps/miniapps.pg.spec.ts against real Postgres.
 */
import { MiniappsApiError } from '../../api';
import type { EventRow, InstallMe, RoomRow, SealedBody, SealedRow, SessionRow, ShelfRow } from '../../api';
import type { MiniappManifest } from '../../contract';

export interface FakeUser { userId: string; appUserId: string; name: string; manager: boolean; deviceId: string; /** Replaces the action table (a role override). */ actions?: string[] }

interface Sess { row: SessionRow; events: Array<EventRow & { bytes: number }>; snaps: Array<EventRow & { upto_seq: number }> }
interface Room { join: 'open' | 'invite'; max: number; code: string; card: SealedRow | null; over: boolean; banned: Set<string>; /** another app's room: the install it really belongs to */ install?: string }
interface FileRec { row: ShelfRow; blob: Uint8Array | null; hasMeta: boolean; slotBytes: number }

const err = (status: number, code?: string) => new MiniappsApiError(code ?? (status === 404 ? 'MINIAPPS_NOT_AVAILABLE' : status === 403 ? 'FORBIDDEN' : status === 429 ? 'RATE_LIMITED' : 'ERROR'), status);

export class FakeBackend {
    readonly installId = '11111111-1111-4111-8111-111111111111';
    readonly channelId = '22222222-2222-4222-8222-222222222222';
    readonly serverId = '33333333-3333-4333-8333-333333333333';
    users = new Map<string, FakeUser>();
    sessions = new Map<string, Sess>();
    files = new Map<string, FileRec>();
    blobs = new Map<string, Uint8Array>();
    private n = 0;
    private fileN = 0;
    /** Set to take the whole API "offline" (every call fails with OFFLINE). */
    offline = false;
    /** Set to make the API answer 410 (disabled app) everywhere. */
    disabled = false;
    /** Per-user shared-session event cap override (to reach "snapshot needed" without 10,000 events). */
    liveEventCap = 10_000;
    /** The server is out of storage: slots and snapshots answer 413 MINIAPP_STORAGE_FULL. */
    storageFull = false;

    /** §19: the room rows beside the private sessions. `roomsOn` false = the server without the SQL. */
    rooms = new Map<string, Room>();
    roomsOn = true;
    /** Member pictures the members route names (`avatar_url`, §20.3). */
    avatars = new Map<string, string>();
    private roomRow(u: FakeUser, sid: string): RoomRow {
        const s = this.sessions.get(sid)!, r = this.rooms.get(sid)!;
        const inIt = s.row.players.includes(u.userId);
        return {
            session_id: sid, install_id: r.install ?? this.installId, created_by: s.row.created_by, join: r.join, max_members: r.max, members: s.row.players.length, here: 0,
            faces: s.row.players.slice(0, 6), me: !inIt ? 'none' : s.row.created_by === u.userId ? 'owner' : 'member', can_manage: s.row.created_by === u.userId || u.manager,
            code: inIt ? r.code : null, card: r.card, created_at: '2026-12-23T00:00:00.000Z', active_at: '2026-12-23T00:00:00.000Z',
        };
    }
    /** The room, or the 404 a room this member may not see answers. */
    private visible(u: FakeUser, sid: string, code?: string): Room {
        const s = this.sessions.get(sid), r = this.rooms.get(sid);
        if (!s || !r || !(s.row.players.includes(u.userId) || r.join === 'open' || code === r.code)) throw err(404);
        return r;
    }

    constructor(readonly manifest: MiniappManifest) {
        this.sessions.set(this.installId, { row: { session_id: this.installId, install_id: this.installId, mode: 'shared', created_by: 'owner', spectators: true, head_seq: 0, players: [] }, events: [], snaps: [] });
    }

    addUser(name: string, manager = false): FakeUser {
        const i = ++this.n;
        const alpha = 'abcdefghijklmnopqrstuvwxyz234567';
        const appUserId = [...Array(26)].map((_, k) => alpha[(i * 7 + k * 3) % 32]).join('');
        const u: FakeUser = { userId: `user-${String(i).padStart(4, '0')}-0000-4000-8000-00000000000${i}`, appUserId, name, manager, deviceId: `dev-${String(i).padStart(4, '0')}-0000-4000-8000-00000000000${i}` };
        this.users.set(u.userId, u);
        return u;
    }
    byToken(token: string): FakeUser { const u = this.users.get(token); if (!u) throw err(401); return u; }
    private byApp = (a: string) => [...this.users.values()].find((u) => u.appUserId === a);

    actionsOf(u: FakeUser): string[] {
        if (u.actions) return u.actions;
        return this.manifest.actions.filter((a) => a.default === 'everyone' || (a.default === 'managers' && u.manager)).map((a) => a.id);
    }
    me(u: FakeUser, capabilities = this.manifest.capabilities): InstallMe {
        return {
            install_id: this.installId, app_id: this.manifest.id, release_id: '44444444-4444-4444-8444-444444444444', pending_release_id: null,
            channel_id: this.channelId, capabilities: [...capabilities], abilities_off: [], settings: Object.fromEntries((this.manifest.settings ?? []).map((s) => [s.id, s.default])),
            rooms: this.roomsOn,
            actions: this.actionsOf(u), can_manage: u.manager, app_user_id: u.appUserId as never, storage: { stored_bytes: 0, cap_bytes: null },
        };
    }

    private gate(): void {
        if (this.offline) throw new MiniappsApiError('OFFLINE', null);
        if (this.disabled) throw err(410, 'MINIAPP_DISABLED');
    }
    private sess(u: FakeUser, sid: string, write = false): Sess {
        const s = this.sessions.get(sid);
        if (!s) throw err(404);
        if (s.row.mode === 'private') {
            const player = s.row.players.includes(u.userId);
            if (!player && !(s.row.spectators && !write)) throw err(404);
            if (write && !player) throw err(403);
        }
        return s;
    }

    // ---- the miniappsApi surface the host calls (token = the caller's user id)
    api = {
        // §35 / §36: what the API would answer, unsigned (the real signing is tested in apps/api).
        identityToken: async (token: string, install: string, host: string) => {
            this.gate();
            const u = this.byToken(token), iat = Math.floor(Date.now() / 1000);
            const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
            const claims = { aud: `${this.manifest.id}@${host}`, sub: u.appUserId, inst: install, act: this.actionsOf(u), jti: `jti-${++this.n}`, iat, exp: iat + 300 };
            return { jwt: `${part({ alg: 'EdDSA', typ: 'cipherline-app+jwt', kid: 'fake' })}.${part(claims)}.c2ln`, expires_ms: (iat + 300) * 1000 };
        },
        accountStatus: async (token: string) => { this.gate(); this.byToken(token); return { state: 'not_allowed' as const, needs: 1 }; },
        withdrawMemberYes: async (token: string) => { this.gate(); this.byToken(token); return {}; },
        giveMemberYes: async (token: string) => { this.gate(); this.byToken(token); return {}; },
        // §39: everybody in this rig has agreed.
        proximityAgreed: async (token: string, _install: string, ids: string[]) => { this.gate(); this.byToken(token); return { user_ids: ids }; },
        members: async (token: string, _install: string, ids: string[]) => {
            this.gate(); this.byToken(token);
            const out: Array<{ user_id: string; app_user_id: never; name: string; avatar_url: string | null }> = [];
            for (const id of ids) {
                const u = this.users.get(id) ?? this.byApp(id);
                if (u) out.push({ user_id: u.userId, app_user_id: u.appUserId as never, name: u.name, avatar_url: this.avatars.get(u.userId) ?? null });
            }
            return { members: out };
        },
        memberGrants: async (token: string) => { this.gate(); this.byToken(token); return [...this.users.values()].map((u) => ({ user_id: u.userId, actions: this.actionsOf(u) })); },
        rooms: async (token: string, _i: string, q: { mine?: boolean } = {}) => {
            this.gate(); const u = this.byToken(token);
            const rows = [...this.rooms].filter(([sid, r]) => !r.over && (this.sessions.get(sid)!.row.players.includes(u.userId) || (!q.mine && r.join === 'open'))).map(([sid]) => this.roomRow(u, sid));
            return { rooms: rows, next: null };
        },
        createRoom: async (token: string, _i: string, body: { session_id: string; join: 'open' | 'invite'; max_members?: number; card: SealedBody }) => {
            this.gate(); const u = this.byToken(token);
            if (!this.roomsOn) throw new MiniappsApiError('MIGRATION_PENDING', 503);
            const row: SessionRow = { session_id: body.session_id, install_id: this.installId, mode: 'private', created_by: u.userId, spectators: false, head_seq: 0, players: [u.userId] };
            this.sessions.set(body.session_id, { row, events: [], snaps: [] });
            this.rooms.set(body.session_id, { join: body.join, max: body.max_members ?? 100, code: `code${String(this.rooms.size).padStart(18, 'x')}`, card: { ...body.card, author_user_id: u.userId } as SealedRow, over: false, banned: new Set() });
            return this.roomRow(u, body.session_id);
        },
        room: async (token: string, sid: string, code?: string) => {
            this.gate(); const u = this.byToken(token);
            const r = this.visible(u, sid, code);
            return r.over ? { session_id: sid, install_id: this.installId, ended: true as const } : this.roomRow(u, sid);
        },
        roomMembers: async (token: string, sid: string) => {
            this.gate(); const u = this.byToken(token); const s = this.sess(u, sid);
            if (!s.row.players.includes(u.userId)) throw err(404);
            return { user_ids: [...s.row.players], next: null };
        },
        joinRoom: async (token: string, sid: string, code?: string) => {
            this.gate(); const u = this.byToken(token);
            const s = this.sessions.get(sid), r = this.rooms.get(sid);
            if (!s || !r) throw err(404);
            if (r.over) throw new MiniappsApiError('MINIAPP_ROOM_ENDED', 410);
            if (!s.row.players.includes(u.userId)) {
                if (r.banned.has(u.userId) || (r.join === 'invite' && code !== r.code)) throw new MiniappsApiError('MINIAPP_ROOM_CLOSED', 403);
                if (s.row.players.length >= r.max) throw new MiniappsApiError('MINIAPP_ROOM_FULL', 409);
                s.row.players = [...s.row.players, u.userId];
            }
            return this.roomRow(u, sid);
        },
        updateRoom: async (token: string, sid: string, body: { join?: 'open' | 'invite'; max_members?: number; new_code?: true; card?: SealedBody }) => {
            this.gate(); const u = this.byToken(token); const r = this.visible(u, sid);
            if (body.join) r.join = body.join;
            if (body.max_members) r.max = body.max_members;
            if (body.new_code) r.code = `${r.code.slice(1)}y`;
            if (body.card) r.card = { ...body.card, author_user_id: u.userId } as SealedRow;
            return this.roomRow(u, sid);
        },
        leaveRoom: async (token: string, sid: string) => {
            this.gate(); const u = this.byToken(token); const s = this.sess(u, sid);
            s.row.players = s.row.players.filter((p) => p !== u.userId);
            if (!s.row.players.length) this.rooms.get(sid)!.over = true;
            return {};
        },
        endRoom: async (token: string, sid: string) => { this.gate(); this.visible(this.byToken(token), sid).over = true; return {}; },
        kickFromRoom: async (token: string, sid: string, userId: string) => {
            this.gate(); const u = this.byToken(token); const r = this.visible(u, sid); const s = this.sessions.get(sid)!;
            s.row.players = s.row.players.filter((p) => p !== userId); r.banned.add(userId);
            return {};
        },
        sessions: async (token: string) => {
            this.gate(); const u = this.byToken(token);
            return { sessions: [...this.sessions.values()].filter((s) => !this.rooms.has(s.row.session_id)).filter((s) => s.row.mode === 'shared' || s.row.players.includes(u.userId) || s.row.spectators).map((s) => ({ ...s.row, players: [...s.row.players], head_seq: s.events.length })) };
        },
        createSession: async (token: string, _i: string, body: { players: string[]; spectators?: boolean }) => {
            this.gate(); const u = this.byToken(token);
            const cfg = this.manifest.sessions.private;
            if (!cfg) throw err(400);
            if (body.players.length < cfg.min || body.players.length > cfg.max) throw err(400);
            if (body.players.some((p) => !this.users.has(p))) throw err(400);
            const mine = [...this.sessions.values()].filter((s) => s.row.mode === 'private' && s.row.created_by === u.userId).length;
            if (mine >= 20) throw err(429, 'MINIAPP_SESSION_LIMIT');
            const sid = `55555555-5555-4555-8555-${String(this.sessions.size).padStart(12, '0')}`;
            const row: SessionRow = { session_id: sid, install_id: this.installId, mode: 'private', created_by: u.userId, spectators: body.spectators === true, head_seq: 0, players: [...body.players] };
            this.sessions.set(sid, { row, events: [], snaps: [] });
            return row;
        },
        leaveSession: async (token: string, sid: string) => {
            this.gate(); const u = this.byToken(token);
            const s = this.sess(u, sid);
            if (s.row.mode !== 'private') throw err(400);
            s.row.players = s.row.players.filter((p) => p !== u.userId);
            return {};
        },
        events: async (token: string, sid: string, after: number) => {
            this.gate(); const u = this.byToken(token); const s = this.sess(u, sid);
            return { events: s.events.filter((e) => e.seq > after).slice(0, 200), head_seq: s.events.length };
        },
        // Rules per item (§41): this stand-in holds none, so nothing is stamped and there is nothing to change.
        rules: async () => ({ rules: [] }),
        createRule: async () => { throw new MiniappsApiError('MINIAPP_NOT_ALLOWED', 403); },
        updateRule: async () => { throw new MiniappsApiError('MINIAPP_NOT_FOUND', 404); },
        removeRule: async () => undefined as never,   // as the server: removing a rule that is not there is fine
        append: async (token: string, sid: string, body: SealedBody) => {
            this.gate(); const u = this.byToken(token); const s = this.sess(u, sid, true);
            const dup = s.events.find((e) => e.author_device_id === body.author_device_id && e.client_event_id === body.client_event_id);
            if (dup) return { seq: dup.seq, duplicate: true };
            if (s.events.length >= this.liveEventCap && !s.snaps.length) throw new MiniappsApiError('MINIAPP_SNAPSHOT_NEEDED', 409);
            const seq = s.events.length + 1;
            s.events.push({ ...body, ...{ rules: undefined }, seq, author_user_id: u.userId, bytes: body.ct.length });
            return { seq };
        },
        snapshot: async (token: string, sid: string) => {
            this.gate(); const u = this.byToken(token); const s = this.sess(u, sid);
            const last = s.snaps[s.snaps.length - 1];
            return { head_seq: s.events.length, snapshot: last ? { ...last } : null };
        },
        putSnapshot: async (token: string, sid: string, body: SealedBody & { upto_seq: number }) => {
            this.gate(); const u = this.byToken(token); const s = this.sess(u, sid, true);
            if (!Number.isInteger(body.upto_seq) || body.upto_seq < 1 || body.upto_seq > s.events.length) throw err(400);
            const prev = s.snaps[s.snaps.length - 1]?.upto_seq ?? 0;
            if (body.upto_seq <= prev) throw new MiniappsApiError('MINIAPP_SNAPSHOT_EXISTS', 409);
            const since = s.events.filter((e) => e.seq > prev);
            if (since.length < 200 && since.reduce((n, e) => n + e.bytes, 0) < 1024 * 1024) throw err(400);
            s.snaps.push({ ...body, seq: body.upto_seq, author_user_id: u.userId });
            return { ok: true as const };
        },
        fileSlot: async (token: string, _i: string, body: { class: 'audio' | 'image'; bytes: number }) => {
            this.gate(); const u = this.byToken(token);
            const f = this.manifest.files;
            if (!f) throw err(404);
            if (!this.actionsOf(u).includes(f.upload_action)) throw err(403);
            if (this.storageFull) throw new MiniappsApiError('MINIAPP_STORAGE_FULL', 413);
            if (!f.accept.includes(body.class)) throw err(400);
            if (body.bytes > f.max_bytes + 64) throw new MiniappsApiError('MINIAPP_TOO_LARGE', 413);
            const id = `66666666-6666-4666-8666-${String(++this.fileN).padStart(12, '0')}`;
            this.files.set(id, { row: { file_id: id, uploader_user_id: u.userId, class: body.class, bytes: body.bytes, created_at: new Date().toISOString(), meta: null as never }, blob: null, hasMeta: false, slotBytes: body.bytes });
            return { file_id: id, upload_url: `https://uploads.test/${id}`, expires_in: 300 };
        },
        fileMeta: async (token: string, _i: string, fid: string, body: Omit<SealedBody, 'client_event_id'>) => {
            this.gate(); const u = this.byToken(token);
            const f = this.files.get(fid);
            if (!f) throw err(404);
            if (f.row.uploader_user_id !== u.userId) throw err(403);
            if (!f.blob) throw err(400);
            f.row = { ...f.row, meta: { author_user_id: u.userId, ...body } };
            f.hasMeta = true;
            return { ok: true as const };
        },
        files: async (token: string) => { this.gate(); this.byToken(token); return { files: [...this.files.values()].filter((f) => f.hasMeta).map((f) => f.row) }; },
        fileBlob: async (token: string, _i: string, fid: string) => {
            this.gate(); this.byToken(token);
            const f = this.files.get(fid);
            if (!f || !f.hasMeta) throw err(404);
            return { url: `https://uploads.test/${fid}`, expires_in: 300, bytes: f.row.bytes };
        },
        deleteFile: async (token: string, _i: string, fid: string) => {
            this.gate(); const u = this.byToken(token);
            const f = this.files.get(fid);
            if (!f || !f.hasMeta) throw err(404);
            if (f.row.uploader_user_id !== u.userId && !this.actionsOf(u).includes(this.manifest.files!.delete_any_action)) throw err(403);
            this.files.delete(fid);
            return { ok: true as const };
        },
    };

    /** The `fetch` the upload path uses (PUT/GET to the presigned URL). */
    fetch = async (url: string, init?: { method?: string; body?: Blob }): Promise<Response> => {
        const id = String(url).split('/').pop()!;
        const f = this.files.get(id);
        if (init?.method === 'PUT') {
            if (!f) return new Response('no', { status: 404 });
            f.blob = new Uint8Array(await init.body!.arrayBuffer());
            return new Response('ok', { status: 200 });
        }
        if (!f?.blob) return new Response('no', { status: 404 });
        return new Response(f.blob as BodyInit, { status: 200 });
    };
}
