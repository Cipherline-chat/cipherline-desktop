/**
 * Role menu logic (docs/plans/mod-automations-api.md section 6, SPEC 5.13): the builder's draft and its plain-language rules, the starters, the
 * save body, one error map, and the MEMBER side (what a click does in each mode, as words, and which options are locked).
 * Pure (no React, no I/O): unit-tested in roleMenuModel.test.ts. The server stays the judge (roles exist, never a powerful role, caps under a
 * lock): this file only stops what the shared validator already knows is wrong and says it in words.
 */
import { AUTOMATION_LIMITS, ROLE_MENU_MODES, validateRoleMenu, type RoleMenu, type RoleMenuMode, type RoleMenuOption } from '@cipherline/shared';
import { mapAutomationError, roleIsDangerous, type AutoError, type RoleLite } from './automationsModel';
import type { RoleMenuRow } from './welcomeModel';
import { t } from '../../../i18n';

export const MAX_OPTIONS = AUTOMATION_LIMITS.roleMenuOptions;
export const MAX_MENUS = AUTOMATION_LIMITS.roleMenus;

// ── How picking works ───────────────────────────────────────────────────────────────────────────────

export interface ModeCard { mode: RoleMenuMode; title: string; body: string; example: string }
/** Plain names first; the technical word never shows. Order = how often people want it. */
export const MODE_CARDS: readonly ModeCard[] = [
    { mode: 'multi', get title() { return t('Pick any'); }, get body() { return t('Members turn roles on and off, as many as they like.'); }, example: 'Game and ping roles' },
    { mode: 'unique', get title() { return t('Pick one'); }, get body() { return t('Choosing a role swaps out their other pick from this menu.'); }, example: 'Colours, regions' },
    { mode: 'add_only', get title() { return t('Add only (verify)'); }, get body() { return t('A button that gives a role. It never takes one away.'); }, example: 'A "I agree" button' },
    { mode: 'remove_only', get title() { return t('Remove only'); }, get body() { return t('Lets members give up a role. It never adds one.'); }, example: 'Leave a spoiler role' },
    { mode: 'permanent', get title() { return t('Pick one, forever'); }, get body() { return t('One choice that cannot be changed through the menu afterwards.'); }, example: 'Choose a team for a season' },
    { mode: 'timed', get title() { return t('For a while'); }, get body() { return t('Like Pick any, but every role runs out after a number of days.'); }, example: 'A 7 day event role' },
];
export const MODE_TITLE: Record<RoleMenuMode, string> = Object.fromEntries(MODE_CARDS.map(c => [c.mode, c.title])) as Record<RoleMenuMode, string>;

/** Modes where "most picks" means something. */
export const hasMaxPicks = (m: RoleMenuMode): boolean => m === 'multi' || m === 'timed';
/** Modes that need at least two options to make sense (the shared validator says so too). */
export const needsTwoOptions = (m: RoleMenuMode): boolean => m === 'unique' || m === 'permanent';

// ── The draft ───────────────────────────────────────────────────────────────────────────────────────

/** An option as typed: the role may still be empty while the person is working. */
export interface DraftOption { id: string; role_id: string; label: string; emoji: string; limit: string }
export interface MenuDraft {
    name: string; channel_id: string | null; mode: RoleMenuMode; max_picks: string; timed_days: string;
    required_role_id: string | null; blocked_role_ids: string[]; also_remove_role_ids: string[]; group_id: string; expires_at: string; paused: boolean;
    options: DraftOption[];
}

const nextOptionId = (opts: readonly { id: string }[]): string => {
    const used = new Set(opts.map(o => o.id));
    for (let i = 1; i <= MAX_OPTIONS + 1; i++) if (!used.has(`o${i}`)) return `o${i}`;
    return `o${Date.now()}`;
};
export const blankOption = (opts: readonly { id: string }[], over: Partial<DraftOption> = {}): DraftOption => ({ id: nextOptionId(opts), role_id: '', label: '', emoji: '', limit: '', ...over });

