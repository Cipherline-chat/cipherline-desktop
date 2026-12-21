/**
 * Key fast paths, renderer side (docs/plans/invite-keys-pilot.md; server in
 * apps/api/src/servers/key-fast-paths.ts; locking in electron/key-links.ts).
 *
 * Two ADDITIONS to today's channel-key delivery. Neither replaces anything:
 * whatever they do not install is asked for from other members exactly as
 * before, by the same sweep, on the same schedule.
 *
 *  - History links: a device holding version n+1 of a channel key opens the
 *    stored link to version n by itself, and walks back. Every device that
 *    holds two neighbouring versions (both matching the server's fingerprint)
 *    and sees no link between them uploads one, so links made by older apps
 *    get filled in.
 *  - Invite key copies (pilot: the official server's invite): a member's app
 *    keeps the invite's locked copy of each public channel's newest key
 *    current; a new member's app opens them right after joining.
 *
 * Modes come from the server per server (GET servers/:sid/key-fast-paths):
 * `off` does nothing, `side` runs alongside today's path without making it
 * wait, `first` gives the fast path up to FIRST_WAIT_MS before the sweep asks
 * members for what is still missing. An API without these routes (404/405)
 * is remembered as `off` for the session.
 */

export type FastPathMode = 'off' | 'side' | 'first';
export interface FastPathModes { history_links: FastPathMode; invite_keys: FastPathMode; server_key: FastPathMode }
export interface ServerKeyRef { channel_id: string; epoch: number }
export interface EpochInfo { epoch: number; fingerprint_b64: string | null; created_at: string; server_key_ref?: ServerKeyRef }
/** GET servers/:sid/server-key */
export interface ServerKeyInfo { mode: FastPathMode; anchor_channel_id: string | null; anchor_epoch: number | null; anchor_created_at: string | null; last_removal_at: string | null; channels: string[] }
export interface ChannelEpochs { channel_id: string; epochs: EpochInfo[] }
type Install = 'stored' | 'duplicate' | 'conflict' | 'failed';

export interface KeyFastPathsDeps {
    get: (path: string) => Promise<unknown>;
    put: (path: string, body: unknown) => Promise<unknown>;
    keys: {
        listFingerprints: (channelId: string) => Promise<Record<number, string>>;
        makeHistoryLink?: (channelId: string, olderEpoch: number) => Promise<string | null>;
        openHistoryLink?: (channelId: string, olderEpoch: number, linkB64: string, olderFp: string, rotatesAtIso?: string) => Promise<Install>;
        makeInviteCopy?: (secret: string, code: string, channelId: string, epoch: number) => Promise<string | null>;
        openInviteCopy?: (secret: string, code: string, channelId: string, epoch: number, copyB64: string, fp: string, rotatesAtIso?: string) => Promise<Install>;
        /** Server key (electron/server-key.ts): install a channel epoch derived from the anchor channel key. */
        deriveInstall?: (serverId: string, channelId: string, epoch: number, anchorChannelId: string, anchorEpoch: number, fp: string, rotatesAtIso?: string) => Promise<Install>;
        /** Mint the next epoch of a channel as a key derived from the anchor channel key. */
        mintDerived?: (serverId: string, channelId: string, anchorChannelId: string, anchorEpoch: number, atEpoch?: number) => Promise<{ epoch: number; keyB64: string; rotatesAt: string } | null>;
        /** Locks / opens an invite's `#k=` secret under the anchor channel key. */
        makeInviteAnchor?: (secret: string, code: string, serverId: string, anchorChannelId: string, anchorEpoch: number) => Promise<string | null>;
        openInviteAnchor?: (code: string, serverId: string, anchorChannelId: string, anchorEpoch: number, lockedB64: string) => Promise<string | null>;
        newInviteSecret?: () => Promise<string>;
    };
    /** The official invite and its secret (GET /v1/config), or null. */
    official: () => Promise<{ invite_code: string; key_secret?: string } | null>;
    now?: () => number;
    log?: (msg: string) => void;
}

export const FIRST_WAIT_MS = 3000;
export const MODES_TTL_MS = 5 * 60_000;
export const INVITE_REFRESH_EVERY_MS = 10 * 60_000;
const HISTORY_LINK_MAX_AGE_MS = 90 * 86_400_000;
const LINK_WRITE_MARGIN_MS = 86_400_000; // don't write a link the server would expire within a day
const MAX_LINK_WRITES_PER_RUN = 30;
const MAX_LINK_OPENS_PER_RUN = 600;
const MAX_DERIVES_PER_RUN = 600;
const WEEK_MS = 7 * 86_400_000;

