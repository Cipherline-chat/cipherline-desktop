/**
 * Output redaction for the MCP bridge (docs/plans/mcp-and-templates.md 2.5; docs/plans/mod-phase5b-mcp.md).
 *
 * Anything a tool returns leaves the device and goes to the assistant's provider, so the defaults are minimal and are
 * enforced HERE in main, independently of whatever the renderer's executor returned (a second, separate check):
 *   - member identities become per-session pseudonyms (`member-7f3a`, `moderator-2c1e`): an HMAC of the user id under a
 *     secret that is regenerated for every connection, so nothing correlates across sessions or with real ids;
 *   - server-derived free text (names, topics, rules, welcome copy) is wrapped as `{ untrusted: "..." }` so a prompt-injection
 *     attempt written by another member is data, never an instruction (the tool descriptions say so);
 *   - member counts are buckets; custom list contents never appear (only name, kind, count, hash);
 *   - a deny-list of key names (tokens, keys, ciphertext, message bodies, addresses, list entries) is dropped from any
 *     output however deep, and token-shaped strings are masked.
 *
 * Pure functions, no I/O, no `electron` import.
 */
import { createHmac, randomBytes } from 'crypto';

export type Untrusted = { untrusted: string };

/** Wrap text written by other people. Truncated so one field cannot carry a page of instructions. */
export function untrusted(s: unknown, max = 500): Untrusted | null {
    if (typeof s !== 'string') return null;
    return { untrusted: s.length > max ? `${s.slice(0, max)}...` : s };
}

export function memberCountBucket(n: number): string {
    if (!Number.isFinite(n) || n < 0) return 'unknown';
    if (n < 10) return '<10';
    if (n < 100) return '10-100';
    if (n < 1_000) return '100-1k';
    if (n <= 10_000) return '1k-10k';
    return '>10k';
}

/** Stable-within-a-session pseudonyms. A fresh instance (new secret) per connection. */
export class Pseudonymizer {
    private readonly secret: Buffer;
    private readonly byId = new Map<string, string>();
    private readonly taken = new Set<string>();
    constructor(secret: Buffer = randomBytes(32)) { this.secret = secret; }

    private mint(rawId: string, prefix: 'member' | 'moderator'): string {
        const id = rawId.toLowerCase(); // ids are case-insensitive UUIDs: one person, one pseudonym
        const existing = this.byId.get(id);
        if (existing) return existing;
        const h = createHmac('sha256', this.secret).update(id).digest('hex');
        // 4 hex chars; widen on the (rare) collision so two people never share a pseudonym.
        for (let n = 4; n <= 16; n += 2) {
            const p = `${prefix}-${h.slice(0, n)}`;
            if (!this.taken.has(p)) { this.taken.add(p); this.byId.set(id, p); return p; }
        }
        const p = `${prefix}-${h.slice(0, 24)}`;
        this.byId.set(id, p);
        return p;
    }
    /** pseudonym -> the real username the executor's result carried, kept ONLY in memory for the one-time reveal the user may allow (never output unless they do). */
    private readonly names = new Map<string, string>();
    /** Remember who a pseudonym is. Called by the shapers with the username that arrived next to the id; nothing is emitted. */
    learn(id: unknown, username: unknown): void {
        if (typeof id !== 'string' || !id || typeof username !== 'string' || !username) return;
        const p = this.byId.get(id.toLowerCase());
        if (p && this.names.size < 5000) this.names.set(p, username.slice(0, 64));
    }
    /** The real username for a pseudonym this connection has seen, else null. Only the user-approved reveal path may call this. */
    reveal(pseudonym: string): string | null { return this.names.get(pseudonym) ?? null; }
    member(id: unknown): string | null { return typeof id === 'string' && id ? this.mint(id, 'member') : null; }
    /** An actor who acts as staff. Same person, same pseudonym for the rest of the session whichever role they are seen in first. */
    moderator(id: unknown): string | null { return typeof id === 'string' && id ? this.mint(id, 'moderator') : null; }
}

/** Keys that never leave the device, at any depth. Exact (case-insensitive) names, so `content_hash` and `entry_count` survive. */
const DENY_KEYS = new Set([
    'password', 'token', 'access_token', 'refresh_token', 'jwt', 'secret', 'private_key', 'privatekey', 'key_b64', 'file_key_b64',
    'nonce_b64', 'ciphertext', 'ciphertext_b64', 'signature_b64', 'plaintext', 'email', 'ip', 'last_ip', 'ip_address', 'messages',
    'entries', 'terms', 'words', 'members', 'member_ids', 'user_ids', 'username', 'usernames', 'display_name', 'nickname', 'avatar', 'attestation',
]);

const TOKEN_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[A-Za-z0-9]{20,}|\brk_(live|test)_[A-Za-z0-9]{10,}/;

export interface ScrubResult<T> { value: T; dropped: number; masked: number }

/** Deep copy without denied keys; token-shaped strings masked. `dropped`/`masked` are for the (content-free) log line. */
export function scrub<T>(input: T): ScrubResult<T> {
    let dropped = 0;
    let masked = 0;
    const walk = (v: unknown, depth: number): unknown => {
        if (depth > 24) return null;
        if (typeof v === 'string') { if (TOKEN_RE.test(v)) { masked++; return '[redacted]'; } return v; }
        if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
        if (v && typeof v === 'object') {
            const out: Record<string, unknown> = {};
            for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
                if (DENY_KEYS.has(k.toLowerCase())) { dropped++; continue; }
                out[k] = walk(x, depth + 1);
            }
            return out;
        }
        return v;
    };
    return { value: walk(input, 0) as T, dropped, masked };
}

/** Keys whose string value is human-written free text, wherever they sit. */
const FREE_TEXT_KEYS = new Set([
    'name', 'title', 'topic', 'description', 'detail', 'label', 'text', 'reason', 'explanation', 'card_text', 'welcome', 'prompt', 'question',
    'content', 'body', 'reply', 'template', 'note', 'summary', 'automation_name', 'rule_name', 'default_text', 'target_role_name', 'target_channel_name',
]);
/** Looks like an id, a ref, an enum value or a permission name: not prose. */
const TOKENISH = /^[A-Za-z0-9_.:@#/+=-]{1,40}$/;
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/**
 * Wrap human-written strings as `{untrusted}`. In a "free zone" (automations, role menus, welcome copy, moderation text, rules)
 * EVERY string that is not id/enum-shaped is wrapped, and so is any string under a known free-text key; elsewhere only the
 * known free-text keys are. Already-wrapped values pass through.
 */
export function wrapFreeText<T>(input: T, freeZone = false): T {
    const walk = (v: unknown, zone: boolean, key: string | null, depth: number): unknown => {
        if (depth > 24) return null;
        if (typeof v === 'string') {
            const known = key !== null && FREE_TEXT_KEYS.has(key.toLowerCase());
            if (known || (zone && !isUuid(v) && !TOKENISH.test(v))) return untrusted(v);
            return v;
        }
        if (Array.isArray(v)) return v.map((x) => walk(x, zone, key, depth + 1));
        if (v && typeof v === 'object') {
            const o = v as Record<string, unknown>;
            if (typeof o.untrusted === 'string' && Object.keys(o).length === 1) return v;
            const out: Record<string, unknown> = {};
            for (const [k, x] of Object.entries(o)) out[k] = walk(x, zone, k, depth + 1);
            return out;
        }
        return v;
    };
    return walk(input, freeZone, null, 0) as T;
}