export function blankDraft(channelId: string | null = null): MenuDraft {
    return {
        name: '', channel_id: channelId, mode: 'multi', max_picks: '', timed_days: '', required_role_id: null, blocked_role_ids: [], also_remove_role_ids: [],
        group_id: '', expires_at: '', paused: false, options: [blankOption([])],
    };
}

export interface Starter { id: 'colour' | 'region' | 'verify'; title: string; blurb: string; draft: (channelId: string | null) => MenuDraft }
const opts = (labels: string[], emoji: string[] = []): DraftOption[] => labels.reduce<DraftOption[]>((acc, label, i) => [...acc, blankOption(acc, { label, emoji: emoji[i] ?? '' })], []);
export const STARTERS: readonly Starter[] = [
    { id: 'colour', get title() { return t('Colour roles'); }, get blurb() { return t('Pick one colour. Create a role for each, then choose it here.'); }, draft: c => ({ ...blankDraft(c), name: t('Pick a colour'), mode: 'unique', options: opts(['Red', 'Blue', 'Green']) }) },
    { id: 'region', get title() { return t('Region'); }, get blurb() { return t('Members say roughly where they are, so people can find others online at the same time.'); }, draft: c => ({ ...blankDraft(c), name: t('Region'), mode: 'unique', options: opts(['Americas', 'Europe & Africa', 'Asia & Oceania'], ['🌎', '🌍', '🌏']) }) },
    { id: 'verify', get title() { return t('Verify'); }, get blurb() { return t('One button that gives a role, like "Member".'); }, draft: c => ({ ...blankDraft(c), name: t('Verify'), mode: 'add_only', options: opts(['I agree to the rules']) }) },
];

/** Stored menu -> editable draft (editing an existing menu). */
export function draftFromMenu(m: RoleMenu): MenuDraft {
    return {
        name: m.name, channel_id: m.channel_id, mode: m.mode, max_picks: m.max_picks ? String(m.max_picks) : '', timed_days: m.timed_days ? String(m.timed_days) : '',
        required_role_id: m.required_role_id ?? null, blocked_role_ids: [...m.blocked_role_ids], also_remove_role_ids: [...m.also_remove_role_ids], group_id: m.group_id ?? '',
        expires_at: m.expires_at ?? '', paused: m.paused,
        options: m.options.map(o => ({ id: o.id, role_id: o.role_id, label: o.label, emoji: o.emoji ?? '', limit: o.limit ? String(o.limit) : '' })),
    };
}

const posInt = (s: string): number | null => (/^\d{1,7}$/.test(s.trim()) && Number(s) > 0 ? Number(s) : null);

/** Draft -> the document the API stores. Empty optional fields are left out (the validator rejects unknown/empty ones). */
export function menuFromDraft(d: MenuDraft): RoleMenu {
    const menu: RoleMenu = {
        name: d.name.trim(), channel_id: d.channel_id, mode: d.mode, blocked_role_ids: d.blocked_role_ids, also_remove_role_ids: d.also_remove_role_ids, paused: d.paused,
        options: d.options.map(o => {
            const out: RoleMenuOption = { id: o.id, role_id: o.role_id, label: o.label.trim() };
            if (o.emoji.trim()) out.emoji = o.emoji.trim();
            const lim = posInt(o.limit);
            if (lim) out.limit = lim;
            return out;
        }),
    };
    if (hasMaxPicks(d.mode)) { const n = posInt(d.max_picks); if (n) menu.max_picks = n; }
    if (d.mode === 'timed') { const n = posInt(d.timed_days); if (n) menu.timed_days = n; }
    if (d.required_role_id) menu.required_role_id = d.required_role_id;
    if (d.group_id.trim()) menu.group_id = d.group_id.trim();
    if (d.expires_at.trim()) menu.expires_at = d.expires_at.trim();
    return menu;
}