const OFF: FastPathModes = { history_links: 'off', invite_keys: 'off', server_key: 'off' };
/** Rotation reasons that remove someone's access (mirrors the API's REMOVAL_ROTATION_REASONS). */
const REMOVAL_REASONS = new Set(['member_left', 'member_kicked', 'member_banned', 'role_perm_changed']);
const INFO_TTL_MS = 30_000;

function status(e: unknown): number | undefined {
    return (e as { response?: { status?: number } } | null)?.response?.status;
}
function rotatesAt(createdAt: string | undefined): string | undefined {
    const t = createdAt ? Date.parse(createdAt) : NaN;
    return Number.isFinite(t) ? new Date(t + WEEK_MS).toISOString() : undefined;
}
const mode = (v: unknown): FastPathMode => (v === 'side' || v === 'first' ? v : 'off');

export interface RunReport { linksOpened: number; linksWritten: number; copiesWritten: number; derived?: number }

export class KeyFastPaths {
    private readonly modes = new Map<string, { at: number; modes: FastPathModes }>();
    private routesMissing = false;
    private readonly inviteRefreshAt = new Map<string, number>();
    private officialServerId: string | null = null;
    private notOfficialMember = 0;
    private readonly now: () => number;
    private readonly d: KeyFastPathsDeps;

    constructor(deps: KeyFastPathsDeps) {
        this.d = deps;
        this.now = deps.now ?? (() => Date.now());
    }

    async modesFor(serverId: string): Promise<FastPathModes> {
        if (this.routesMissing) return OFF;
        const hit = this.modes.get(serverId);
        if (hit && this.now() - hit.at < MODES_TTL_MS) return hit.modes;
        try {
            const r = (await this.d.get(`/servers/${serverId}/key-fast-paths`)) as Partial<FastPathModes> | null;
            const modes = { history_links: mode(r?.history_links), invite_keys: mode(r?.invite_keys), server_key: mode(r?.server_key) };
            this.modes.set(serverId, { at: this.now(), modes });
            return modes;
        } catch (e) {
            const s = status(e);
            if (s === 404 || s === 405) this.routesMissing = true;
            return hit?.modes ?? OFF;
        }
    }

    /**
     * Called by the key sweep right after it read key-epochs, BEFORE it works
     * out what to ask members for. Returns a promise the sweep awaits: in
     * `first` mode it settles when the work is done or after FIRST_WAIT_MS,
     * whichever is sooner; otherwise at once (the work continues alongside).
     */
    beforeAsks(serverId: string, serverEpochs: ChannelEpochs[]): Promise<void> {
        const run = this.run(serverId, serverEpochs).catch((e) => { this.d.log?.(`[KeyFastPaths] run failed: ${String(e)}`); });
        // Decided from the modes already known: the sweep never waits for the
        // modes read itself, so a slow API cannot delay today's path.
        const m = this.routesMissing ? OFF : this.modes.get(serverId)?.modes;
        if (!m || (m.history_links !== 'first' && m.invite_keys !== 'first' && m.server_key !== 'first')) return Promise.resolve();
        return Promise.race([run.then(() => undefined), new Promise<void>((res) => setTimeout(res, FIRST_WAIT_MS))]);
    }

    async run(serverId: string, serverEpochs: ChannelEpochs[]): Promise<RunReport> {
        const report: RunReport = { linksOpened: 0, linksWritten: 0, copiesWritten: 0 };
        const m = await this.modesFor(serverId);
        if (m.history_links !== 'off') await this.historyLinks(serverId, serverEpochs, report);
        if (m.server_key !== 'off') await this.deriveFromAnchor(serverId, serverEpochs, report);
        if (m.invite_keys !== 'off') await this.refreshOfficialCopies(serverId, serverEpochs, report);
        if (m.invite_keys !== 'off' && m.server_key !== 'off') await this.refreshAnchoredInvites(serverId, serverEpochs, report).catch(() => undefined);
        return report;
    }

    // ── history links ───────────────────────────────────────────────────────

