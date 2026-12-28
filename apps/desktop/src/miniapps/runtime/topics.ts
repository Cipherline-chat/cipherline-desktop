/**
 * The renderer host's side of topics (contract §16.2): the bridge handlers, opening what the server relays, and the
 * pushes. Sealing is the session record's (§7.3) under `session_id = "topic:" + id`; the platform host does it. What
 * makes an event worth showing is checked here: the signature by the author device's key, the author's own id inside
 * the seal, flags that match the server's, and that it was not redacted.
 */
import { Miniapps } from '@cipherline/shared';
import { secureLocalStore } from '../../utils/secureLocalStore';
import { MiniappError, LIMITS, type AppUserId, type HostEventName, type MiniappManifest } from '../contract';
import type { Handler } from '../bridge/router';
import { wireBytes } from '../bridge/limits';
import { dataApi, type Authors, type DataApi, type SealedTopicEvent, type SealedTopicRow } from '../dataApi';
import type { RecordCtx } from '../host';
import { askForAppKey, authorKeyOk, rememberSelf, sealHere, toAppUserIds, type RecordScope } from './records';
import { mapped } from './dataErrors';

export interface TopicEventOut { seq: number; type: string; body: unknown; author: AppUserId; at: number; reply?: boolean; as?: string; replaces?: number; rules?: string[] }
export interface TopicRowOut {
    topic_id: string; created_by: AppUserId | null; created: number; last_seq: number; last_at: number; last_by: AppUserId | null;
    replies: number; locked: boolean; card: TopicEventOut | null;
}
export interface TopicPush { kind: 'event' | 'redacted' | 'removed'; topic_id: string; row?: SealedTopicRow; event?: SealedTopicEvent; seqs?: number[]; authors?: Authors }

/** The redacted records this device has seen: a server that serves one again (at any number) is not believed. */
export interface RedactedMemory { has(key: string): boolean; add(keys: string[]): void }
const REDACTED_KEPT = 4000;
/** One set per store key, shared by every open view of the install, so two views never write over each other. */
const redactedSets = new Map<string, Set<string>>();
export function _resetTopicsForTests(): void { redactedSets.clear(); }
export function redactedMemory(userId: string, installId: string): RedactedMemory {
    const storeKey = `cipherline_mapp_redacted_${userId}_${installId}`;
    const load = (): Set<string> => {
        let set = redactedSets.get(storeKey);
        if (set) return set;
        try { set = new Set((JSON.parse(secureLocalStore.getItem(storeKey) || '[]') as unknown[]).filter((x): x is string => typeof x === 'string')); } catch { set = new Set(); }
        redactedSets.set(storeKey, set);
        return set;
    };
    return {
        has: (k) => load().has(k),
        add: (keys) => {
            const s = load();
            const fresh = keys.filter((k) => !s.has(k));
            if (!fresh.length) return;
            for (const k of fresh) s.add(k);
            while (s.size > REDACTED_KEPT) s.delete(s.values().next().value as string);
            // A locked store keeps it for this run only; reading topics must not fail because of it.
            try { secureLocalStore.setItem(storeKey, JSON.stringify([...s])); } catch { /* kept in memory */ }
        },
    };
}

export interface TopicDeps {
    scope: () => RecordScope;
    manifest: MiniappManifest;
    api?: DataApi;
    /** The same budget session events spend (contract §16.2 "appends as §7.5"). */
    takeEvent: () => boolean;
    redacted: RedactedMemory;
}