/** Switching the mode drops the fields that stop making sense, so a hidden leftover can never reach the server. */
export function withMode(d: MenuDraft, mode: RoleMenuMode): MenuDraft {
    return { ...d, mode, max_picks: hasMaxPicks(mode) ? d.max_picks : '', timed_days: mode === 'timed' ? (d.timed_days || '7') : '' };
}

// ── Problems, in words ──────────────────────────────────────────────────────────────────────────────

const FIELD_WORD: Record<string, string> = {
    get NAME() { return t('Give the menu a name (up to 60 characters).'); },
    get OPTIONS() { return t('A menu needs 1 to {MAX_OPTIONS} roles. Pick one and Pick one forever need at least two.', { MAX_OPTIONS }); },
    get ROLE_ID() { return t('Choose a role for every row.'); },
    get LABEL() { return t('Every row needs a label (up to 40 characters).'); },
    get DUPLICATE_ROLE() { return t('A role can be offered only once in a menu.'); },
    get DUPLICATE() { return t('Two rows share the same id. Remove one and add it again.'); },
    get MAX_PICKS() { return t('"Most picks" must be a number from 1 to {MAX_OPTIONS}.', { MAX_OPTIONS }); },
    get TIMED_DAYS() { return t('Choose how many days (1 to 365) a role lasts.'); },
    get SELF_REMOVE() { return t('A menu cannot take away a role it also offers.'); },
    get LIMIT() { return t('A cap must be 1 or more.'); },
    get EMOJI() { return t('That emoji is too long.'); },
    get EXPIRES() { return t('That end date is not valid.'); },
    get GROUP() { return t('A link name uses letters, numbers, dots, dashes and underscores only.'); },
};

/** What stops "Publish", as plain sentences, first the ones in the order a person fills the page. Empty = ready. */
export function draftProblems(d: MenuDraft, roles: readonly RoleLite[] = []): string[] {
    const out: string[] = [];
    if (!d.name.trim()) out.push(FIELD_WORD.NAME);
    if (d.options.some(o => !o.role_id)) out.push(FIELD_WORD.ROLE_ID);
    if (d.options.some(o => !o.label.trim())) out.push(FIELD_WORD.LABEL);
    if (d.options.some(o => o.limit.trim() && !posInt(o.limit))) out.push(FIELD_WORD.LIMIT);
    if (hasMaxPicks(d.mode) && d.max_picks.trim() && !posInt(d.max_picks)) out.push(FIELD_WORD.MAX_PICKS);
    if (d.mode === 'timed' && !posInt(d.timed_days)) out.push(FIELD_WORD.TIMED_DAYS);
    if (d.expires_at.trim() && Number.isNaN(Date.parse(d.expires_at))) out.push(FIELD_WORD.EXPIRES);
    const byId = new Map(roles.map(r => [r.role_id.toLowerCase(), r]));
    const danger = d.options.map(o => byId.get(o.role_id.toLowerCase())).filter((r): r is RoleLite => !!r && roleIsDangerous(r));
    if (danger.length) out.push(`${danger.map(r => r.name).join(', ')} ${danger.length === 1 ? 'carries' : 'carry'} a powerful permission. A role menu can never hand that out.`);
    if (!out.length) {
        const v = validateRoleMenu(menuFromDraft(d));
        if (!v.ok) for (const e of v.errors) { const w = FIELD_WORD[e.code] ?? e.message; if (!out.includes(w)) out.push(w); }
    }
    return out;
}

/** Roles the builder may offer for options: not @everyone, never powerful. */
export const offerableRoles = (roles: readonly RoleLite[]): RoleLite[] => roles.filter(r => !r.is_everyone && !roleIsDangerous(r)).sort((a, b) => b.position - a.position);

/** Roles not yet used by another row, plus this row's own (so its picker still shows its choice). */
export const rolesLeftFor = (all: readonly RoleLite[], d: MenuDraft, optionId: string): RoleLite[] => {
    const taken = new Set(d.options.filter(o => o.id !== optionId && o.role_id).map(o => o.role_id.toLowerCase()));
    return all.filter(r => !taken.has(r.role_id.toLowerCase()));
};