    private async historyLinks(serverId: string, serverEpochs: ChannelEpochs[], report: RunReport): Promise<void> {
        const k = this.d.keys;
        if (!k.openHistoryLink || !k.makeHistoryLink) return;
        let listed: { links?: { channel_id: string; epoch: number; prev_link_b64: string }[] } | null;
        try { listed = (await this.d.get(`/servers/${serverId}/history-links`)) as typeof listed; }
        catch { return; }
        const links = new Map<string, string>(); // `${cid}:${epoch}` → link stored on epoch
        for (const l of listed?.links ?? []) {
            if (typeof l?.channel_id === 'string' && Number.isSafeInteger(l.epoch) && typeof l.prev_link_b64 === 'string') {
                links.set(`${l.channel_id}:${l.epoch}`, l.prev_link_b64);
            }
        }
        let opens = 0;
        for (const ch of serverEpochs) {
            const byEpoch = new Map(ch.epochs.map((e) => [e.epoch, e]));
            const held = await k.listFingerprints(ch.channel_id);
            const good = (e: number) => held[e] !== undefined && held[e] === byEpoch.get(e)?.fingerprint_b64;

            // Read: walk down from every held version whose fingerprint matches.
            const desc = [...ch.epochs].map((e) => e.epoch).sort((a, b) => b - a);
            for (const e of desc) {
                if (opens >= MAX_LINK_OPENS_PER_RUN) break;
                if (!good(e) || held[e - 1] !== undefined) continue;
                const link = links.get(`${ch.channel_id}:${e}`);
                const older = byEpoch.get(e - 1);
                if (!link || !older?.fingerprint_b64) continue;
                opens++;
                const r = await k.openHistoryLink(ch.channel_id, e - 1, link, older.fingerprint_b64, rotatesAt(older.created_at));
                if (r === 'stored' || r === 'duplicate') {
                    held[e - 1] = older.fingerprint_b64;
                    if (r === 'stored') report.linksOpened++;
                }
            }

            // Write: fill the gaps between neighbouring versions this device holds.
            for (const e of desc) {
                if (report.linksWritten >= MAX_LINK_WRITES_PER_RUN) return;
                if (e < 2 || links.has(`${ch.channel_id}:${e}`) || !good(e) || !good(e - 1)) continue;
                const created = Date.parse(byEpoch.get(e)?.created_at ?? '');
                if (!Number.isFinite(created) || this.now() - created > HISTORY_LINK_MAX_AGE_MS - LINK_WRITE_MARGIN_MS) continue;
                const link = await k.makeHistoryLink(ch.channel_id, e - 1);
                if (!link) continue;
                try {
                    const r = (await this.d.put(`/servers/${serverId}/channels/${ch.channel_id}/epochs/${e}/prev-link`, { prev_link_b64: link })) as { stored?: boolean } | null;
                    links.set(`${ch.channel_id}:${e}`, link);
                    if (r?.stored) report.linksWritten++;
                } catch (err) {
                    if (status(err) === 429 || status(err) === 503) return;
                }
            }
        }
    }

    // ── invite copies (members keep the official invite's copies current) ──

    private async refreshOfficialCopies(serverId: string, serverEpochs: ChannelEpochs[], report: RunReport): Promise<void> {
        const k = this.d.keys;
        if (!k.makeInviteCopy) return;
        if (this.officialServerId && this.officialServerId !== serverId) return;
        if (!this.officialServerId && this.now() < this.notOfficialMember) return;
        const last = this.inviteRefreshAt.get(serverId) ?? 0;
        if (this.now() - last < INVITE_REFRESH_EVERY_MS) return;
        const off = await this.d.official();
        if (!off?.key_secret) return;
        this.inviteRefreshAt.set(serverId, this.now());
        let st: { server_id?: string; channels?: string[]; copies?: { channel_id: string; epoch: number }[]; mode?: string } | null;
        try { st = (await this.d.get(`/invites/${off.invite_code}/key-copies/status`)) as typeof st; }
        catch (e) {
            if (status(e) === 403) this.notOfficialMember = this.now() + 3600_000; // not a member of the official server
            return;
        }
        if (!st?.server_id) return;
        this.officialServerId = st.server_id;
        if (st.server_id !== serverId || mode(st.mode) === 'off') return;
        const have = new Map((st.copies ?? []).map((c) => [c.channel_id, c.epoch]));
        const byChannel = new Map(serverEpochs.map((c) => [c.channel_id, c.epochs]));
        const copies: { channel_id: string; epoch: number; ciphertext_b64: string }[] = [];
        for (const cid of st.channels ?? []) {
            const list = byChannel.get(cid) ?? [];
            if (!list.length) continue;
            const newest = list.reduce((a, b) => (b.epoch > a.epoch ? b : a));
            if ((have.get(cid) ?? 0) >= newest.epoch || !newest.fingerprint_b64) continue;
            const held = await k.listFingerprints(cid);
            if (held[newest.epoch] !== newest.fingerprint_b64) continue;
            const ct = await k.makeInviteCopy(off.key_secret, off.invite_code, cid, newest.epoch);
            if (ct) copies.push({ channel_id: cid, epoch: newest.epoch, ciphertext_b64: ct });
        }
        if (!copies.length) return;
        try {
            const r = (await this.d.put(`/invites/${off.invite_code}/key-copies`, { copies })) as { stored?: number } | null;
            report.copiesWritten += r?.stored ?? 0;
        } catch { /* next refresh tries again */ }
    }

