/**
 * The per-server rules runtime (moderation Phase 3b-1): load -> verify -> compile -> evaluate, with a cache that survives
 * restarts. PURE LOGIC with injected dependencies (API, cache, engine, clock), so every rule about trust lives here and is
 * unit-tested against the real WASM engine; the React hook (hooks/useServerRules.ts) and the UI only call this.
 *
 * TRUST RULES (docs/plans/mod-phase3-engine.md sections 4 and 10, plan 6.2):
 *  - a document is used only after the engine verified its Ed25519 signature against the signers the SERVER lists as
 *    currently allowed to publish (devices of members holding the right), its server id, its version and its chain;
 *  - a document that fails (tampered, unknown signer, signer no longer allowed, rolled back, forked, unchained) is REFUSED and
 *    the previous verified set keeps running; `state.unverified` carries the engine's code so moderators can be told
 *    "Couldn't verify the latest rules";
 *  - the highest version ever accepted is remembered (`highwater`), so the server cannot roll a client back or fork its chain;
 *  - the cache stores the SIGNED document and re-verifies it on load; nothing in the cache is trusted as-is;
 *  - a list that cannot be decrypted yet (keys still syncing) makes rules that use it fail closed on send ("Getting this
 *    server's rules...") and be skipped on receipt; it never silently drops the rule.
 */
import type {
    RuleClientPartRef, RuleEvalAuthor, RuleEvalContext, RuleEvalMessage, RuleEvalMode, RuleRecentEntry, RuleSetDocument, RuleSetMedia, RuleTrustedSigner, RuleVerdict,
} from '@cipherline/shared';
import { RULES_ENGINE_LEVEL, explicitActionFor, explicitBlurRequiredFor } from '@cipherline/shared';
import { RulesEngineError, type RuleSetHandle, type RulesEngine } from './index';

export type ListsFetch =
    | { kind: 'ok'; lists: Record<string, string[]> }
    /** Keys not synced yet, message not readable, or the fetch failed: try again later. */
    | { kind: 'unavailable' }
    /** Decrypted, but it does not match the hash the signed manifest binds (a swapped list): never used. */
    | { kind: 'mismatch' };

export interface RuleSetWire {
    version: number;
    hash?: string;
    engine_level?: number;
    doc?: RuleSetDocument;
    policy_channel_id?: string | null;
    pending_migration?: boolean;
}

export interface RulesApi {
    getRuleSet(etag: string | null): Promise<{ status: 200 | 304; etag: string | null; body?: RuleSetWire }>;
    getSigners(): Promise<RuleTrustedSigner[]>;
    getLists(policyChannelId: string, ref: RuleClientPartRef): Promise<ListsFetch>;
}

export interface CachedRules {
    doc: RuleSetDocument;
    lists: Record<string, string[]>;
    signers: RuleTrustedSigner[];
    highwater: { version: number; hash: string };
    etag: string | null;
}

export interface RulesCache {
    load(): CachedRules | null;
    save(c: CachedRules): void;
    clear(): void;
}

export type RulesPhase = 'idle' | 'loading' | 'ready' | 'none';

export interface RulesState {
    phase: RulesPhase;
    /** The version running now (0 = no rule set). */
    version: number;
    /** The engine's refusal code for the most recent document it would not use; null when the latest one verified. */
    unverified: string | null;
    /** True while a rule that uses a custom list is waiting for that list's keys. */
    listsPending: boolean;
    /** When (ms epoch) the current wait for the lists began; null when not waiting. The composer turns "Getting…" into an error + Retry after a while. */
    listsPendingSince?: number | null;
    /** The running set needs a newer engine for at least one rule. */
    engineTooOld: boolean;
}

export interface RulesRuntimeOptions {
    serverId: string;
    engine: RulesEngine;
    api: RulesApi;
    cache: RulesCache;
    now?: () => number;
    /**
     * What this device knows about an author in this server (unix seconds): the join date from the member list (any member), and the
     * account age (only the signed-in user's own). Omitted fields are unknown, never guessed.
     */
    authorFacts?: (userId: string) => { memberJoinedAt?: number; accountCreatedAt?: number } | null;
    /** The signed-in user's id, for `selfFactsMissing`. */
    selfUserId?: () => string | null;
}

