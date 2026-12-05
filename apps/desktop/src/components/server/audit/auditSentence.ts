/**
 * Turns the plain sentence `describeAuditEntry` produces into styled parts (SPEC 4.2): names bold and tinted
 * by role colour, channels and roles bold, the reason after a colon in muted text, and search matches
 * highlighted. Pure and unit-tested. Never throws: unknown shapes degrade to one plain part.
 */
import type { AuditRow } from './auditModel';

export type SegKind = 'plain' | 'actor' | 'member' | 'channel' | 'role' | 'strong';
export interface Seg { text: string; kind: SegKind; /** user id, for role-colour lookup */ userId?: string | null; hit?: boolean }

export interface Entity { text: string; kind: SegKind; userId?: string | null }

const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);

/**
 * Splits `sentence` into parts, marking each occurrence of an entity. Longest entities win, matches must sit
 * on word boundaries (so "Jun" never lights up inside "June"), and text inside double quotes ("Late Night")
 * is bold too.
 */
export function segmentSentence(sentence: string, entities: readonly Entity[]): Seg[] {
    type Range = { start: number; end: number; ent: Entity };
    const ranges: Range[] = [];
    const taken = (s: number, e: number) => ranges.some(r => s < r.end && e > r.start);
    const ents = [...entities].filter(e => e.text).sort((a, b) => b.text.length - a.text.length);
    for (const ent of ents) {
        let from = 0;
        for (;;) {
            const i = sentence.indexOf(ent.text, from);
            if (i < 0) break;
            const end = i + ent.text.length;
            const startsWithSigil = /^[#@]/.test(ent.text);
            if (!taken(i, end) && (startsWithSigil || !isWordChar(sentence[i - 1])) && !isWordChar(sentence[end])) ranges.push({ start: i, end, ent });
            from = end;
        }
    }
    for (const m of sentence.matchAll(/"([^"]+)"/g)) {
        const start = m.index ?? 0;
        const end = start + m[0].length;
        if (!taken(start, end)) ranges.push({ start, end, ent: { text: m[0], kind: 'strong' } });
    }
    ranges.sort((a, b) => a.start - b.start);
    const out: Seg[] = [];
    let pos = 0;
    for (const r of ranges) {
        if (r.start > pos) out.push({ text: sentence.slice(pos, r.start), kind: 'plain' });
        out.push({ text: sentence.slice(r.start, r.end), kind: r.ent.kind, userId: r.ent.userId });
        pos = r.end;
    }
    if (pos < sentence.length) out.push({ text: sentence.slice(pos), kind: 'plain' });
    return out.length ? out : [{ text: sentence, kind: 'plain' }];
}

/** The names a row's sentence is likely to contain, tagged for styling. */
export function entitiesOf(e: AuditRow): Entity[] {
    const out: Entity[] = [];
    const actor = e.actor_username || e.actor_label;
    if (actor) out.push({ text: actor, kind: 'actor', userId: e.actor_user_id ?? null });
    if (e.target_username) out.push({ text: e.target_username, kind: 'member', userId: e.target_user_id ?? null });
    if (e.target_channel_name) out.push({ text: `#${e.target_channel_name}`, kind: 'channel' });
    if (e.target_role_name) out.push({ text: e.target_role_name, kind: 'role' });
    for (const [id, name] of Object.entries(e.names ?? {})) {
        if (!name) continue;
        if (id === e.target_user_id || id === e.actor_user_id) continue;
        out.push({ text: `#${name}`, kind: 'channel' });
        out.push({ text: name, kind: 'strong' });
    }
    return out;
}

/** The reason a moderator typed, when there is one. */
export function reasonOf(e: AuditRow): string | null {
    const d = e.data_jsonb;
    if (d && typeof d === 'object') {
        const r = (d as Record<string, unknown>).reason;
        if (typeof r === 'string' && r.trim()) return r.trim();
    }
    return null;
}

// ── Search highlight ─────────────────────────────────────────────────────────

export interface HitPart { text: string; hit: boolean }

/** Splits `text` around case-insensitive occurrences of any search word (empty words are ignored). */
export function highlight(text: string, words: readonly string[]): HitPart[] {
    const ws = [...new Set(words.map(w => w.trim().toLowerCase()).filter(Boolean))].sort((a, b) => b.length - a.length);
    if (!ws.length || !text) return [{ text, hit: false }];
    const lower = text.toLowerCase();
    const marks: Array<[number, number]> = [];
    for (const w of ws) {
        let from = 0;
        for (;;) {
            const i = lower.indexOf(w, from);
            if (i < 0) break;
            if (!marks.some(([s, e]) => i < e && i + w.length > s)) marks.push([i, i + w.length]);
            from = i + w.length;
        }
    }
    marks.sort((a, b) => a[0] - b[0]);
    const out: HitPart[] = [];
    let pos = 0;
    for (const [s, e] of marks) {
        if (s > pos) out.push({ text: text.slice(pos, s), hit: false });
        out.push({ text: text.slice(s, e), hit: true });
        pos = e;
    }
    if (pos < text.length) out.push({ text: text.slice(pos), hit: false });
    return out;
}

export const searchWords = (q: string): string[] => q.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