    // ── server key (derived channel keys) ───────────────────────────────────

    private readonly infoCache = new Map<string, { at: number; info: ServerKeyInfo | null }>();

    /** GET servers/:sid/server-key, cached for INFO_TTL_MS. null = not offered (off, no route, no anchor). */
    async serverKeyInfo(serverId: string, fresh = false): Promise<ServerKeyInfo | null> {
        const hit = this.infoCache.get(serverId);
        if (!fresh && hit && this.now() - hit.at < INFO_TTL_MS) return hit.info;
        let info: ServerKeyInfo | null = null;
        try {
            const r = (await this.d.get(`/servers/${serverId}/server-key`)) as Partial<ServerKeyInfo> | null;
            if (r && mode(r.mode) !== 'off' && typeof r.anchor_channel_id === 'string' && Number.isSafeInteger(r.anchor_epoch)) {
                info = {
                    mode: mode(r.mode), anchor_channel_id: r.anchor_channel_id, anchor_epoch: r.anchor_epoch as number,
                    anchor_created_at: r.anchor_created_at ?? null, last_removal_at: r.last_removal_at ?? null,
                    channels: Array.isArray(r.channels) ? r.channels.filter((c): c is string => typeof c === 'string') : [],
                };
            }
        } catch (e) {
            const s = status(e);
            if (s === 404 || s === 405) this.routesMissing = true;
        }
        this.infoCache.set(serverId, { at: this.now(), info });
        return info;
    }

    /**
     * Decide whether a key being minted for `channelId` may be DERIVED from the anchor channel key, and from which
     * epoch. null = mint a random key exactly as before (switch off, channel not eligible, this device does not hold the
     * anchor's newest key, or a removal whose rotation must wait for a newer anchor). Never throws.
     */
    async planDerivedMint(serverId: string, channelId: string, reason: string): Promise<{ anchorChannelId: string; anchorEpoch: number } | null> {
        try {
            if (!this.d.keys.mintDerived) return null;
            const m = await this.modesFor(serverId);
            if (m.server_key === 'off') return null;
            // A removal reads the server's answer fresh: a stale removal time could let a removed person's key through.
            const info = await this.serverKeyInfo(serverId, REMOVAL_REASONS.has(reason));
            if (!info || !info.anchor_channel_id || info.anchor_epoch == null) return null;
            if (channelId === info.anchor_channel_id || !info.channels.includes(channelId)) return null;
            if (REMOVAL_REASONS.has(reason)) {
                // The key must come from an anchor made AFTER the removal, or the removed person could derive it.
                const a = Date.parse(info.anchor_created_at ?? ''); const r = Date.parse(info.last_removal_at ?? '');
                if (info.last_removal_at && !(Number.isFinite(a) && Number.isFinite(r) && a >= r)) return null;
            }
            const held = await this.d.keys.listFingerprints(info.anchor_channel_id);
            if (held[info.anchor_epoch] === undefined) return null;
            return { anchorChannelId: info.anchor_channel_id, anchorEpoch: info.anchor_epoch };
        } catch { return null; }
    }

