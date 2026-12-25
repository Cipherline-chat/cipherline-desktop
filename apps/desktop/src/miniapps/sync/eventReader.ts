/**
 * Sealed record in, event for the app out (contract §7.1a). One reader serves everything one open app is given, `state.load` and live
 * delivery alike, so both follow the same rules:
 *
 *   - only a record that opens, verifies and was signed by the author the server names is shown as it is          [M5]
 *   - a signed record counts once, whatever number the server gives it: the pair (author device, client_event_id) is inside the
 *     signature, the number is not, so a server could hand the same move out twice
 *   - a number that cannot be shown is still delivered, as a `cl.skipped` event. The app's log is applied strictly in order, so a
 *     number that never came would stop the app for good (measured), and any member with a changed client could cause one.
 */
import type { AppUserId } from '../contract';

/** `author` null = the server names nobody this install knows; `sealed` null = the server has nothing under this number. */
export interface SealedEvent { seq: number; author: AppUserId | null; sealed: unknown }
export interface OpenedEvent { seq: number; author: AppUserId; type: string; body: unknown; client_event_id: string; /** §41, as the server stamped it. */ rules?: string[] }

/** The `state.event` a live record becomes: the same fields `state.load` answers with, the rule stamps among them. */
export const liveStateEvent = ({ seq, type, body, author, client_event_id, rules }: OpenedEvent): OpenedEvent =>
    ({ seq, type, body, author, client_event_id, ...(rules ? { rules } : {}) });

/** What the platform host's `open` answers for one record. */
export type OpenResult =
    | { ok: true; signer: AppUserId; device: string; type: string; body: unknown; client_event_id: string }
    /** `no_key`: not yet (key repair may bring it). `no_author`: the author or their device is gone, so nothing here can check it.
     *  `host_facts`: what the author signed about themself or the record is not what the server says. */
    | { ok: false; reason: 'bad_signature' | 'host_facts' | 'no_key' | 'no_author' | 'malformed' };

/** Event types starting like this belong to the host: an app can neither write nor receive a stored one. */
export const HOST_TYPE_PREFIX = 'cl.';
export const SKIPPED_TYPE = 'cl.skipped';
/** The author of a skipped number: a well-formed id that is nobody's and holds no action. */
export const NOBODY: AppUserId = 'a'.repeat(26);

/** The rule stamps beside a stored row (§41). Outside the signature: the server's word, like who holds which action. */
function stampsOf(sealed: unknown): { rules?: string[] } {
    const rules = (sealed as { rules?: unknown } | null)?.rules;
    if (!Array.isArray(rules)) return {};
    const ids = rules.filter((r): r is string => typeof r === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(r)).slice(0, 50);
    return ids.length ? { rules: ids } : {};
}
export const skippedEvent = (seq: number): OpenedEvent => ({ seq, type: SKIPPED_TYPE, body: { sv: 1 }, author: NOBODY, client_event_id: `skipped-${seq}` });

/** More than two full logs; then the memory starts again. */
const SEEN_MAX = 20_000;

export class EventReader {
    private seen = new Map<string, number>();
    /** The first record whose key this device lacks (AppFrame asks for the key and starts over once it came). */
    locked: { rec: SealedEvent; kind: 'event' | 'snapshot' } | null = null;
    /** Something was skipped that another member may well have been able to read, so this view must not speak for the whole log. */
    incomplete = false;
    /** Sealed bytes read since the last restart. */
    bytes = 0;

    private readonly open: (r: SealedEvent) => Promise<OpenResult>;
    private readonly skipped?: (seq: number, reason: string) => void;
    constructor(open: (r: SealedEvent) => Promise<OpenResult>, skipped?: (seq: number, reason: string) => void) {
        this.open = open;
        this.skipped = skipped;
    }

    /**
     * The app is about to be given the whole log again. What was seen stays seen. Call the answer when that failed: the app then still has the
     * state from before, and what was missing from that is still missing.
     */
    restart(): () => void {
        const { locked, incomplete, bytes } = this;
        this.locked = null; this.incomplete = false; this.bytes = 0;
        return () => { this.locked ??= locked; this.incomplete ||= incomplete; this.bytes = Math.max(this.bytes, bytes); };
    }

    async read(r: SealedEvent): Promise<OpenedEvent> {
        const skip = (reason: string): OpenedEvent => { this.skipped?.(r.seq, reason); return skippedEvent(r.seq); };
        if (r.sealed === null) { this.incomplete = true; return skip('missing'); }
        const ct = (r.sealed as { ct?: unknown }).ct;
        if (typeof ct === 'string') this.bytes += ct.length * 3 / 4;
        let o: OpenResult;
        try { o = await this.open(r); } catch { o = { ok: false, reason: 'malformed' }; }
        if (!o.ok) {
            if (o.reason === 'no_key') this.locked ??= { rec: r, kind: 'event' };
            if (o.reason === 'no_author') this.incomplete = true;
            return skip(o.reason);
        }
        // Counted before anything else is asked, so a repeat is a repeat whoever the server says wrote it.
        const id = JSON.stringify([o.device, o.client_event_id]);
        const first = this.seen.get(id);
        if (first !== undefined && first !== r.seq) return skip('repeated');
        if (first === undefined) {
            if (this.seen.size >= SEEN_MAX) this.seen.clear();
            this.seen.set(id, r.seq);
        }
        if (r.author === null) { this.incomplete = true; return skip('no_author'); }
        if (o.signer !== r.author) return skip('signer_mismatch');
        if (o.type.startsWith(HOST_TYPE_PREFIX)) return skip('host_type');
        return { seq: r.seq, author: r.author, type: o.type, body: o.body, client_event_id: o.client_event_id, ...stampsOf(r.sealed) };
    }
}
