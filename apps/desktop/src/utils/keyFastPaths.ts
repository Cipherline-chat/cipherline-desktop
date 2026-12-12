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
export interface FastPathModes { history_links: FastPathMode; invite_keys: FastPathMode }
export interface EpochInfo { epoch: number; fingerprint_b64: string | null; created_at: string }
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
const WEEK_MS = 7 * 86_400_000;

const OFF: FastPathModes = { history_links: 'off', invite_keys: 'off' };

function status(e: unknown): number | undefined {
    return (e as { response?: { status?: number } } | null)?.response?.status;
}
function rotatesAt(createdAt: string | undefined): string | undefined {
    const t = createdAt ? Date.parse(createdAt) : NaN;
    return Number.isFinite(t) ? new Date(t + WEEK_MS).toISOString() : undefined;
}
const mode = (v: unknown): FastPathMode => (v === 'side' || v === 'first' ? v : 'off');

export interface RunReport { linksOpened: number; linksWritten: number; copiesWritten: number }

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
            const modes = { history_links: mode(r?.history_links), invite_keys: mode(r?.invite_keys) };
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
        if (!m || (m.history_links !== 'first' && m.invite_keys !== 'first')) return Promise.resolve();
        return Promise.race([run.then(() => undefined), new Promise<void>((res) => setTimeout(res, FIRST_WAIT_MS))]);
    }

    async run(serverId: string, serverEpochs: ChannelEpochs[]): Promise<RunReport> {
        const report: RunReport = { linksOpened: 0, linksWritten: 0, copiesWritten: 0 };
        const m = await this.modesFor(serverId);
        if (m.history_links !== 'off') await this.historyLinks(serverId, serverEpochs, report);
        if (m.invite_keys !== 'off') await this.refreshOfficialCopies(serverId, serverEpochs, report);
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
        } catch (e) {
            this.d.log?.(`[KeyFastPaths] afterJoin: ${String(e)}`);
        }
        return out;
    }
}
