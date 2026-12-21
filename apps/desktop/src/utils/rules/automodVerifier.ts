/**
 * Automod on THIS device (moderation plan 5.3), the loop: claim flagged messages for the servers this moderator switched it on for, fetch
 * each one by id, check its signature and decrypt it HERE, re-run the signed rules (automodVerdict.ts), report what was found, and carry
 * out the result through the ordinary moderation routes. The server only ever sees ids, numbers and enums.
 *
 * All IO is injected, so the whole loop is unit-tested; automodVerifierHost.ts wires the real API, crypto and member list.
 *
 *  - Work arrives as a `server:automod_pending` poke (a new flag), when the device comes online / switches automod on, at the time the
 *    server says a flag leased to another device frees up (`retry_at`), and on a slow heartbeat that only self-heals a missed poke.
 *  - One drain per server at a time; a poke during a drain runs one more pass after it.
 *  - The report goes FIRST: only the device still holding the lease may act (409 LEASE_LOST = another device has it, stop).
 *  - A moderation route that says no (no permission, a protected member, a recent action by someone else) is skipped, never retried:
 *    the flag already records what was found and stays visible in the Mod inbox.
 */
import type { AutomodBypassAction, AutomodDecision, AutomodSettings, VerifierRules } from './automodVerdict';
import { decideAutomod, decisionActions } from './automodVerdict';

export interface AutomodClaimItem {
    alert_id: string; channel_id: string; message_id: string; attempts?: number;
    /** The server: the author's roles did not change from 10 minutes before the send until now. Missing = it could not tell. */
    author_roles_stable?: boolean;
    /** The author's roles as the server sees them at claim time. */
    author_roles?: string[];
}

export interface AutomodClaim {
    items: AutomodClaimItem[];
    waiting?: number;
    /** When the next flag leased to another device frees up (ISO), or null. */
    retry_at?: string | null;
    settings?: { allow_kick_ban?: boolean; bypass_action?: string; bypass_timeout_s?: number };
}

/** A history row, as `GET /channels/:cid/messages?ids=` serves it (ciphertext only). */
export interface AutomodRow {
    id: string;
    sender_user_id?: string | null;
    deleted?: boolean;
    ruleset_version?: number | null;
    [k: string]: unknown;
}

export interface AutomodReport {
    verdict: 'confirmed' | 'bypass' | 'not_confirmed' | 'gone' | 'unverifiable';
    rule_id?: string;
    version_used?: number;
    stamped_version?: number | null;
    delete?: boolean;
    edit_target_id?: string;
    actions?: Array<'timeout' | 'warn' | 'kick' | 'ban'>;
}

export type AutomodAction = { kind: 'timeout'; secs: number } | { kind: 'warn' } | { kind: 'kick' } | { kind: 'ban' };

export interface AutomodIo {
    claim(serverId: string): Promise<AutomodClaim>;
    /** `null` = the row does not exist (anymore). Throws on a network failure. */
    fetchRow(channelId: string, messageId: string): Promise<AutomodRow | null>;
    /** The decrypted, signature-checked content, or null when this device cannot open it. */
    decrypt(serverId: string, channelId: string, row: AutomodRow): Promise<unknown | null>;
    /** The rules this device runs for the server, loaded; null = not available right now (try later). */
    rules(serverId: string): Promise<VerifierRules | null>;
    author(serverId: string, userId: string): Promise<{ roles: readonly string[] | null; isOwner: boolean; isAdmin?: boolean; joinedAt?: number }>;
    report(serverId: string, alertId: string, body: AutomodReport): Promise<'ok' | 'lease_lost'>;
    act(serverId: string, userId: string, action: AutomodAction, reason: string): Promise<void>;
    schedule(fn: () => void, ms: number): () => void;
    now(): number;
    random(): number;
    log?(event: string, detail?: Record<string, unknown>): void;
}

export const AUTOMOD_HEARTBEAT_MS = 5 * 60_000;
const MAX_ROUNDS = 20;
const RETRY_JITTER_MS = 5_000;
const ERROR_BACKOFF_MS = 60_000;
const BYPASS_ACTIONS: readonly AutomodBypassAction[] = ['delete', 'delete_timeout', 'delete_kick', 'delete_ban'];

export function settingsFrom(s: AutomodClaim['settings']): AutomodSettings {
    const action = BYPASS_ACTIONS.includes(s?.bypass_action as AutomodBypassAction) ? s!.bypass_action as AutomodBypassAction : 'delete_timeout';
    const secs = typeof s?.bypass_timeout_s === 'number' && Number.isFinite(s.bypass_timeout_s) ? s.bypass_timeout_s : 3600;
    return { allowKickBan: s?.allow_kick_ban === true, bypassAction: action, bypassTimeoutSecs: secs };
}

/** The moderation calls a decision makes, in order. A ban needs nothing else; a kick needs no timeout. */
export function actionsFor(d: AutomodDecision): AutomodAction[] {
    if (d.ban) return [{ kind: 'ban' }];
    const out: AutomodAction[] = [];
    if (d.warn) out.push({ kind: 'warn' });
    if (d.kick) out.push({ kind: 'kick' });
    else if (d.timeoutSecs !== null) out.push({ kind: 'timeout', secs: d.timeoutSecs });
    return out;
}

export class AutomodVerifier {
    private readonly servers = new Set<string>();
    private readonly running = new Set<string>();
    private readonly again = new Set<string>();
    private readonly timers = new Map<string, () => void>();
    private stopped = false;
    private readonly io: AutomodIo;

    constructor(io: AutomodIo) { this.io = io; }