// ── Edits (immutable helpers the builder uses) ──────────────────────────────────────────────────────

export const addOption = (d: MenuDraft): MenuDraft => (d.options.length >= MAX_OPTIONS ? d : { ...d, options: [...d.options, blankOption(d.options)] });
export const removeOption = (d: MenuDraft, id: string): MenuDraft => (d.options.length <= 1 ? d : { ...d, options: d.options.filter(o => o.id !== id) });
export const patchOption = (d: MenuDraft, id: string, patch: Partial<DraftOption>): MenuDraft => ({ ...d, options: d.options.map(o => (o.id === id ? { ...o, ...patch } : o)) });
export function moveOption(d: MenuDraft, id: string, by: -1 | 1): MenuDraft {
    const i = d.options.findIndex(o => o.id === id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= d.options.length) return d;
    const next = d.options.slice();
    [next[i], next[j]] = [next[j], next[i]];
    return { ...d, options: next };
}
/** Choosing a role for a row names it after the role when the label is still empty. */
export function chooseRole(d: MenuDraft, optionId: string, role: RoleLite | undefined): MenuDraft {
    const o = d.options.find(x => x.id === optionId);
    if (!o) return d;
    return patchOption(d, optionId, { role_id: role?.role_id ?? '', ...(role && !o.label.trim() ? { label: role.name.slice(0, 40) } : {}) });
}

/** The one-line summary under a menu's name: "Pick one · 6 roles · in #roles". */
export function summaryLine(d: Pick<MenuDraft, 'mode' | 'options' | 'max_picks' | 'timed_days'>): string {
    const n = d.options.length;
    const bits = [MODE_TITLE[d.mode], `${n} role${n === 1 ? '' : 's'}`];
    if (hasMaxPicks(d.mode) && posInt(d.max_picks)) bits.push(`up to ${posInt(d.max_picks)}`);
    if (d.mode === 'timed' && posInt(d.timed_days)) bits.push(`${posInt(d.timed_days)} days each`);
    return bits.join(' · ');
}

// ── Request + errors ────────────────────────────────────────────────────────────────────────────────

export const saveBody = (d: MenuDraft): { menu: RoleMenu } => ({ menu: menuFromDraft(d) });

const MENU_CODE_WORD: Record<string, string> = {
    get ROLE_MENU_CAP() { return t('A server can have at most {MAX_MENUS} role menus. Delete one first.', { MAX_MENUS }); },
    get ROLE_DANGEROUS() { return t('A role with a powerful permission can never be handed out by a menu.'); },
    get ROLE_ABOVE_EDITOR() { return t('One of those roles is at or above your highest role, so you cannot offer it.'); },
    get ROLE_NOT_FOUND() { return t('One of those roles no longer exists. Choose it again.'); },
    get ROLE_IS_EVERYONE() { return t('@everyone cannot be offered.'); },
    get CHANNEL_NOT_FOUND() { return t('That channel no longer exists. Choose another.'); },
    get INVALID_ROLE_MENU() { return t('The server did not accept that menu.'); },
};
export function mapMenuError(e: unknown): AutoError {
    const r = (e as { response?: { status?: number; data?: { code?: string; errors?: Array<{ code?: string; message?: string }> } } })?.response;
    const first = r?.data?.errors?.[0];
    const code = first?.code ?? r?.data?.code ?? '';
    if (code && MENU_CODE_WORD[code]) return { kind: code === 'ROLE_MENU_CAP' ? 'cap' : 'invalid', code, message: code === 'INVALID_ROLE_MENU' && first?.message ? first.message : MENU_CODE_WORD[code] };
    if (first?.code && FIELD_WORD[first.code]) return { kind: 'invalid', code: first.code, message: FIELD_WORD[first.code] };
    return mapAutomationError(e, t('The role menu did not save. Check your connection and try again.'));
}

