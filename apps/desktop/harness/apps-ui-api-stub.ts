/* eslint-disable -- harness, not shipped. Fake member-side bot REST (stands in for src/utils/apps/appsApi.ts). */
export class AppsApiError extends Error {
    code: string; status: number | null;
    constructor(code: string, status: number | null, message?: string) { super(message ?? code); this.code = code; this.status = status; }
}
export interface AppsAccess { enabled: boolean; use: boolean; dm: boolean; install: boolean; develop: boolean; webhook: boolean }
const H = (window as unknown as { __appsHarness: Record<string, unknown> });
const data = () => H.__appsHarness as Record<string, any>;
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(900 + ++n).padStart(12, '0')}`;
export const appsApi = {
    access: async () => data().access as AppsAccess,
    palette: async () => data().palette,
    serverApps: async () => data().installed,
    updateServerApp: async () => ({}),
    removeServerApp: async () => ({}),
    releaseServerApp: async () => ({}),
    devices: async () => ({ root_pub_b64: 'ROOT', devices: [{ device_id: '00000000-0000-4000-8000-000000000099', identity_pub_b64: 'i', prekey_pub_b64: 'p', prekey_sig_b64: 's', cert_b64: 'c', cert_created_at: 1 }] }),
    invoke: async () => ({ id: id() }),
    // ?ac=1 (apps-ui-main): the bot answers, so the command form's suggestion list can be shot.
    autocomplete: async () => { const r = { id: id() }; (window as unknown as { __acReply?: (i: string) => void }).__acReply?.(r.id); return r; },
    pending: async () => ({ items: [] }),
    ack: async () => ({}),
    epoch: async () => ({ epoch: 3, fingerprint_b64: 'FP', inbox_pub_b64: 'PUB' }),
    publishInbox: async () => ({ ok: true }),
    webhookKey: async () => ({ signing_pub_b64: 'W' }),
    openDm: async (_t: string, appId: string) => ({ id: data().dm.ids[appId] }),
    report: async () => ({}),
    // Item 11: Command permissions.
    commandPermissions: async () => data().cmdPerms,
    putCommandPermissions: async (_t: string, _s: string, appId: string, id: string, permissions: unknown[]) => {
        await new Promise((r) => setTimeout(r, 150));
        if (data().saveFail) throw new AppsApiError('RATE_LIMITED', 429);
        return { id, application_id: appId, guild_id: data().cmdPerms.guild_id, permissions };
    },
    serverRoles: async () => data().roles,
    serverChannels: async () => data().channels,
    serverMembers: async () => data().members,
    // Bot pictures (contract 9.5.e): the harness registers encrypted pictures in __appsHarness.pictures.
    appImage: async (_t: string, appId: string, which: string) => {
        const p = data().pictures?.[`app:${appId}:${which}`];
        if (!p) throw new AppsApiError('NOT_FOUND', 404);
        return p;
    },
    appImageUpload: async () => ({ attachment_id: id(), upload_url: 'about:blank' }),
    setAppImage: async () => ({}),
    clearAppImage: async () => ({}),
    directory: async (_t: string, p: { q?: string; category?: string; sort?: string; cursor?: string }) => {
        await new Promise((r) => setTimeout(r, 120));
        if (data().directoryFail) throw new AppsApiError('ERROR', 500);
        let items = (data().directory as any[]).filter((b) => (!p.category || b.categories.includes(p.category)) && (!p.q || (b.name + ' ' + b.summary).toLowerCase().includes(p.q.toLowerCase())));
        if (p.sort === 'name') items = [...items].sort((a, b) => a.name.localeCompare(b.name));
        const start = p.cursor ? Number(p.cursor) : 0;
        const page = items.slice(start, start + 12);
        return { items: page, next_cursor: start + 12 < items.length ? String(start + 12) : null };
    },
    directoryCategories: async () => {
        const counts: Record<string, number> = {};
        for (const b of data().directory as any[]) for (const c of b.categories) counts[c] = (counts[c] ?? 0) + 1;
        return { total: (data().directory as any[]).length, categories: Object.entries(counts).map(([id, count]) => ({ id, count })) };
    },
    directoryDetail: async (_t: string, id: string) => (data().detail as (id: string) => unknown)(id),
    directoryReport: async () => ({ ok: true }),
    // Store reviews (S6): data().reviews(kind, id) gives the list; writes echo back.
    reviews: async (_t: string, kind: string, id: string) => (data().reviews as (k: string, i: string) => unknown)(kind, id),
    writeReview: async (_t: string, _k: string, _i: string, b: { stars: number; body?: string | null }) => ({ id: id(), stars: b.stars, body: b.body ?? null, created_at: new Date().toISOString(), edited_at: null, author: { user_id: 'me', username: 'you', avatar_url: null }, helpful_count: 0, helpful_by_me: false, mine: true, reply: null }),
    deleteReview: async () => ({ ok: true }),
    setReviewHelpful: async (_t: string, _r: string, on: boolean) => ({ helpful_count: on ? 1 : 0, helpful_by_me: on }),
    reportReview: async () => ({ ok: true }),
    replyToReview: async (_t: string, _r: string, body: string) => ({ body, created_at: new Date().toISOString(), edited: false, developer_name: 'Harbor Labs' }),
    deleteReviewReply: async () => ({ ok: true }),
    // Bot DMs (harness scene "dm" / "dmblocked").
    // Bot pictures/status scenes keep profiles in data().profiles; the DM scenes in data().dm.profiles.
    publicProfile: async (_t: string, appId: string) => data().profiles?.[appId] ?? data().dm?.profiles?.[appId] ?? { name: 'Bot', verified: false, bot: null },
    listDms: async () => Object.entries(data().dm.ids).map(([application_id, id]) => ({ id, application_id })),
    dmMessages: async (_t: string, dmId: string) => ({ messages: data().dm.messages[dmId] ?? [] }),
    friendStatus: async () => ({ status: data().dm.blocked ? 'blocked' : 'none' }),
    block: async () => ({}), unblock: async () => ({}), closeDm: async () => ({}),
    ownIdentities: async () => [{ device_id: '00000000-0000-4000-8000-000000000009', identity_key_pub_b64: 'OWN9' }],
    ownBundles: async () => [],
    sendDm: async () => { throw new AppsApiError('NETWORK', null); },
};
