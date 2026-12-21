/**
 * The app-wide home of the per-server rules runtimes (moderation Phase 3b-1): creates them with the REAL adapters (axios + the
 * rules endpoints, secureLocalStore for the encrypted cache, the Electron bridge for channel crypto), keeps at most a few
 * compiled sets alive (the engine holds 8 per thread), and stamps every channel post with `ruleset_version` + `engine_level`
 * through ONE axios interceptor so no send path can forget to.
 *
 * Everything with logic is in rulesRuntime.ts / policyLists.ts / rulesPublish.ts (unit-tested); this file is wiring.
 */
import axios from 'axios';
import type { RuleEvalAuthor, RuleEvalMessage, RuleSetDocument, RuleTrustedSigner } from '@cipherline/shared';
import { RULES_ENGINE_LEVEL } from '@cipherline/shared';
import { apiUrl } from '../apiPath';
import secureLocalStore from '../secureLocalStore';
import { loadRulesEngine, type RulesEngine } from './index';
import { RulesRuntime, type CachedRules, type ListsFetch, type RuleSetWire, type RulesApi, type RulesCache } from './rulesRuntime';
import { readLists, policyMessageBody, type PolicyCrypto, type PolicyRow } from './policyLists';
import type { PublishIo } from './rulesPublish';
import { composerNote, type ComposerNote } from './rulesCopy';
import { peekRoster } from '../serverRosterCache';

export const RULES_CACHE_KEY_PREFIX = 'cl_rules_cache_v1_';
/** Fired when the server refused a send for a rules reason: detail = { code, message, serverId? }. */
export const RULES_SEND_REFUSED_EVENT = 'cipherline:rules-send-refused';
/**
 * The rule-set version a send path CHECKED a text message against, carried on the POST body under a symbol (JSON drops it, so it never
 * reaches the server as a field). The interceptor declares this version instead of whatever the runtime holds by the time the request
 * leaves: a message checked at version 3 and posted after the set moved to 4 is then refused (409 RULESET_STALE) and checked again,
 * never stamped with a version it was not checked against. That equality is what lets a moderator's automod device say "sent from a
 * modified app" (utils/rules/automodVerdict.ts) without ever accusing an unmodified one.
 */
export const RULES_CHECKED_VERSION: unique symbol = Symbol('cl.rulesCheckedVersion');

/** Tag a channel POST body with the version its text was checked against (no-op for `undefined`). Returns the same object. */
export function markRulesChecked<T extends object>(body: T, version: number | undefined): T {
    if (typeof version === 'number' && Number.isSafeInteger(version) && version >= 0) (body as Record<symbol, unknown>)[RULES_CHECKED_VERSION] = version;
    return body;
}
const MAX_COMPILED = 5;

interface Session { token: string; userId: string; deviceId: string }
let session: Session | null = null;
/** The signed-in account's creation time (unix seconds), for rules that look at account age. Set by RulesHost. */
let accountCreatedAt: number | undefined;
export function setRulesAccountCreatedAt(iso: string | null | undefined): void {
    const t = iso ? Date.parse(iso) : NaN;
    accountCreatedAt = Number.isFinite(t) ? Math.floor(t / 1000) : undefined;
}
/** What this device knows about `userId` in a server: join date from the cached member list; account age only for the signed-in user. */
function authorFactsFor(serverId: string, userId: string): { memberJoinedAt?: number; accountCreatedAt?: number } {
    const joined = Date.parse(peekRoster(serverId)?.members.find(m => m.user_id === userId)?.joined_at ?? '');
    return {
        ...(Number.isFinite(joined) ? { memberJoinedAt: Math.floor(joined / 1000) } : {}),
        ...(session && userId === session.userId && accountCreatedAt !== undefined ? { accountCreatedAt } : {}),
    };
}
let engine: RulesEngine | null = null;
const runtimes = new Map<string, RulesRuntime>();
const lru: string[] = [];
const channelToServer = new Map<string, string>();
let keyEnsurer: ((serverId: string, channelId: string, epoch?: number) => Promise<void>) | null = null;
/**
 * True once the API answered `GET servers/:sid/ruleset` (200 or 304). An API that has server rules always does, even for a server with no
 * rule set (version 0). One without them (an API older than moderation, e.g. a staging build signed in against prod) has no such route,
 * and its channel-message DTO rejects the unknown `ruleset_version` / `engine_level` fields with a 400 on EVERY send. So the interceptor
 * declares nothing until the API has shown it understands the declaration.
 */
