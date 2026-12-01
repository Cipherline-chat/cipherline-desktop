/**
 * Synthetic "large account" for the near-transfer memory / timing proofs. Deterministic (seeded), no I/O. Messages look like the
 * stored shape (id, sender, timestamp, a `content` object, a few with an attachment reference) at a realistic ~300-450 bytes each.
 */
export interface SyntheticAccount {
    history: Record<string, unknown[]>;
    channelHistory: Record<string, unknown[]>;
    messages: number;
    attachmentIds: string[];
    attachmentSizeHints: Record<string, number>;
}

function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const WORDS = ['ok', 'lol', 'see you at the thing tomorrow', 'sent it over', 'can you check the build', 'thanks!', 'yes', 'no way', 'running late, start without me', 'did you see that', 'call me when you are free', 'sounds good', 'on my way', 'https://example.com/a/page', 'happy birthday'];

export function makeSyntheticAccount(o: { messages: number; conversations: number; channels?: number; months?: number; attachmentEvery?: number; attachmentBytes?: number; seed?: number }): SyntheticAccount {
    const r = rng(o.seed ?? 7);
    const months = o.months ?? 24;
    const channels = o.channels ?? Math.floor(o.conversations / 3);
    const history: Record<string, unknown[]> = {};
    const channelHistory: Record<string, unknown[]> = {};
    const attachmentIds: string[] = [];
    const attachmentSizeHints: Record<string, number> = {};
    const everyAtt = o.attachmentEvery ?? 0;
    const base = Date.UTC(2025, 0, 1);
    for (let i = 0; i < o.messages; i++) {
        const inChannel = channels > 0 && i % 4 === 0;
        const bucketKey = inChannel ? `ch-${i % channels}` : `conv-${i % o.conversations}`;
        const target = inChannel ? channelHistory : history;
        const ts = base + Math.floor(r() * months * 30 * 86_400_000);
        const text = `${WORDS[Math.floor(r() * WORDS.length)]} ${WORDS[Math.floor(r() * WORDS.length)]}`;
        let content: Record<string, unknown> = { type: 'text', text, v: 2, reply_to: null, mentions: [], meta: { client: 'desktop', os: 'win32', rev: i % 97 } };
        if (everyAtt && i % everyAtt === 0) {
            const aid = `att-${i.toString(36)}`;
            const size = o.attachmentBytes ?? 100_000;
            content = { type: 'file', attachment_id: aid, size, name: `file-${i}.bin` };
            attachmentIds.push(aid); attachmentSizeHints[aid] = size;
        }
        const m: Record<string, unknown> = {
            id: `m-${i.toString(36)}-${Math.floor(r() * 1e9).toString(36)}`,
            sender_id: r() < 0.5 ? 'user-self' : `user-${i % 40}`,
            sender_name: 'Someone Real',
            timestamp: new Date(ts).toISOString(),
            status: 'delivered',
            content,
        };
        (target[bucketKey] ??= []).push(m);
    }
    return { history, channelHistory, messages: o.messages, attachmentIds: attachmentIds.sort(), attachmentSizeHints };
}