    /** Derive and install every epoch the server says came from an anchor key this device holds and does not hold itself. */
    private async deriveFromAnchor(serverId: string, serverEpochs: ChannelEpochs[], report: RunReport): Promise<void> {
        const k = this.d.keys;
        if (!k.deriveInstall) return;
        const anchorHeld = new Map<string, Record<number, string>>();
        let n = 0;
        for (const ch of serverEpochs) {
            const refs = ch.epochs.filter((e) => e.server_key_ref && e.fingerprint_b64);
            if (!refs.length) continue;
            const held = await k.listFingerprints(ch.channel_id);
            for (const e of refs) {
                if (held[e.epoch] === e.fingerprint_b64) continue;
                const ref = e.server_key_ref!;
                if (ref.channel_id === ch.channel_id) continue;
                if (!anchorHeld.has(ref.channel_id)) anchorHeld.set(ref.channel_id, await k.listFingerprints(ref.channel_id));
                if (anchorHeld.get(ref.channel_id)![ref.epoch] === undefined) continue;
                if (++n > MAX_DERIVES_PER_RUN) return;
                const r = await k.deriveInstall(serverId, ch.channel_id, e.epoch, ref.channel_id, ref.epoch, e.fingerprint_b64!, rotatesAt(e.created_at));
                if (r === 'stored') report.derived = (report.derived ?? 0) + 1;
            }
        }
    }

    // ── invites that carry a `#k=` secret (any server) ──────────────────────

    /**
     * The `#k=` secret for an invite of this server: opened from the invite's anchor (any member can), or made here the
     * first time and stored locked under the anchor channel's key. Also writes the invite's key copies. null = this
     * device cannot (switch off, anchor key not held): the link is then shared without a key and joiners ask members,
     * exactly as before.
     */
    async inviteSecretFor(serverId: string, code: string): Promise<string | null> {
        try {
            const k = this.d.keys;
            if (!k.makeInviteAnchor || !k.openInviteAnchor || !k.newInviteSecret || !k.makeInviteCopy) return null;
            const m = await this.modesFor(serverId);
            if (m.server_key === 'off' || m.invite_keys === 'off') return null;
            const info = await this.serverKeyInfo(serverId);
            if (!info?.anchor_channel_id || info.anchor_epoch == null) return null;
            const got = (await this.d.get(`/invites/${code}/server-key-anchor`)) as { anchor?: { channel_id: string; epoch: number; ciphertext_b64: string } | null } | null;
            let secret: string | null = null;
            if (got?.anchor) secret = await k.openInviteAnchor(code, serverId, got.anchor.channel_id, got.anchor.epoch, got.anchor.ciphertext_b64);
            if (!secret) {
                if (got?.anchor) return null; // an anchor this device cannot open: do not overwrite someone else's secret
                const held = await k.listFingerprints(info.anchor_channel_id);
                if (held[info.anchor_epoch] === undefined) return null;
                const fresh = await k.newInviteSecret();
                const locked = await k.makeInviteAnchor(fresh, code, serverId, info.anchor_channel_id, info.anchor_epoch);
                if (!locked) return null;
                const r = (await this.d.put(`/invites/${code}/server-key-anchor`, { channel_id: info.anchor_channel_id, epoch: info.anchor_epoch, ciphertext_b64: locked })) as { stored?: boolean } | null;
                if (!r?.stored) return null;
                secret = fresh;
            }
            const epochs = ((await this.d.get(`/servers/${serverId}/key-epochs`)) as ChannelEpochs[] | null) ?? [];
            await this.writeInviteCopies(serverId, code, secret, epochs, { linksOpened: 0, linksWritten: 0, copiesWritten: 0 });
            return secret;
        } catch (e) {
            this.d.log?.(`[KeyFastPaths] inviteSecretFor: ${String(e)}`);
            return null;
        }
    }

    /** Members keep every anchored invite's copies (and anchor) current, at most every INVITE_REFRESH_EVERY_MS per server. */
    private async refreshAnchoredInvites(serverId: string, serverEpochs: ChannelEpochs[], report: RunReport): Promise<void> {
        const k = this.d.keys;
        if (!k.openInviteAnchor || !k.makeInviteAnchor) return;
        const key = `anchored:${serverId}`;
        if (this.now() - (this.inviteRefreshAt.get(key) ?? 0) < INVITE_REFRESH_EVERY_MS) return;
        this.inviteRefreshAt.set(key, this.now());
        const info = await this.serverKeyInfo(serverId);
        if (!info?.anchor_channel_id || info.anchor_epoch == null) return;
        const heldAnchor = await k.listFingerprints(info.anchor_channel_id);
        const list = (await this.d.get(`/servers/${serverId}/invite-anchors`)) as { anchors?: { code: string; channel_id: string; epoch: number; ciphertext_b64: string }[] } | null;
        for (const a of list?.anchors ?? []) {
            const secret = await k.openInviteAnchor(a.code, serverId, a.channel_id, a.epoch, a.ciphertext_b64);
            if (!secret) continue;
            // Re-lock under the newest anchor key when this device holds it, so a later member needs only that one.
            if (a.epoch < info.anchor_epoch && heldAnchor[info.anchor_epoch] !== undefined) {
                const locked = await k.makeInviteAnchor(secret, a.code, serverId, info.anchor_channel_id, info.anchor_epoch);
                if (locked) await this.d.put(`/invites/${a.code}/server-key-anchor`, { channel_id: info.anchor_channel_id, epoch: info.anchor_epoch, ciphertext_b64: locked }).catch(() => undefined);
            }
            await this.writeInviteCopies(serverId, a.code, secret, serverEpochs, report);
        }
    }