const RECENT_PER_CHANNEL = 64;
const RECENT_WINDOW_SECS = 15 * 60;
/** Errors after which the document is simply not used and the cached set keeps running. */
const REFUSALS = new Set(['too_large', 'malformed', 'bad_schema', 'wrong_server', 'non_canonical', 'future_dated', 'unknown_signer', 'bad_key',
    'bad_signature', 'signer_lacks_permission', 'rollback', 'chain_broken', 'limit']);

/** Does `lists` lack a list that `doc` says lives in the encrypted policy message? (A cached set saved while the keys were still syncing.) */
export function clientListsMissing(doc: RuleSetDocument, lists: Record<string, string[]>): boolean {
    return doc.lists.some(l => l.source === 'client_part' && !Array.isArray(lists[l.id]));
}

export class RulesRuntime {
    private handle: RuleSetHandle | null = null;
    private doc: RuleSetDocument | null = null;
    private highwater: { version: number; hash: string } | null = null;
    private etag: string | null = null;
    private signers: RuleTrustedSigner[] = [];
    private lists: Record<string, string[]> = {};
    private listsPendingFor: string | null = null;
    private policyChannelId: string | null = null;
    private inflight: Promise<void> | null = null;
    /** `mentions`: unique people / roles the message mentioned, read by a `mentions` rule's window (an additive field the engine understands; the shared type predates it). */
    private readonly recent = new Map<string, Array<RuleRecentEntry & { mentions?: number }>>();
    private readonly listeners = new Set<() => void>();
    private snapshot: RulesState = { phase: 'idle', version: 0, unverified: null, listsPending: false, engineTooOld: false };
    private readonly now: () => number;
    private readonly o: RulesRuntimeOptions;

    constructor(options: RulesRuntimeOptions) {
        this.o = options;
        this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
    }

    // ------------------------------------------------------------------ state

    getState(): RulesState { return this.snapshot; }
    subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
    getDocument(): RuleSetDocument | null { return this.doc; }
    /** The policy channel. After a restart the server's answer is a bare 304, so fall back to the one the SIGNED document names. */
    getPolicyChannelId(): string | null { return this.policyChannelId ?? this.doc?.client_part?.channel_id ?? null; }
    /**
     * The verified document's `media` asks (see RuleSetMedia), or null. Honoured only when the signing device belongs to a member the server
     * lists with the safety right: the engine's own permission check looks at rule categories and cannot see this field, so a signer who only
     * holds automations (once the two rights are split) cannot switch a media preference on for everyone.
     */
    getMedia(): RuleSetMedia | null {
        const d = this.doc;
        if (!d || !d.media || typeof d.media !== 'object' || Array.isArray(d.media)) return null;
        const who = this.signers.find(s => s.user_id === d.signer.user_id && s.device_id === d.signer.device_id);
        return who && who.can_manage_safety !== false ? d.media : null;
    }

    /** Does this server ask members' apps to blur explicit images in `channelId`? `null` channel = shown outside a channel (see explicitBlurRequiredFor). */
    explicitBlurRequired(channelId: string | null | undefined): boolean {
        return explicitBlurRequiredFor(this.getMedia(), channelId);
    }

    /** Is the server's explicit-image ask in `channelId` to BLOCK (not just blur)? False when there is no ask. An unknown action reads as blur. */
    explicitBlurBlocks(channelId: string | null | undefined): boolean {
        return explicitActionFor(this.getMedia(), channelId) === 'block';
    }

    /** The decrypted lists the running set uses (moderators' editor reads the custom words back from here). */
    getLists(): Record<string, string[]> { return this.lists; }

    private publish(patch: Partial<RulesState>): void {
        const next = { ...this.snapshot, ...patch };
        // Stamp when a wait for the lists starts (kept while it continues), clear it when it ends.
        if (!next.listsPending) next.listsPendingSince = null;
        else if (!this.snapshot.listsPending || next.listsPendingSince == null) next.listsPendingSince = this.snapshot.listsPendingSince ?? Date.now();
        this.snapshot = next;
        for (const l of this.listeners) { try { l(); } catch { /* a listener must never break the runtime */ } }
    }

    /** What every channel post must declare (the server compares these numbers; it never sees what was checked). */
    declare(): { ruleset_version: number; engine_level: number } {
        return { ruleset_version: this.snapshot.version, engine_level: RULES_ENGINE_LEVEL };
    }