// ── The member side ─────────────────────────────────────────────────────────────────────────────────

/** What `GET role-menus` adds per option for the asking member. */
export interface MemberOption { id: string; role_id: string; held_by_me: boolean; remaining?: number }
export interface MemberMenu { id: string; menu: RoleMenu; my_claim_role_id?: string | null; options?: MemberOption[] }

export type OptionState = 'held' | 'free' | 'full' | 'locked' | 'at_max';
export interface OptionView { id: string; role_id: string; label: string; emoji: string; state: OptionState; remaining: number | null; why: string | null; /** A click could do something (the server still decides). */ clickable: boolean }
export interface MenuView { options: OptionView[]; locked: string | null; hint: string }

const roleHeld = (m: MemberMenu, roleId: string): boolean => !!m.options?.find(o => o.role_id.toLowerCase() === roleId.toLowerCase())?.held_by_me;

/** The one sentence under a menu that tells the member what a click does. */
export function pickHint(menu: RoleMenu): string {
    switch (menu.mode) {
        case 'multi': return menu.max_picks ? `Pick up to ${menu.max_picks}. Click again to take one off.` : 'Pick any. Click again to take one off.';
        case 'unique': return 'Pick one. Choosing another swaps it.';
        case 'add_only': return 'Click to get the role.';
        case 'remove_only': return 'Click a role to give it up.';
        case 'permanent': return 'Pick one. This choice is permanent.';
        case 'timed': return `Each role lasts ${menu.timed_days ?? '?'} days.${menu.max_picks ? ` Pick up to ${menu.max_picks}.` : ''}`;
    }
}

/** Why the whole menu is closed for this member, or null. (The server decides again on every click.) */
export function menuLockedReason(m: MemberMenu, heldRoleIds: ReadonlySet<string> | null, now: number = Date.now()): string | null {
    const menu = m.menu;
    if (menu.paused) return t('This menu is paused right now.');
    if (menu.expires_at && Date.parse(menu.expires_at) <= now) return t('This menu has ended.');
    if (heldRoleIds) {
        if (menu.required_role_id && !heldRoleIds.has(menu.required_role_id.toLowerCase())) return t('You need a specific role to use this menu.');
        if (menu.blocked_role_ids.some(b => heldRoleIds.has(b.toLowerCase()))) return t('A role you have stops you using this menu.');
    }
    return null;
}

export function viewMenu(m: MemberMenu, heldRoleIds: ReadonlySet<string> | null = null, now: number = Date.now()): MenuView {
    const menu = m.menu;
    const locked = menuLockedReason(m, heldRoleIds, now);
    const heldCount = menu.options.filter(o => roleHeld(m, o.role_id)).length;
    const claimed = (m.my_claim_role_id ?? '').toLowerCase();
    const options = menu.options.map((o): OptionView => {
        const info = m.options?.find(x => x.id === o.id);
        const held = !!info?.held_by_me;
        const remaining = typeof info?.remaining === 'number' ? info.remaining : null;
        let state: OptionState = held ? 'held' : 'free';
        let why: string | null = null;
        if (locked) { state = held ? 'held' : 'locked'; why = locked; }
        else if (menu.mode === 'permanent' && (claimed || heldCount > 0)) { state = held ? 'held' : 'locked'; why = held ? null : 'You already made your permanent pick.'; }
        else if (menu.mode === 'remove_only' && !held) { state = 'locked'; why = 'You do not have this role.'; }
        else if (!held && remaining === 0) { state = 'full'; why = 'This role is full.'; }
        else if (!held && hasMaxPicks(menu.mode) && menu.max_picks && heldCount >= menu.max_picks) { state = 'at_max'; why = `You are at the most picks (${menu.max_picks}). Take one off first.`; }
        else if (menu.mode === 'add_only' && held) { state = 'held'; why = null; }
        const clickable = !locked && (state === 'free' || (state === 'held' && menu.mode !== 'permanent' && menu.mode !== 'add_only'));
        return { id: o.id, role_id: o.role_id, label: o.label, emoji: o.emoji ?? '', state, remaining, why, clickable };
    });
    return { options, locked, hint: pickHint(menu) };
}