let rulesApiConfirmed = false;

export function bindRulesSession(s: Session | null): void {
    if (!s || !session || s.userId !== session.userId) {
        for (const r of runtimes.values()) r.dispose();
        runtimes.clear();
        lru.length = 0;
    }
    session = s;
}

export function getRulesSession(): Session | null { return session; }
export function noteServerChannels(serverId: string, channelIds: readonly string[]): void { for (const c of channelIds) channelToServer.set(c, serverId); }
export function serverOfChannel(channelId: string): string | null { return channelToServer.get(channelId) ?? null; }
export function setPolicyKeyEnsurer(fn: ((serverId: string, channelId: string, epoch?: number) => Promise<void>) | null): () => void {
    keyEnsurer = fn;
    return () => { if (keyEnsurer === fn) keyEnsurer = null; };
}

const auth = (): { headers: { Authorization: string } } => ({ headers: { Authorization: `Bearer ${session?.token ?? ''}` } });
/**
 * Every rules READ gives up after this long. axios has no default timeout, so one hung request used to leave the runtime "loading" for
 * good: the single-flight refresh never settled, every later refresh joined it, and a send waiting on `ready()` waited forever.
 */
export const RULES_FETCH_TIMEOUT_MS = 15_000;

// ------------------------------------------------------------------------------------------------ adapters

function cacheFor(serverId: string): RulesCache {
    const key = `${RULES_CACHE_KEY_PREFIX}${serverId}`;
    return {
        load() {
            try { const raw = secureLocalStore.getItem(key); return raw ? JSON.parse(raw) as CachedRules : null; } catch { return null; }
        },
        save(c) { secureLocalStore.setItem(key, JSON.stringify(c)); },
        clear() { try { secureLocalStore.removeItem(key); } catch { /* best effort */ } },
    };
}

/** The Electron channel crypto, for the policy channel only. */
export const policyCrypto: PolicyCrypto = {
    encrypt: (contentJson, channelId) => window.electronAPI!.encryptChannelMessage(contentJson, channelId, { user_id: session?.userId, device_id: session?.deviceId }),
    decrypt: (row, channelId) => window.electronAPI!.decryptChannelMessage({
        channel_id: channelId, epoch: row.epoch, nonce_b64: row.nonce_b64, ciphertext_b64: row.ciphertext_b64, signature_b64: row.signature_b64,
        sender_identity_pub_b64: row.sender_identity_pub_b64 ?? '', message_id: row.id, sender_user_id: row.sender_user_id ?? null,
        sender_device_id: row.sender_device_id, created_at: row.created_at ?? null,
    }),
};

function apiFor(serverId: string): RulesApi {
    return {
        async getRuleSet(etag) {
            const r = await axios.get(apiUrl`/servers/${serverId}/ruleset`, {
                headers: { ...auth().headers, ...(etag ? { 'If-None-Match': etag } : {}) },
                timeout: RULES_FETCH_TIMEOUT_MS,
                validateStatus: s => (s >= 200 && s < 300) || s === 304,
            });
            rulesApiConfirmed = true;
            const tag = (r.headers?.etag as string | undefined) ?? null;
            return r.status === 304 ? { status: 304, etag: tag ?? etag } : { status: 200, etag: tag, body: r.data as RuleSetWire };
        },
        async getSigners() {
            const r = await axios.get(apiUrl`/servers/${serverId}/ruleset/signers`, { ...auth(), timeout: RULES_FETCH_TIMEOUT_MS });
            return (r.data?.signers ?? []) as RuleTrustedSigner[];
        },
        async getLists(policyChannelId, ref): Promise<ListsFetch> {
            return readLists({
                crypto: policyCrypto, channelId: policyChannelId, ref, serverId,
                fetchRow: async (messageId) => {
                    const r = await axios.get(apiUrl`/channels/${policyChannelId}/messages`, { ...auth(), params: { ids: messageId, limit: 1 }, timeout: RULES_FETCH_TIMEOUT_MS });
                    const rows = Array.isArray(r.data) ? r.data as PolicyRow[] : [];
                    return rows.find(x => x.id === messageId) ?? null;
                },
            });
        },
    };
}

// ------------------------------------------------------------------------------------------------ lifecycle

export async function getRulesEngine(): Promise<RulesEngine> {
    return engine ??= await loadRulesEngine();
}

