/**
 * Server notices drawn on THIS device (docs/plans/mod-automations-api.md section 3): the server sends `server:automation_notice` with ids only
 * (`kind`, `template_id`, `variant_template_ids`, `channel_id`); the words come from the moderator's end-to-end encrypted template
 * (utils/serverTemplates.ts) or, when there is none, a plain default. The server never composes message text. Pure + injected I/O, tested in
 * automationNotices.test.ts.
 */
import { DEFAULT_TEMPLATE_TEXT, pickVariant, renderTemplate, type LoadTemplateResult, type TemplateKind, type TemplateVars } from './serverTemplates';
import type { AutomationNoticeDetail } from './modEvents';
import { t } from '../i18n';

/** Template ids the server itself uses (no policy message behind them). */
export const BUILTIN_NOTICE_TEXT: Record<string, string> = {
    get activity_counting_on() { return t('Activity counting is on in \'{\'server\'}\'. It keeps only totals, and you can opt out from the Leaderboard page in the server menu.'); },
    // The "Check in on new members after a day" recipe: a custom notice has no default wording, so the recipe names this one.
    get check_in() { return t('Hi \'{\'user\'}\', just checking in. You have not picked up a role in \'{\'server\'}\' yet. Have a look at the rules and the welcome channel to get started.'); },
};

/** What the device knows about the people, places and roles a notice names. Anything unknown stays undefined (a neutral word is shown, never a wrong name). */
export interface NoticeLookups {
    me: { id: string; username?: string | null };
    serverName?: string;
    channel?: { name: string; kind?: string } | null;
    roleName?: string;
    /** The name of `detail.actor_user_id` when that is somebody other than the reader. */
    actorName?: string;
}

/** A channel as people say it: text channels get a "#", voice rooms and calls do not. */
export const channelLabel = (c: { name: string; kind?: string }): string => (c.kind === 'voice' || c.kind === 'huddle' ? c.name : `#${c.name}`);

/** Does the notice's actor differ from the person reading it (a call started by somebody else)? */
export const actorIsOther = (d: Pick<AutomationNoticeDetail, 'actor_user_id'>, meId: string): boolean =>
    !!d.actor_user_id && d.actor_user_id.toLowerCase() !== meId.toLowerCase();

/**
 * The fill-ins for one notice, from what the server named. {user} is the PERSON THE EVENT IS ABOUT: the caller of a call ping, otherwise the
 * reader (a welcome or a level-up is about them). It is never the reader's own name on somebody else's event.
 */
export function buildNoticeVars(d: AutomationNoticeDetail, look: NoticeLookups): TemplateVars {
    const vars: TemplateVars = {};
    const user = actorIsOther(d, look.me.id) ? look.actorName : look.me.username;
    if (user) vars.user = user;
    if (look.serverName) vars.server = look.serverName;
    if (look.channel) vars.channel = channelLabel(look.channel);
    if (look.roleName) vars.role = look.roleName;
    return vars;
}

export const NOTICE_TITLE: Record<string, string> = {
    get welcome() { return t('Welcome'); }, get level_up() { return t('Level up'); }, get role_added() { return t('New role'); }, get call_ping() { return t('A call started'); }, get custom() { return t('From the server'); },
};
export const noticeTitle = (kind: string, serverName?: string): string => {
    // The server's level is the SERVER's: the app's own profile level-up keeps the word "Level". The card names the server instead.
    if (kind === 'level_up') return serverName?.trim() ? t('New level in {serverName}', { serverName: serverName.trim() }) : t('New level in this server');
    return NOTICE_TITLE[kind] ?? NOTICE_TITLE.custom;
};

/**
 * A server's card and the app's own level-up celebration must never share the screen (the celebration covers the card). The server card goes
 * first: the app's celebration waits while one is being prepared (`hold`) or shown (an `.anh-card` on screen), and a card that is ready while the
 * celebration is up waits for it to close.
 */