    /** The servers this device verifies for (its own opt-ins). A newly added server drains at once; a removed one stops. */
    setServers(ids: Iterable<string>): void {
        const next = new Set(ids);
        for (const s of [...this.servers]) if (!next.has(s)) { this.servers.delete(s); this.clearTimer(s); }
        for (const s of next) if (!this.servers.has(s)) { this.servers.add(s); this.poke(s); }
    }

    has(serverId: string): boolean { return this.servers.has(serverId); }

    /** A `server:automod_pending` poke, a reconnect, or a timer. */
    poke(serverId: string): void {
        if (this.stopped || !this.servers.has(serverId)) return;
        void this.drain(serverId);
    }

    stop(): void {
        this.stopped = true;
        for (const s of [...this.timers.keys()]) this.clearTimer(s);
        this.servers.clear();
    }

    private clearTimer(serverId: string): void {
        const cancel = this.timers.get(serverId);
        if (cancel) { cancel(); this.timers.delete(serverId); }
    }

    private wakeIn(serverId: string, ms: number): void {
        this.clearTimer(serverId);
        if (this.stopped || !this.servers.has(serverId)) return;
        const delay = Math.max(1_000, Math.min(AUTOMOD_HEARTBEAT_MS, Math.round(ms)));
        this.timers.set(serverId, this.io.schedule(() => { this.timers.delete(serverId); this.poke(serverId); }, delay));
    }

    private async drain(serverId: string): Promise<void> {
        if (this.running.has(serverId)) { this.again.add(serverId); return; }
        this.running.add(serverId);
        let next = AUTOMOD_HEARTBEAT_MS;
        try {
            for (let round = 0; round < MAX_ROUNDS && !this.stopped && this.servers.has(serverId); round++) {
                const rules = await this.io.rules(serverId).catch(() => null);
                if (!rules) { next = ERROR_BACKOFF_MS; return; }
                let claim: AutomodClaim;
                try { claim = await this.io.claim(serverId); } catch (e) { this.io.log?.('claim_failed', { error: String(e) }); next = ERROR_BACKOFF_MS; return; }
                const items = Array.isArray(claim.items) ? claim.items : [];
                if (items.length === 0) {
                    const at = claim.retry_at ? Date.parse(claim.retry_at) : NaN;
                    if (Number.isFinite(at)) next = Math.max(0, at - this.io.now()) + Math.floor(this.io.random() * RETRY_JITTER_MS);
                    return;
                }
                const settings = settingsFrom(claim.settings);
                for (const item of items) {
                    if (this.stopped || !this.servers.has(serverId)) return;
                    try { await this.process(serverId, item, rules, settings); }
                    catch (e) { this.io.log?.('item_failed', { alert_id: item.alert_id, error: String(e) }); }
                }
            }
            next = RETRY_JITTER_MS; // a long backlog: keep going shortly, in bounded passes
        } finally {
            this.running.delete(serverId);
            if (this.again.delete(serverId)) this.poke(serverId);
            else this.wakeIn(serverId, next);
        }
    }

    private async process(serverId: string, item: AutomodClaimItem, rules: VerifierRules, settings: AutomodSettings): Promise<void> {
        let row: AutomodRow | null;
        // A network failure reports nothing: the lease runs out and the flag is offered again (to this device or another).
        try { row = await this.io.fetchRow(item.channel_id, item.message_id); } catch { return; }
        if (!row || row.deleted === true) { await this.io.report(serverId, item.alert_id, { verdict: 'gone' }); return; }
        const authorId = typeof row.sender_user_id === 'string' ? row.sender_user_id : null;
        const content = authorId ? await this.io.decrypt(serverId, item.channel_id, row).catch(() => null) : null;
        if (!authorId || content === null) { await this.io.report(serverId, item.alert_id, { verdict: 'unverifiable' }); return; }

        const author = await this.io.author(serverId, authorId).catch(() => ({ roles: null, isOwner: false }));
        // The server's view of the author's roles wins over this device's member list, which may lag behind a change.
        const serverRoles = Array.isArray(item.author_roles) && item.author_roles.every((r) => typeof r === 'string') ? item.author_roles : null;
        const d = decideAutomod({
            channelId: item.channel_id, content,
            stampedVersion: typeof row.ruleset_version === 'number' ? row.ruleset_version : null,
            authorUserId: authorId, authorRoles: serverRoles ?? author.roles, authorIsOwner: author.isOwner,
            authorRolesStable: item.author_roles_stable === true && serverRoles !== null,
            ...('joinedAt' in author && author.joinedAt !== undefined ? { authorJoinedAt: author.joinedAt } : {}),
            ...('isAdmin' in author && author.isAdmin !== undefined ? { authorIsAdmin: author.isAdmin } : {}),
        }, rules, settings);

        const body: AutomodReport = { verdict: d.verdict, version_used: d.versionUsed, stamped_version: d.stampedVersion };
        if (d.ruleId) body.rule_id = d.ruleId;
        if (d.verdict === 'confirmed' || d.verdict === 'bypass') {
            body.delete = d.delete;
            if (d.editTargetId) body.edit_target_id = d.editTargetId;
            const acts = decisionActions(d);
            if (acts.length) body.actions = acts;
        }
        // Report first: it redacts (server-side) and proves this device still holds the flag. Only then act.
        if ((await this.io.report(serverId, item.alert_id, body)) === 'lease_lost') return;
        for (const a of actionsFor(d)) {
            try { await this.io.act(serverId, authorId, a, d.reason); }
            catch (e) { this.io.log?.('action_refused', { action: a.kind, error: String(e) }); }
        }
    }
}