    /**
     * Free the compiled set (the engine holds at most 8 per thread) while keeping the verified document, signers and lists:
     * the next `evaluate` recompiles it. The registry suspends the least recently used servers so a member of many servers
     * never hits the handle limit.
     */
    suspend(): void {
        this.handle?.dispose();
        this.handle = null;
    }

    dispose(): void {
        this.handle?.dispose();
        this.handle = null;
        this.listeners.clear();
    }

    // ------------------------------------------------------------------ load from cache (cold start)

    /** Re-verify the cached signed document with the cached signers. A failure drops the cache and nothing is enforced until the next fetch. */
    init(): void {
        const c = this.o.cache.load();
        if (!c) { this.publish({ phase: 'idle' }); return; }
        try {
            this.highwater = c.highwater;
            this.etag = c.etag;
            this.signers = c.signers;
            this.lists = c.lists;
            this.adopt(c.doc, c.signers, c.lists, /* alreadyAccepted */ true);
            // A set cached while its lists were still waiting for keys: keep waiting (and retrying) after a restart. Without this the
            // flag lived only in memory, the next fetch was a 304, and the composer said "Getting this server's rules..." forever.
            if (clientListsMissing(c.doc, c.lists)) {
                this.listsPendingFor = c.doc.client_part?.hash ?? '';
                this.publish({ listsPending: true });
            }
        } catch (e) {
            this.handle = null; this.doc = null; this.highwater = null; this.etag = null;
            this.o.cache.clear();
            this.publish({ phase: 'idle', version: 0, unverified: e instanceof RulesEngineError ? e.code : 'error' });
        }
    }

    // ------------------------------------------------------------------ refresh from the server

    /** Fetch, verify, swap. Safe to call often (ETag / single flight). Never throws: a failure keeps the running set. */
    refresh(force = false): Promise<void> {
        if (this.inflight) return this.inflight;
        this.inflight = this.doRefresh(force).catch(() => undefined).finally(() => { this.inflight = null; });
        return this.inflight;
    }

    private async doRefresh(force: boolean): Promise<void> {
        if (!this.handle) this.publish({ phase: 'loading' });
        const r = await this.o.api.getRuleSet(force ? null : this.etag);
        if (r.status === 304) {
            // Unchanged document: but lists may still be pending (keys arrived since): retry them.
            if ((this.listsPendingFor !== null || this.snapshot.listsPending) && this.doc) await this.retryLists();
            if (!this.handle) this.publish({ phase: this.doc ? 'ready' : 'none' });
            return;
        }
        const body = r.body;
        if (!body || body.version === 0 || !body.doc) {
            // The server has no rule set. A set we already trusted does not vanish on the server's say-so alone only if it was
            // rolled back (highwater): a version-0 answer after we saw >= 1 is a refusal, not a deletion.
            if (this.highwater && this.highwater.version >= 1) { this.publish({ unverified: 'rollback', phase: this.handle ? 'ready' : 'none' }); return; }
            this.etag = r.etag;
            this.publish({ phase: 'none', version: 0, unverified: null, listsPending: false, engineTooOld: false });
            return;
        }
        this.policyChannelId = body.policy_channel_id ?? this.policyChannelId;
        let signers: RuleTrustedSigner[];
        try { signers = await this.o.api.getSigners(); } catch { signers = this.signers; }
        const doc = body.doc;
        let lists = this.lists;
        const needsLists = doc.lists.some(l => l.source === 'client_part');
        let listsPending = false;
        if (needsLists && doc.client_part && this.policyChannelId) {
            const got = await this.o.api.getLists(this.policyChannelId, doc.client_part);
            if (got.kind === 'ok') lists = got.lists;
            else { listsPending = true; if (got.kind === 'mismatch') lists = {}; else if (this.doc?.client_part?.hash !== doc.client_part.hash) lists = {}; }
        } else if (needsLists) listsPending = true;
        try {
            this.adopt(doc, signers, lists, false);
            this.etag = r.etag;
            this.listsPendingFor = listsPending ? (doc.client_part?.hash ?? '') : null;
            this.publish({ listsPending });
            this.persist();
        } catch (e) {
            if (e instanceof RulesEngineError && REFUSALS.has(e.code)) {
                // Keep running whatever we had; tell the UI so moderators can be told "Couldn't verify the latest rules".
                this.publish({ unverified: e.code, phase: this.handle ? 'ready' : 'none' });
                return;
            }
            throw e;
        }
    }