const createdListeners = new Set<(serverId: string) => void>();
/** Tell `fn` whenever a runtime is created for any server (a hook that peeked too early and found none attaches then). Returns the unsubscribe. */
export function onRuntimeCreated(fn: (serverId: string) => void): () => void {
    createdListeners.add(fn);
    return () => { createdListeners.delete(fn); };
}
function announceCreated(serverId: string): void {
    for (const l of createdListeners) { try { l(serverId); } catch { /* a listener must never break the registry */ } }
}

export function peekRuntime(serverId: string): RulesRuntime | null { return runtimes.get(serverId) ?? null; }
export function peekRuntimeForChannel(channelId: string): RulesRuntime | null {
    const sid = channelToServer.get(channelId);
    return sid ? runtimes.get(sid) ?? null : null;
}

function touch(serverId: string): void {
    const i = lru.indexOf(serverId);
    if (i >= 0) lru.splice(i, 1);
    lru.push(serverId);
    while (lru.length > MAX_COMPILED) runtimes.get(lru.shift()!)?.suspend();
}

/** Create (once) and warm the runtime for a server: cache first (offline start enforces), then the network. */
export async function openRulesRuntime(serverId: string): Promise<RulesRuntime | null> {
    if (!session) return null;
    let rt = runtimes.get(serverId);
    if (!rt) {
        let e: RulesEngine;
        try { e = await getRulesEngine(); } catch { return null; } // a module that cannot be built: no enforcement, the server floor still applies
        try { await secureLocalStore.whenAccountReady(); } catch { /* cold store: cache simply misses */ }
        rt = runtimes.get(serverId) ?? new RulesRuntime({ serverId, engine: e, api: apiFor(serverId), cache: cacheFor(serverId), authorFacts: (u) => authorFactsFor(serverId, u), selfUserId: () => session?.userId ?? null });
        if (!runtimes.has(serverId)) { runtimes.set(serverId, rt); rt.init(); announceCreated(serverId); }
    }
    touch(serverId);
    void rt.refresh();
    return rt;
}

/** A member whose rule set waits for its custom lists asks for the policy channel's key (the same request any channel key uses). Best effort. */
export async function requestPolicyKey(serverId: string): Promise<void> {
    const rt = runtimes.get(serverId);
    const cid = rt?.getPolicyChannelId();
    if (!cid || !keyEnsurer) return;
    // The epoch the SIGNED manifest says the lists were written at: a device that holds only a newer key still cannot read them.
    const epoch = rt?.getDocument()?.client_part?.epoch;
    try { await keyEnsurer(serverId, cid, typeof epoch === 'number' ? epoch : undefined); } catch { /* still syncing: the retry loop tries again */ }
}

/**
 * Make sure THIS device holds a hidden keyed channel's sender key (mint if nobody ever did, else pull + ask), through the same ensurer the policy
 * channel uses. Rejects while the keys are still syncing. Used by the appeals drop box (the `mod_inbox` channel); only moderators are ever sent it.
 */
export async function ensureHiddenChannelKey(serverId: string, channelId: string): Promise<void> {
    if (!keyEnsurer) throw new Error('no key ensurer');
    await keyEnsurer(serverId, channelId);
}

/**
 * The composer's Retry while the rules are held: ask for the policy channel's key again, try the lists, then refetch the set.
 * Resolves either way (the state the composer reads says whether it worked).
 */
export async function retryRulesNow(serverId: string): Promise<void> {
    const rt = runtimes.get(serverId);
    if (!rt) { await openRulesRuntime(serverId).catch(() => null); return; }
    await requestPolicyKey(serverId);
    await rt.retryLists().catch(() => undefined);
    await rt.refresh(true).catch(() => undefined);
}

/**
 * Policy-channel keys may just have been installed (a key delivery landed): if this server's rules are waiting for their custom lists,
 * try them NOW instead of at the next timer tick. Cheap when nothing is pending. Never throws.
 */
export function onPolicyKeysMayHaveArrived(serverId: string): void {
    const rt = runtimes.get(serverId);
    if (rt?.getState().listsPending) void rt.retryLists().catch(() => undefined);
}

export function closeRulesRuntime(serverId: string): void {
    runtimes.get(serverId)?.dispose();
    runtimes.delete(serverId);
    const i = lru.indexOf(serverId);
    if (i >= 0) lru.splice(i, 1);
}

