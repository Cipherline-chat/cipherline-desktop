/**
 * Discover (public server discovery, phase 1): the app side of apps/api/src/discovery.
 *
 * Everything here is plain server metadata the owner chose to publish (name, tagline, category, tags, language, counts).
 * No message content exists on any of these routes: every server stays end-to-end encrypted, listed or not. Joining
 * from Discover hands the app an ordinary invite code, and the normal join dialog (rules, join checks, waiting list,
 * keys) does the rest, so there is exactly one join path.
 *
 * UX only: every rule (who may list, readiness, rate limits, who may report) is enforced by the API.
 */
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { t } from '../../i18n';

export type ListingStatus = 'draft' | 'pending' | 'changes_requested' | 'rejected' | 'listed' | 'delisted';
export type ReadinessTarget =
    | 'account_security' | 'roles' | 'rules_gate' | 'server_guide' | 'safety_level' | 'safety_join' | 'safety_raid' | 'rules_media' | 'channels';

export interface ReadinessItem {
    id: string;
    met: boolean;
    label: string;
    detail: string | null;
    target: ReadinessTarget | null;
    unlock_at: string | null;
    target_ids?: string[];
}

export interface OwnerListing {
    slug: string;
    status: ListingStatus;
    hidden: boolean;
    /** The card line (the start of the description). */
    tagline: string;
    /** The one "about" text: the server description. */
    description?: string;
    category: string;
    tags: string[];
    language: string;
    featured: boolean;
    review_note: string | null;
    reviewed_at: string | null;
    submitted_at: string | null;
    listed_at: string | null;
    delisted_until: string | null;
}

export interface OwnerView {
    available: boolean;
    is_owner: boolean;
    /** Members now, and the rounded label Discover shows ("1.2K"). */
    members: number;
    members_label: string;
    ready: boolean;
    readiness: ReadinessItem[];
    suggested_slug: string;
    listing: OwnerListing | null;
    public_url: string | null;
    /** The official Cipherline server: may claim a reserved page name. */
    official?: boolean;
}

export interface EncImage { attachment_id: string; key_b64: string; nonce_b64: string }

export interface PublicListing {
    server_id: string;
    slug: string;
    name: string;
    tagline: string;
    category: string;
    tags: string[];
    language: string;
    featured: boolean;
    members: number;
    members_label: string;
    icon: EncImage | null;
    banner: EncImage | null;
}

export interface ListingPreview extends PublicListing {
    description: string | null;
    rules: string[];
    channels: Array<{ name: string; kind: string }>;
}

export interface BrowseResult {
    items: PublicListing[];
    featured: PublicListing[];
    total: number;
    offset: number;
    limit: number;
    available: boolean;
}

export interface Option { id: string; label: string }
export interface DiscoveryMeta {
    categories: Option[];
    languages: Option[];
    report_types: string[];
    limits: { slug_min: number; slug_max: number; tagline_min: number; tagline_max: number; description_min?: number; description_max?: number; tags_max: number; tag_max_chars: number };
    /** May this account use Discover (tester preview, API common/preview-access.ts)? Absent on an older API = yes. */
    visible?: boolean;
    /** Open to testers only, not public yet. */
    preview?: boolean;
}

export interface CardDraft {
    slug?: string;
    description?: string;
    category?: string;
    tags?: string[];
    language?: string;
}

const auth = (token: string | null) => ({ headers: { Authorization: `Bearer ${token ?? ''}` } });

export async function getMeta(token: string | null): Promise<DiscoveryMeta> {
    return (await axios.get(apiUrl`/discovery/meta`, auth(token))).data;
}
export async function getOwnerView(token: string | null, serverId: string): Promise<OwnerView> {
    return (await axios.get(apiUrl`/servers/${serverId}/discovery`, auth(token))).data;
}
export async function saveCard(token: string | null, serverId: string, card: CardDraft): Promise<OwnerView> {
    return (await axios.put(apiUrl`/servers/${serverId}/discovery`, card, auth(token))).data;
}
export async function submitListing(token: string | null, serverId: string): Promise<OwnerView> {
    return (await axios.post(apiUrl`/servers/${serverId}/discovery/submit`, {}, auth(token))).data;
}
export async function withdrawListing(token: string | null, serverId: string): Promise<OwnerView> {
    return (await axios.post(apiUrl`/servers/${serverId}/discovery/withdraw`, {}, auth(token))).data;
}
export async function browse(token: string | null, q: { q?: string; category?: string; language?: string; offset?: number; limit?: number }): Promise<BrowseResult> {
    const params: Record<string, string | number> = {};
    if (q.q) params.q = q.q;
    if (q.category) params.category = q.category;
    if (q.language) params.language = q.language;
    if (q.offset) params.offset = q.offset;
    if (q.limit) params.limit = q.limit;
    return (await axios.get(apiUrl`/discovery/servers`, { ...auth(token), params })).data;
}
export async function getPreview(token: string | null, slug: string): Promise<ListingPreview> {
    return (await axios.get(apiUrl`/discovery/servers/${slug}`, auth(token))).data;
}
export async function getJoinCode(token: string | null, slug: string): Promise<{ invite_code: string; server_id: string }> {
    return (await axios.post(apiUrl`/discovery/servers/${slug}/join`, {}, auth(token))).data;
}
export async function reportServer(token: string | null, body: { server_id: string; report_type: string; description?: string }): Promise<void> {
    await axios.post(apiUrl`/discovery/reports`, body, auth(token));
}