/** A click: the body for `POST role-menus/:mid/select` (the role CLICKED; the server toggles it by mode). */
export const selectBody = (roleId: string): { role_ids: string[] } => ({ role_ids: [roleId] });

const SKIP_WORD: Record<string, string> = {
    get ALREADY_HAS() { return t('You already have that role.'); }, get DOES_NOT_HAVE() { return t('You do not have that role.'); }, get MENU_FULL() { return t('That role is full.'); }, get MAX_PICKS() { return t('You are at the most picks for this menu.'); },
    get ROLE_DANGEROUS() { return t('That role cannot be given by a menu.'); }, get ROLE_NOT_FOUND() { return t('That role no longer exists.'); }, get MENU_LOCKED() { return t('This pick is permanent.'); },
};
export interface SelectAnswer { added?: string[]; removed?: string[]; skipped?: Array<{ role_id: string; code: string }> }
/** What happened, as one sentence for a toast. */
export function selectWords(a: SelectAnswer | null | undefined, nameOf: (roleId: string) => string): { ok: boolean; text: string } {
    const added = a?.added ?? [], removed = a?.removed ?? [], skipped = a?.skipped ?? [];
    const bits: string[] = [];
    if (added.length) bits.push(t('You now have {nameOf}.', { nameOf: added.map(nameOf).join(', ') }));
    if (removed.length) bits.push(`Removed ${removed.map(nameOf).join(', ')}.`);
    if (!bits.length && skipped.length) return { ok: false, text: SKIP_WORD[skipped[0].code] ?? t('Nothing changed.') };
    return { ok: true, text: bits.join(' ') || t('Nothing changed.') };
}

const SELECT_CODE_WORD: Record<string, string> = {
    get MENU_FULL() { return t('That role is full.'); },
    get MENU_LOCKED() { return t('This menu is not available to you right now.'); },
    get NOT_IN_MENU() { return t('That role is not in this menu any more. The menu has been refreshed.'); },
};
const LOCK_REASON_WORD: Record<string, string> = {
    get PAUSED() { return t('This menu is paused right now.'); }, get EXPIRED() { return t('This menu has ended.'); }, get REQUIRED_ROLE() { return t('You need a specific role to use this menu.'); }, get BLOCKED_ROLE() { return t('A role you have stops you using this menu.'); }, get PERMANENT() { return t('This pick is permanent.'); },
};
export function mapSelectError(e: unknown): { message: string; refresh: boolean } {
    const r = (e as { response?: { status?: number; data?: { code?: string; reason?: string } } })?.response;
    const code = r?.data?.code ?? '';
    if (code === 'MENU_LOCKED' && r?.data?.reason && LOCK_REASON_WORD[r.data.reason]) return { message: LOCK_REASON_WORD[r.data.reason], refresh: true };
    if (code && SELECT_CODE_WORD[code]) return { message: SELECT_CODE_WORD[code], refresh: code === 'NOT_IN_MENU' || code === 'MENU_FULL' };
    if (r?.status === 429) return { message: t('Slow down a little, then try again.'), refresh: false };
    if (r?.status === 404) return { message: t('That menu no longer exists. The list has been refreshed.'), refresh: true };
    return { message: t('That did not work. Check your connection and try again.'), refresh: false };
}

/** The rows of a channel's menus (a member sees every menu the server has; the channel only decides where it is shown). */
export const menusForChannel = (menus: readonly RoleMenuRow[], channelId: string | null): RoleMenuRow[] =>
    channelId ? menus.filter(m => m.menu.channel_id && m.menu.channel_id.toLowerCase() === channelId.toLowerCase()) : [];

export { ROLE_MENU_MODES };