/** A `server:ruleset` poll trigger: refetch after a random 0-10 s so a large server does not stampede the API. */
export function onRulesetChanged(serverId: string, jitterMs: number = Math.floor(Math.random() * 10_000)): void {
    const rt = runtimes.get(serverId);
    if (!rt) return; // not a server we are watching: its next open fetches
    setTimeout(() => { void rt.refresh(true); }, jitterMs);
}

/** Tell the moderators this device hid a message under a server rule: ids only (no rule, no text). Best effort, never throws. */
export function flagMessageForMods(serverId: string, channelId: string, messageId: string): void {
    if (!session) return;
    void axios.post(apiUrl`/servers/${serverId}/mod-alerts`, { channel_id: channelId, message_id: messageId }, auth()).catch(() => undefined);
}

/**
 * The IO a moderator's device needs to publish (see rulesPublish.ts). `via: 'mcp'` labels the audited publish request as made for an
 * AI-assistant-proposed change the user approved (`X-Cipherline-Via`, a label only: apps/api/src/common/request-via.ts).
 */
export function publishIoFor(serverId: string, opts: { via?: 'mcp' } = {}): PublishIo {
    return {
        async ensurePolicyChannel() {
            const r = await axios.post(apiUrl`/servers/${serverId}/ruleset/policy-channel`, {}, auth());
            return { channel_id: r.data.channel_id as string };
        },
        async ensurePolicyKey(channelId) {
            if (!keyEnsurer) throw new Error('no key ensurer');
            await keyEnsurer(serverId, channelId);
        },
        async postPolicyMessage(channelId, enc) {
            const r = await axios.post(apiUrl`/channels/${channelId}/messages`, policyMessageBody(session?.deviceId, enc), { headers: { ...auth().headers, 'x-device-id': session?.deviceId ?? '' } });
            return { id: r.data.id as string };
        },
        async signBytes(bytesB64) {
            return (await window.electronAPI?.signRuleSet?.(bytesB64)) ?? null;
        },
        async putRuleSet(doc: RuleSetDocument) {
            try {
                const a = auth();
                const r = await axios.put(apiUrl`/servers/${serverId}/ruleset`, { doc }, opts.via ? { headers: { ...a.headers, 'X-Cipherline-Via': opts.via } } : a);
                return { ok: true as const, version: r.data.version as number, hash: r.data.hash as string };
            } catch (e) {
                const res = (e as { response?: { status?: number; data?: { code?: string; version?: number; hash?: string | null } } }).response;
                if (res?.status === 409 && res.data?.code === 'RULESET_CONFLICT') return { ok: false as const, code: 'conflict' as const, current: { version: res.data.version ?? 0, hash: res.data.hash ?? null } };
                if (res?.status === 400) return { ok: false as const, code: 'invalid' as const };
                if (res?.status === 503 && res.data?.code === 'MIGRATION_PENDING') return { ok: false as const, code: 'pending_migration' as const };
                return { ok: false as const, code: 'error' as const };
            }
        },
    };
}

// ------------------------------------------------------------------------------------------------ the axios interceptor

const POST_RE = /\/channels\/([0-9a-fA-F-]{36})\/messages$/;
let installed = false;

/**
 * Check a TEXT message the way the composer does, right before a path other than the composer sends it (a retry of a failed message, a
 * notification quick reply). `null` = this server's rules are not running here (nothing to check; the interceptor declares as usual).
 * Otherwise `note` is the composer's refusal (null = may send) and `version` is what the POST must declare via `markRulesChecked`.
 */
export async function checkTextForSend(serverId: string, channelId: string, displayText: string, mentions: RuleEvalMessage['mentions'], author: RuleEvalAuthor): Promise<{ note: ComposerNote | null; version: number } | null> {
    const rt = runtimes.get(serverId);
    if (!rt) return null;
    // Not loaded yet: load it first, exactly as the interceptor would before declaring (never declare a version nothing was checked against).
    if (rt.getState().phase === 'idle' || rt.getState().phase === 'loading') await rt.refresh().catch(() => undefined);
    // Read the version and evaluate in the same synchronous step, so both name the same set.
    const version = rt.getState().version;
    if (version === 0) return { note: null, version };
    // Own join date / account age not known on this device yet: a verdict would be wrong (blocks a long-time member), so check nothing.
    if (rt.selfFactsMissing(author)) return null;
    const verdict = rt.evaluate(channelId, { text: displayText, ...(mentions ? { mentions } : {}) }, 'pre_send', author);
    return { note: composerNote(verdict), version };
}