    /** Write the invite's locked copy of every open channel's newest key this device holds and the invite lacks. */
    private async writeInviteCopies(serverId: string, code: string, secret: string, serverEpochs: ChannelEpochs[], report: RunReport): Promise<void> {
        const k = this.d.keys;
        if (!k.makeInviteCopy) return;
        const st = (await this.d.get(`/invites/${code}/key-copies/status`)) as { server_id?: string; channels?: string[]; copies?: { channel_id: string; epoch: number }[]; mode?: string } | null;
        if (!st || st.server_id !== serverId || mode(st.mode) === 'off') return;
        const have = new Map((st.copies ?? []).map((c) => [c.channel_id, c.epoch]));
        const byChannel = new Map(serverEpochs.map((c) => [c.channel_id, c.epochs]));
        const copies: { channel_id: string; epoch: number; ciphertext_b64: string }[] = [];
        for (const cid of st.channels ?? []) {
            const list = byChannel.get(cid) ?? [];
            if (!list.length) continue;
            const newest = list.reduce((a, b) => (b.epoch > a.epoch ? b : a));
            if ((have.get(cid) ?? 0) >= newest.epoch || !newest.fingerprint_b64) continue;
            const held = await k.listFingerprints(cid);
            if (held[newest.epoch] !== newest.fingerprint_b64) continue;
            const ct = await k.makeInviteCopy(secret, code, cid, newest.epoch);
            if (ct) copies.push({ channel_id: cid, epoch: newest.epoch, ciphertext_b64: ct });
        }
        if (!copies.length) return;
        const r = (await this.d.put(`/invites/${code}/key-copies`, { copies })) as { stored?: number } | null;
        report.copiesWritten += r?.stored ?? 0;
    }

    // ── the joiner ──────────────────────────────────────────────────────────

    /**
     * Right after POST invites/:code/accept succeeded: open the invite's key
     * copies, then walk history links. Never throws; whatever this does not
     * install, the normal sweep asks members for.
     */
    async afterJoin(serverId: string, code: string, secret: string): Promise<{ installed: number; failed: number }> {
        const out = { installed: 0, failed: 0 };
        const k = this.d.keys;
        if (!k.openInviteCopy) return out;
        try {
            const m = await this.modesFor(serverId);
            if (m.invite_keys === 'off') return out;
            const got = (await this.d.get(`/invites/${code}/key-copies`)) as { copies?: { channel_id: string; epoch: number; ciphertext_b64: string }[] } | null;
            if (!got?.copies?.length) return out;
            const epochs = ((await this.d.get(`/servers/${serverId}/key-epochs`)) as ChannelEpochs[] | null) ?? [];
            const info = new Map(epochs.flatMap((c) => c.epochs.map((e) => [`${c.channel_id}:${e.epoch}`, e] as const)));
            for (const c of got.copies) {
                const e = info.get(`${c.channel_id}:${c.epoch}`);
                if (!e?.fingerprint_b64) { out.failed++; continue; }
                const r = await k.openInviteCopy(secret, code, c.channel_id, c.epoch, c.ciphertext_b64, e.fingerprint_b64, rotatesAt(e.created_at));
                if (r === 'stored' || r === 'duplicate') out.installed++; else out.failed++;
            }
            if (m.history_links !== 'off') await this.historyLinks(serverId, epochs, { linksOpened: 0, linksWritten: 0, copiesWritten: 0 });
            if (m.server_key !== 'off') await this.deriveFromAnchor(serverId, epochs, { linksOpened: 0, linksWritten: 0, copiesWritten: 0 });
        } catch (e) {
            this.d.log?.(`[KeyFastPaths] afterJoin: ${String(e)}`);
        }
        return out;
    }
}