let cardsPreparing = 0;
export const serverCardGate = {
    hold(): () => void { cardsPreparing++; let done = false; return () => { if (!done) { done = true; cardsPreparing = Math.max(0, cardsPreparing - 1); } }; },
    busy(): boolean { return cardsPreparing > 0; },
};

const KINDS = new Set<string>(['welcome', 'level_up', 'role_added', 'call_ping', 'custom']);
const asKind = (k: string): TemplateKind => (KINDS.has(k) ? (k as TemplateKind) : 'custom');

export interface ResolvedNotice { title: string; text: string; source: 'template' | 'builtin' | 'default' }
export type LoadFn = (id: string, kind: TemplateKind) => Promise<LoadTemplateResult>;

/** Which template this member sees: several welcome wordings are spread evenly and a member always gets the same one. */
export function chooseTemplateId(d: Pick<AutomationNoticeDetail, 'template_id' | 'variant_template_ids'>, seed: string): string | null {
    const ids = [...new Set([...(d.template_id ? [d.template_id] : []), ...d.variant_template_ids])];
    return pickVariant(ids, seed);
}

/**
 * The text to show, or null when there is nothing worth showing (a custom notice with no wording: the server's own pings need text to mean anything).
 * `unavailable` is retried once (the policy key may still be arriving) before falling back to the default for the kind; a template that does not verify is
 * never shown (default instead).
 */
export async function resolveNotice(d: AutomationNoticeDetail, seed: string, vars: TemplateVars, load: LoadFn, wait: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms))): Promise<ResolvedNotice | null> {
    const kind = asKind(d.kind);
    const title = noticeTitle(d.kind, vars.server);
    const id = chooseTemplateId(d, seed);
    if (id && BUILTIN_NOTICE_TEXT[id]) return { title, text: renderTemplate(BUILTIN_NOTICE_TEXT[id], vars), source: 'builtin' };
    if (id) {
        let r = await load(id, kind);
        if (r.kind === 'unavailable') { await wait(2500); r = await load(id, kind); }
        // A template with no words in it is never shown as an empty card: it falls through to the default for the kind (or nothing).
        if (r.kind === 'ok' && r.text.trim()) return { title, text: renderTemplate(r.text, vars), source: 'template' };
    }
    const fallback = DEFAULT_TEMPLATE_TEXT[kind];
    if (!fallback.trim()) return null;
    return { title, text: renderTemplate(fallback, vars), source: 'default' };
}

/**
 * A true duplicate delivery of ONE event (the same notice published twice, a reconnect replay) is shown once. It is told apart by EVERYTHING the
 * event carries (kind, automation, template, wordings, channel, role, person), and by being close in time: a repeat delivery lands within a
 * moment, so only that moment counts as the same event. Two different notices (another wording, kind or branch of the automation) never match,
 * and the same notice 10 seconds later is a new one (it used to be hidden for a full minute, so a second welcome never showed).
 */
export const NOTICE_DUPLICATE_WINDOW_MS = 3_000;
export class NoticeDeduper {
    private readonly seen = new Map<string, number>();
    private readonly windowMs: number;
    private readonly max: number;
    constructor(windowMs = NOTICE_DUPLICATE_WINDOW_MS, max = 50) { this.windowMs = windowMs; this.max = max; }
    shouldShow(d: AutomationNoticeDetail, now: number = Date.now()): boolean {
        const key = [d.server_id, d.kind, d.automation_id ?? '', d.template_id ?? '', [...d.variant_template_ids].sort().join(','), d.channel_id ?? '', d.role_id ?? '', d.actor_user_id ?? ''].join('|');
        const at = this.seen.get(key);
        if (at !== undefined && now - at < this.windowMs) return false;
        this.seen.set(key, now);
        if (this.seen.size > this.max) this.seen.delete(this.seen.keys().next().value as string);
        return true;
    }
}