    /** Lists were not readable yet (keys syncing). Try again; on success recompile the SAME verified document. */
    async retryLists(): Promise<void> {
        const doc = this.doc;
        const channelId = this.getPolicyChannelId();
        if (!doc?.client_part || !channelId) return;
        const got = await this.o.api.getLists(channelId, doc.client_part);
        if (got.kind !== 'ok') return;
        this.lists = got.lists;
        this.adopt(doc, this.signers, got.lists, true);
        this.listsPendingFor = null;
        this.publish({ listsPending: false });
        this.persist();
    }

    // ------------------------------------------------------------------ verify + compile

    /**
     * Verify and compile `doc`, swap it in, and advance the highwater. Throws RulesEngineError BEFORE touching the running set
     * when the engine refuses it. `alreadyAccepted`: the same document we already accepted (cache load / lists arrived late):
     * its signature is re-verified but the anti-rollback check compares against the version just BEFORE it.
     */
    private adopt(doc: RuleSetDocument, signers: RuleTrustedSigner[], lists: Record<string, string[]>, alreadyAccepted: boolean): void {
        const engine = this.o.engine;
        const hash = engine.contentHash(doc);
        const hw = this.highwater;
        let cached: { version: number; hash: string } | null = hw;
        if (hw) {
            if (doc.version < hw.version) throw new RulesEngineError('rollback', 'a rule set older than the newest one this device accepted');
            if (doc.version === hw.version) {
                if (hash !== hw.hash) throw new RulesEngineError('rollback', 'a different document for a version this device already accepted');
                cached = null; // the very document we accepted: re-verify the signature, nothing to roll back
            }
        }
        void alreadyAccepted;
        const handle = engine.load(doc, {
            expected_server_id: this.o.serverId, signers, cached, chain: 'allow_forward_gap', now: this.now(),
        }, lists);
        const old = this.handle;
        this.handle = handle;
        this.doc = doc;
        this.signers = signers;
        this.lists = lists;
        this.highwater = { version: doc.version, hash };
        old?.dispose();
        this.publish({
            phase: 'ready', version: doc.version, unverified: null,
            engineTooOld: handle.info.engine_too_old, listsPending: this.snapshot.listsPending,
        });
    }

    private persist(): void {
        if (!this.doc || !this.highwater) return;
        try { this.o.cache.save({ doc: this.doc, lists: this.lists, signers: this.signers, highwater: this.highwater, etag: this.etag }); }
        catch { /* the cache is an optimisation: never fail enforcement for it */ }
    }

    // ------------------------------------------------------------------ evaluate

    /** A handle trapped (a Rust panic) or was invalidated: rebuild from what we hold. Returns false if there is nothing to rebuild. */
    private rebuild(): boolean {
        if (!this.doc) return false;
        try {
            this.highwater = this.highwater ? { ...this.highwater } : null;
            this.adopt(this.doc, this.signers, this.lists, true);
            return true;
        } catch { this.handle = null; return false; }
    }

    private ctx(channelId: string, author?: RuleEvalAuthor) {
        return { channel_id: channelId, now: this.now(), author: this.withFacts(author), recent: this.recent.get(channelId) ?? [] };
    }

    /**
     * Fill in the join date / account age this device knows. The engine treats a missing fact as "the condition holds", so a "newer
     * than 1 day" rule hit every member whose join date nobody sent. Facts the caller already set are kept.
     */
    private withFacts(author?: RuleEvalAuthor): RuleEvalAuthor | undefined {
        const f = author?.user_id ? this.o.authorFacts?.(author.user_id) : null;
        if (!author || !f) return author;
        return {
            ...author,
            ...(author.member_joined_at === undefined && f.memberJoinedAt !== undefined ? { member_joined_at: f.memberJoinedAt } : {}),
            ...(author.account_created_at === undefined && f.accountCreatedAt !== undefined ? { account_created_at: f.accountCreatedAt } : {}),
        };
    }

    /**
     * True while `author` is the signed-in user and a fact an age rule needs is not known on this device yet. Judging the message now
     * would block a long-time member, so callers wait ("getting the rules ready") instead.
     */
    selfFactsMissing(author?: RuleEvalAuthor): boolean {
        if (!author?.user_id || author.user_id !== this.o.selfUserId?.()) return false;
        const needs = (t: string) => !!this.doc?.rules.some(r => r.conditions?.some(c => c.type === t));
        const a = this.withFacts(author)!;
        return (needs('member_age') && a.member_joined_at === undefined) || (needs('account_age') && a.account_created_at === undefined);
    }

