import { voicePreviewText } from '../../utils/voiceNote/surfaces';
import type { RaidTapEvent } from './raidTap';
import { isGhostPing, type RaidJoin, type RaidMessage } from './raidSignals';

/**
 * The raid view's in-memory session: every message this device decrypted in the open server while the view is open
 * (deletions included, marked), and every join event. Bounded, never persisted, `clear()`ed when the view closes.
 *
 * What a moderator sees here is exactly what their client already received and shows in the channels; the view keeps
 * a deleted message visible (struck through) for the rest of the session so a moderator can still see what a ghost
 * pinger or a deleting spammer posted. That copy lives only in this object.
 */
export const SESSION_MAX_MESSAGES = 5000;
export const SESSION_MAX_JOINS = 5000;
export const SESSION_JOIN_KEEP_MS = 60 * 60_000;
export const SESSION_TEXT_MAX = 2000;

/** Message-like content worth a feed row even without text. Control messages (reactions, keys, pins...) are skipped. */
const NOTE_FOR: Record<string, (c: Record<string, unknown>) => string> = {
    attachment: (c) => voicePreviewText(c) ?? `Attachment${typeof c.filename === 'string' ? ` · ${c.filename.slice(0, 80)}` : ''}`,
    klipy_gif: () => 'GIF',
    card: () => 'Card',
    server_invite: () => 'Server invite',
};

const MENTION_TOKEN_RE = /<@[ur]:[^>]{1,120}>|(^|\s)@(everyone|here)\b/;

export class RaidSessionStore {
    messages: RaidMessage[] = [];
    private byId = new Map<string, RaidMessage>();
    private byClientId = new Map<string, string>();
    joins: RaidJoin[] = [];
    /** Bumped on every change, so a React hook can cheaply tell whether to re-render. */
    version = 0;

    /** Apply one tap event. Returns what changed (null = nothing). */
    apply(e: RaidTapEvent): 'message' | 'join' | 'roster' | null {
        if (e.kind === 'join') {
            this.joins.push({ userId: e.userId, ts: e.ts });
            this.trimJoins(e.ts);
            this.version++;
            return 'join';
        }
        if (e.kind === 'roster') return 'roster';
        const c = (e.content && typeof e.content === 'object' ? e.content : {}) as Record<string, unknown>;
        const type = typeof c.type === 'string' ? c.type : '';
        if (type === 'delete') return this.markDeleted(String(c.target_id ?? ''), e.userId, e.ts) ? 'message' : null;
        if (type === 'edit') {
            const m = this.lookup(String(c.target_id ?? ''));
            if (!m || m.userId !== e.userId || typeof c.text !== 'string') return null;
            m.text = c.text.slice(0, SESSION_TEXT_MAX);
            this.version++;
            return 'message';
        }
        let text = '';
        let note: string | undefined;
        if (type === 'text') text = typeof c.text === 'string' ? c.text.slice(0, SESSION_TEXT_MAX) : '';
        else if (NOTE_FOR[type]) note = NOTE_FOR[type](c);
        else return null;
        if (this.byId.has(e.messageId)) return null;
        const mentions = e.mentionsEveryone || (Array.isArray(c.mentions) && c.mentions.length > 0) || MENTION_TOKEN_RE.test(text);
        const m: RaidMessage = { id: e.messageId, channelId: e.channelId, userId: e.userId, ts: e.ts, text, mentions, ...(note ? { note } : {}) };
        this.messages.push(m);
        this.byId.set(m.id, m);
        if (typeof c.client_msg_id === 'string') this.byClientId.set(c.client_msg_id, m.id);
        if (this.messages.length > SESSION_MAX_MESSAGES) {
            for (const old of this.messages.splice(0, this.messages.length - SESSION_MAX_MESSAGES)) this.byId.delete(old.id);
        }
        this.version++;
        return 'message';
    }

    private lookup(target: string): RaidMessage | undefined {
        if (!target) return undefined;
        return this.byId.get(target) ?? this.byId.get(this.byClientId.get(target) ?? '');
    }

    /** A `delete` action arrived from `deleterId`. Ghost ping when the author deleted their own mention within 5 s. */
    markDeleted(target: string, deleterId: string, at: number): boolean {
        const m = this.lookup(target);
        if (!m || m.deletedAt) return false;
        m.deletedAt = at;
        m.deletedBy = deleterId === m.userId ? 'author' : 'moderator';
        if (isGhostPing(m, deleterId, at)) m.ghostPing = true;
        this.version++;
        return true;
    }

    /** `channel:messages_redacted` (a moderator purge / ban clean-up): ids only. */
    redact(ids: readonly string[], at: number): number {
        let n = 0;
        for (const id of ids) {
            const m = this.byId.get(id);
            if (m && !m.deletedAt) { m.deletedAt = at; m.deletedBy = 'moderator'; n++; }
        }
        if (n) this.version++;
        return n;
    }

    /** Seed joins the roster says happened before the view opened (deduplicated against live ones). */
    seedJoins(rows: ReadonlyArray<{ userId: string; ts: number }>, now: number): void {
        const have = new Set(this.joins.map(j => `${j.userId}@${Math.round(j.ts / 5000)}`));
        let added = false;
        for (const r of rows) {
            if (now - r.ts > SESSION_JOIN_KEEP_MS || r.ts > now + 60_000) continue;
            const k = `${r.userId}@${Math.round(r.ts / 5000)}`;
            if (have.has(k) || this.joins.some(j => j.userId === r.userId && Math.abs(j.ts - r.ts) < 30_000)) continue;
            this.joins.push({ userId: r.userId, ts: r.ts });
            have.add(k);
            added = true;
        }
        if (added) { this.joins.sort((a, b) => a.ts - b.ts); this.trimJoins(now); this.version++; }
    }

    private trimJoins(now: number): void {
        this.joins = this.joins.filter(j => now - j.ts <= SESSION_JOIN_KEEP_MS);
        if (this.joins.length > SESSION_MAX_JOINS) this.joins = this.joins.slice(-SESSION_MAX_JOINS);
    }

    messagesBy(userId: string): RaidMessage[] { return this.messages.filter(m => m.userId === userId); }

    clear(): void {
        // Overwrite the text first so nothing lingers in objects someone still holds a reference to.
        for (const m of this.messages) m.text = '';
        this.messages = [];
        this.byId.clear();
        this.byClientId.clear();
        this.joins = [];
        this.version++;
    }
}