/**
 * Every plain channel message declares the rule-set version and engine level it was checked against (the server compares
 * numbers; it never sees what was checked). An EDIT declares them too: the server does not gate edits on them, but it stores the
 * version on the edit row so a moderator's automod device re-checks the new text against the rules the editor's app had. Deletes
 * and reactions carry no text and are left alone. A 409
 * RULESET_STALE refreshes the set so the user's next send is checked against the current one; the refusal codes the server
 * can answer (RULES_NOT_ACCEPTED, RULESET_ENGINE_TOO_OLD, RULESET_STALE) are announced for the UI as one window event.
 */
export function installRulesAxiosInterceptor(): void {
    if (installed) return;
    installed = true;
    axios.interceptors.request.use(async (config) => {
        try {
            if ((config.method ?? '').toLowerCase() !== 'post') return config;
            const m = POST_RE.exec((config.url ?? '').split('?')[0]);
            const data = config.data;
            const action = !data || typeof data !== 'object' || Array.isArray(data) ? undefined : (data as Record<string, unknown>).action_type;
            if (!m || !data || typeof data !== 'object' || Array.isArray(data) || (action !== undefined && action !== 'edit' && action !== 'reaction')) return config;
            if (action === 'reaction') {
                // A reaction carries no text, so no rule-set version; it declares the engine level so the server's accept-the-rules gate
                // judges it as coming from a moderation-aware app (a post declaring neither field gets the legacy-app grace).
                if (rulesApiConfirmed) (data as Record<string, unknown>).engine_level ??= RULES_ENGINE_LEVEL;
                return config;
            }
            const channelId = m[1].toLowerCase();
            const sid = channelToServer.get(channelId) ?? [...channelToServer.entries()].find(([c]) => c.toLowerCase() === channelId)?.[1];
            const rt = sid ? runtimes.get(sid) : undefined;
            const body = data as Record<string, unknown>;
            const checked = (body as Record<symbol, unknown>)[RULES_CHECKED_VERSION];
            if (rt) {
                // Not loaded yet (a send right after opening): one cheap, ETag'd refresh so the declared version is the real one.
                if (typeof checked !== 'number' && (rt.getState().phase === 'idle' || rt.getState().phase === 'loading')) await rt.refresh().catch(() => undefined);
                if (!rulesApiConfirmed) return config; // an API without server rules: the fields would 400 the send
                const d = rt.declare();
                body.ruleset_version ??= typeof checked === 'number' ? checked : d.ruleset_version;
                body.engine_level ??= d.engine_level;
            } else if (rulesApiConfirmed) {
                body.engine_level ??= RULES_ENGINE_LEVEL;
            }
        } catch { /* declaring is best effort: the server decides */ }
        return config;
    });
    axios.interceptors.response.use(undefined, (error) => {
        try {
            const res = error?.response as { status?: number; data?: { code?: string; message?: string } } | undefined;
            const code = res?.data?.code;
            if (code === 'RULESET_STALE' || code === 'RULESET_ENGINE_TOO_OLD' || code === 'RULES_NOT_ACCEPTED' || code === 'LOCKDOWN_STAFF_ONLY') {
                const m = POST_RE.exec(((error?.config?.url as string | undefined) ?? '').split('?')[0]);
                const sid = m ? channelToServer.get(m[1].toLowerCase()) : undefined;
                if (code === 'RULESET_STALE' && sid) void runtimes.get(sid)?.refresh(true);
                window.dispatchEvent(new CustomEvent(RULES_SEND_REFUSED_EVENT, { detail: { code, message: res?.data?.message ?? '', serverId: sid ?? null } }));
            }
        } catch { /* never mask the original error */ }
        return Promise.reject(error);
    });
}

/** Test hook: install a runtime (built over a fake API) as if `openRulesRuntime` had created it. */
export function setRuntimeForTests(serverId: string, rt: RulesRuntime | null, channelIds: readonly string[] = []): void {
    // A test runtime stands in for one built over a rules-capable API, so the interceptor declares for it.
    if (rt) { runtimes.set(serverId, rt); noteServerChannels(serverId, channelIds); announceCreated(serverId); rulesApiConfirmed = true; } else runtimes.delete(serverId);
}

/** Test hook. */
export function resetRulesRegistryForTests(): void {
    for (const r of runtimes.values()) r.dispose();
    runtimes.clear(); lru.length = 0; channelToServer.clear(); session = null; keyEnsurer = null; engine = null; rulesApiConfirmed = false;
}