    /**
     * Evaluate one message. `null` = no rule set (nothing to enforce) or the engine misbehaved (a bug, never a verdict:
     * the server floor and every receiver remain the backstop). Never throws.
     */
    evaluate(channelId: string, message: RuleEvalMessage, mode: RuleEvalMode, author?: RuleEvalAuthor): RuleVerdict | null {
        return this.run(() => this.ctx(channelId, author), message, mode);
    }

    /**
     * How OTHER members' apps judge one of your own messages ("Others see this message as hidden"): `on_receipt` with an empty
     * recent-message window. A receiver never remembers other people's messages (only what it sent itself), so it never counts your
     * repeats; judging with THIS device's window counted the message itself plus everything you sent after it and told the sender a
     * repeated message was hidden from everyone while nobody else hid it (server settings audit 2026-12-19). Never throws.
     */
    evaluateAsReceiver(channelId: string, message: RuleEvalMessage, author?: RuleEvalAuthor): RuleVerdict | null {
        return this.run(() => ({ channel_id: channelId, now: this.now(), author: this.withFacts(author), recent: [] }), message, 'on_receipt');
    }

    /**
     * Automod on a moderator's device (utils/rules/automodVerdict.ts): the same verified set, but with NO recent-message window (a
     * re-check must not depend on what this device happened to see) and the owner's content kick / ban opt-in. Never throws.
     */
    evaluateForVerifier(channelId: string, message: RuleEvalMessage, mode: RuleEvalMode, author: RuleEvalAuthor, allowKickBan: boolean): RuleVerdict | null {
        return this.run(() => ({ channel_id: channelId, now: this.now(), author: this.withFacts(author), recent: [], allow_content_kick_ban: allowKickBan }), message, mode);
    }

    /**
     * Is posting ANYTHING in `channelId` on hold because the rules cannot be run here yet? 'lists' = a custom list is still waiting for
     * its key; 'update' = a rule needs a newer app. Text-independent (a fail-closed rule covers the whole channel), so stickers, GIFs,
     * files and reactions are held exactly like text. null = nothing held (a Block match is per message and is not a hold).
     */
    channelHold(channelId: string, author?: RuleEvalAuthor): 'lists' | 'update' | null {
        if (this.selfFactsMissing(author)) return 'lists';
        const v = this.evaluate(channelId, { text: '' }, 'pre_send', author);
        if (!v || v.outcome !== 'fail_closed') return null;
        return v.fail_closed.some(f => f.reason.startsWith('unsupported')) ? 'update' : 'lists';
    }

    /** A rule's name in the running set (for the audit / timeout reason), or null. */
    ruleName(ruleId: string): string | null {
        const r = this.doc?.rules.find(x => x.id === ruleId);
        return typeof r?.name === 'string' && r.name.trim() ? r.name : null;
    }

    private run(ctx: () => RuleEvalContext, message: RuleEvalMessage, mode: RuleEvalMode): RuleVerdict | null {
        // A suspended runtime (see `suspend`) keeps its verified document and recompiles on first use.
        if (!this.handle && this.doc && !this.rebuild()) return null;
        if (!this.handle) return null;
        try {
            if (!this.handle.alive && !this.rebuild()) return null;
            return this.handle.evaluate(ctx(), message, mode);
        } catch (e) {
            if (e instanceof RulesEngineError && (e.code === 'engine_trapped' || e.code === 'unknown_handle')) this.rebuild();
            return null;
        }
    }

    /** Remember a message for the duplicate-spam window (`recent`): fingerprint only, never the text. */
    noteMessage(channelId: string, authorId: string, text: string, at: number = this.now(), mentions = 0): void {
        let fp: string | null = null;
        try { fp = this.o.engine.fingerprint(text); } catch { fp = null; }
        // A message with no text but mentions still counts toward a mention flood (an empty fingerprint never matches a repeated-message rule).
        if (!fp && mentions <= 0) return;
        const list = (this.recent.get(channelId) ?? []).filter(e => at - e.at <= RECENT_WINDOW_SECS);
        list.push({ author_id: authorId, fingerprint: fp ?? '', at, ...(mentions > 0 ? { mentions } : {}) });
        this.recent.set(channelId, list.slice(-RECENT_PER_CHANNEL));
    }
}