export function createTopics(d: TopicDeps): { handlers: Record<string, Handler>; onPush: (p: TopicPush) => Promise<Array<[HostEventName, unknown]>> } {
    const api = d.api ?? dataApi;
    const watched = new Set<string>();
    /** `topic/seq` → the record's own identity, so a redaction by number can be remembered. */
    const identity = new Map<string, string>();
    /** `topic/device/client_event_id` → the number it was first seen at: a copy at another number is a replay. */
    const firstSeq = new Map<string, number>();
    const sessionOf = (topicId: string) => Miniapps.topicSessionId(topicId);
    const keyOf = (topicId: string, e: SealedTopicEvent) => `${topicId}/${e.author_device_id}/${e.client_event_id}`;

    /** The id this view knows a member by; what the reply's `authors` says is held to the first answer (records.ts). */
    async function idOf(userId: string | null | undefined, authors: Authors): Promise<AppUserId | null> {
        if (!userId) return null;
        const s = d.scope();
        const claimed = authors[userId]?.app_user_id;
        if (claimed) rememberSelf(s.installId, userId, claimed);
        return (await toAppUserIds(s.token, s.installId, [userId])).get(userId) ?? null;
    }

    async function openEvent(topicId: string, e: SealedTopicEvent, authors: Authors, retried = false): Promise<TopicEventOut | null> {
        const s = d.scope();
        const author = await idOf(e.author_user_id, authors);
        if (!author) return null;
        identity.set(`${topicId}/${e.seq}`, keyOf(topicId, e));
        const frame = { seq: e.seq, author, at: e.created_at, ...(e.reply ? { reply: true } : {}), ...(e.as ? { as: e.as } : {}), ...(e.rules?.length ? { rules: e.rules } : {}) };
        if (e.redacted) {
            d.redacted.add([keyOf(topicId, e)]);
            return { ...frame, type: Miniapps.TOPIC_REDACTED_TYPE, body: {} };
        }
        if (d.redacted.has(keyOf(topicId, e))) return null;
        const seen = firstSeq.get(keyOf(topicId, e));
        if (seen !== undefined && seen !== e.seq) return null;
        const pub = authors[e.author_user_id]?.devices?.[e.author_device_id];
        if (!pub || !(await authorKeyOk(s.token, e.author_user_id, e.author_device_id, pub))) return null;
        const ctx: RecordCtx = {
            channel_id: s.channelId, epoch: e.epoch!, install_id: s.installId, session_id: sessionOf(topicId), kind: 'event',
            author_user_id: e.author_user_id, author_device_id: e.author_device_id, client_event_id: e.client_event_id,
        };
        try {
            const out = await s.host.open(ctx, { nonce_b64: e.nonce!, ciphertext_b64: e.ct!, signature_b64: e.sig! }, pub);
            // The author signed their own id (§16.2 requires it): the server can not show this under another person.
            if (out.h?.a !== author) return null;
            const t = Miniapps.openTopicBody(out.type, out.body, e);
            if (!t) return null;
            firstSeq.set(keyOf(topicId, e), e.seq);
            return { ...frame, type: out.type, body: t.body, ...(t.flags.replaces ? { replaces: t.flags.replaces } : {}) };
        } catch (err) {
            if (!retried && String((err as { code?: string })?.code ?? '').includes('NO_KEY')) {
                await askForAppKey(s.channelId);
                return openEvent(topicId, e, authors, true);
            }
            return null;
        }
    }

    async function openRow(r: SealedTopicRow, authors: Authors): Promise<TopicRowOut> {
        return {
            topic_id: r.topic_id, created_by: await idOf(r.created_by, authors), created: r.created_at, last_seq: r.head_seq, last_at: r.last_at,
            last_by: await idOf(r.last_by, authors), replies: r.replies, locked: r.locked,
            card: r.card ? await openEvent(r.topic_id, r.card, authors) : null,
        };
    }

    const handlers: Record<string, Handler> = mapped({
        'topic.create': async (p: Record<string, unknown>) => {
            const s = d.scope();
            return api.createTopic(s.token, s.installId, p.client_topic_id as string);
        },
        'topic.list': async (p: Record<string, unknown>) => {
            const s = d.scope();
            const r = await api.topics(s.token, s.installId, p as { order?: string; before?: string; limit?: number; ids?: string[] });
            const topics: TopicRowOut[] = [];
            for (const row of r.topics) topics.push(await openRow(row, r.authors));
            return { topics, next: r.next };
        },
        'topic.load': async (p: Record<string, unknown>) => {
            const s = d.scope();
            const topicId = p.topic_id as string;
            const r = await api.topicEvents(s.token, s.installId, topicId, {
                ...(p.after_seq !== undefined ? { after: p.after_seq as number } : {}), ...(p.before_seq !== undefined ? { before: p.before_seq as number } : {}),
                ...(p.limit !== undefined ? { limit: p.limit as number } : {}),
            });
            const events: TopicEventOut[] = [];
            for (const e of r.events) { const o = await openEvent(topicId, e, r.authors); if (o) events.push(o); }
            return { events, head_seq: r.head_seq, more: r.more, locked: r.locked, ...(r.first_seq !== undefined ? { first_seq: r.first_seq, last_seq: r.last_seq } : {}) };
        },
        'topic.append': async (p: Record<string, unknown>) => {
            if (!d.takeEvent()) throw new MiniappError('MINIAPP_RATE_LIMITED', 'too many events');
            if (wireBytes({ type: p.type, body: p.body }) > LIMITS.eventPlainBytes) throw new MiniappError('MINIAPP_TOO_LARGE', 'events are limited to 16 KB');
            if ((p.type as string).startsWith('cl.')) throw new MiniappError('MINIAPP_BAD_REQUEST', 'types starting "cl." belong to Cipherline');
            const s = d.scope();
            const flags = Miniapps.topicFlags(p);
            const rules = p.rules as string[] | undefined;
            if (rules && !d.manifest.capabilities.includes('access.scoped')) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'missing capability access.scoped', 'no_capability');
            const sealed = await sealHere({ ...s, sessionId: sessionOf(p.topic_id as string) }, 'event', p.type as string, Miniapps.topicSealedBody(p.body, flags), p.client_event_id as string);
            const res = await api.appendTopic(s.token, s.installId, p.topic_id as string, { ...sealed, ...flags, ...(rules?.length ? { rules } : {}) });
            // Known from the start, so erasing it is remembered even if this device never loads it back.
            identity.set(`${p.topic_id}/${res.seq}`, `${p.topic_id}/${sealed.author_device_id}/${sealed.client_event_id}`);
            return { seq: res.seq };
        },
        'topic.lock': async (p: Record<string, unknown>) => { const s = d.scope(); await api.lockTopic(s.token, s.installId, p.topic_id as string, p.locked as boolean); },
        'topic.delete': async (p: Record<string, unknown>) => { const s = d.scope(); await api.deleteTopic(s.token, s.installId, p.topic_id as string); },
        'topic.redact': async (p: Record<string, unknown>) => {
            const s = d.scope();
            const topicId = p.topic_id as string;
            const { redacted } = await api.redactTopic(s.token, s.installId, topicId, p.seqs as number[]);
            d.redacted.add(redacted.flatMap((seq) => identity.get(`${topicId}/${seq}`) ?? []));
            return { redacted };
        },
        'topic.watch': async (p: Record<string, unknown>) => {
            if (watched.size >= 50) watched.delete(watched.values().next().value as string);
            watched.add(p.topic_id as string);
        },
        'topic.unwatch': async (p: Record<string, unknown>) => { watched.delete(p.topic_id as string); },
        'topic.config': async () => { const s = d.scope(); const c = await api.topicConfig(s.token, s.installId); return { create_every_s: c.create_every_s, reply_every_s: c.reply_every_s }; },
        'topic.configure': async (p: Record<string, unknown>) => {
            const s = d.scope();
            await api.setTopicConfig(s.token, s.installId, { create_every_s: p.create_every_s as number, reply_every_s: p.reply_every_s as number });
        },
    });

    async function onPush(p: TopicPush): Promise<Array<[HostEventName, unknown]>> {
        if (p.kind === 'removed') { watched.delete(p.topic_id); return [['topic.removed', { topic_id: p.topic_id }]]; }
        const out: Array<[HostEventName, unknown]> = [];
        const authors = p.authors ?? {};
        if (p.kind === 'redacted' && p.seqs?.length) {
            d.redacted.add(p.seqs.flatMap((seq) => identity.get(`${p.topic_id}/${seq}`) ?? []));
            out.push(['topic.redacted', { topic_id: p.topic_id, seqs: p.seqs }]);
        }
        if (p.event && watched.has(p.topic_id)) {
            const event = await openEvent(p.topic_id, p.event, authors);
            if (event) out.push(['topic.event', { topic_id: p.topic_id, event }]);
        }
        if (p.row) out.push(['topic.changed', { topic: await openRow(p.row, authors) }]);
        return out;
    }

    return { handlers, onPush };
}