/** The API's own words when it gave any (they are written for people), else a calm fallback. */
export function errorText(e: unknown, fallback: string): string {
    const d = (e as { response?: { status?: number; data?: { message?: unknown; code?: unknown } } })?.response;
    if (d?.status === 429) return t('That was a lot of clicks. Wait a moment and try again.');
    if (d?.data?.code === 'MIGRATION_PENDING') return t('Discover isn’t switched on yet. Try again later.');
    const m = d?.data?.message;
    if (typeof m === 'string' && m.trim()) return m;
    if (Array.isArray(m) && typeof m[0] === 'string') return m[0];
    return fallback;
}

export function errorCode(e: unknown): string | null {
    const c = (e as { response?: { data?: { code?: unknown } } })?.response?.data?.code;
    return typeof c === 'string' ? c : null;
}

/** A stable hue per server, so a card with no banner still looks like itself. */
export function tintOf(id: string): number {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return h % 360;
}

/** Clean one tag the way the API does (lower case, letters, digits, dashes), so the chip shows what will be saved. */
export function cleanTagInput(raw: string): string {
    return raw.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 24);
}

/** Field problems the API returns with a 400 on save ({ problems: { slug: '…' } }). */
export function fieldProblems(e: unknown): Record<string, string> {
    const p = (e as { response?: { data?: { problems?: unknown } } })?.response?.data?.problems;
    if (!p || typeof p !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(p as Record<string, unknown>)) if (typeof v === 'string') out[k] = v;
    return out;
}

/** Report reasons, said the way the app's other report dialogs say them. */
export const REPORT_REASON_LABEL: Record<string, string> = {
    get csam() { return t('Sexual content involving a child'); },
    get grooming() { return t('Grooming or targeting children'); },
    get trafficking() { return t('Human trafficking'); },
    get ncii() { return t('Intimate images shared without consent'); },
    get hate() { return t('Hate or harassment of a group'); },
    get terrorism() { return t('Terrorism or violent extremism'); },
    get violence() { return t('Threats or violence'); },
    get harassment() { return t('Harassment or bullying'); },
    get spam() { return t('Spam or scams'); },
    get impersonation() { return t('Pretending to be someone else'); },
    get other() { return t('Something else'); },
};

/** Category labels, translated on the app side (the API's are English). */
export const CATEGORY_LABEL: Record<string, string> = {
    get gaming() { return t('Gaming'); },
    get tech() { return t('Tech'); },
    get music() { return t('Music'); },
    get art() { return t('Art'); },
    get study() { return t('Study'); },
    get creators() { return t('Creators'); },
    get languages() { return t('Languages'); },
    get sports() { return t('Sports'); },
    get social() { return t('Social & hangouts'); },
    get anime() { return t('Anime & manga'); },
    get movies() { return t('Film & TV'); },
    get books() { return t('Books & writing'); },
    get business() { return t('Business & careers'); },
    get other() { return t('Other'); },
};
/** The short card line: the start of the description, cut at a word (the API cuts the same way). */
export function cardLine(text: string, max = 120): string {
    const s = text.replace(/\s+/g, ' ').trim();
    if (s.length <= max) return s;
    const cut = s.slice(0, max - 1);
    const sp = cut.lastIndexOf(' ');
    return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s.,;:!?-]+$/, '')}…`;
}
export const categoryLabel = (id: string, meta?: DiscoveryMeta | null): string =>
    CATEGORY_LABEL[id] ?? meta?.categories.find(c => c.id === id)?.label ?? id;

/** Tag ideas per category, shown as one-click chips in the listing form. Tags stay free words; these only save typing. */
export const SUGGESTED_TAGS: Readonly<Record<string, readonly string[]>> = {
    gaming: ['pc gaming', 'co-op', 'competitive', 'indie games', 'retro', 'speedrunning', 'minecraft', 'lfg'],
    tech: ['privacy', 'encryption', 'open source', 'security', 'programming', 'self-hosting', 'linux', 'cybersecurity'],
    music: ['producers', 'listening', 'djs', 'guitar', 'beats', 'feedback'],
    art: ['digital art', 'drawing', 'feedback', 'commissions', '3d', 'photography'],
    study: ['homework help', 'college', 'exam prep', 'science', 'math', 'study together'],
    creators: ['streamers', 'youtube', 'collabs', 'feedback', 'video editing', 'growth'],
    languages: ['language exchange', 'practice', 'beginners', 'conversation', 'immersion'],
    sports: ['fitness', 'football', 'basketball', 'running', 'training', 'fantasy'],
    social: ['chill', 'friends', 'hangout', 'memes', 'voice chat', 'new friends'],
    anime: ['anime', 'manga', 'watch parties', 'cosplay', 'seasonal', 'discussion'],
    movies: ['movies', 'tv shows', 'watch parties', 'reviews', 'discussion', 'streaming'],
    books: ['book club', 'writing', 'fantasy', 'sci-fi', 'poetry', 'feedback'],
    business: ['startups', 'careers', 'freelance', 'networking', 'marketing', 'remote work'],
    other: ['official', 'announcements', 'support', 'feedback', 'community', 'updates', 'help', 'events'],
};
