/**
 * The "Review changes" sheet as a picture of the SERVER (owner, 2026-12-07: "show me a structure of the proposed changes"): categories with their
 * channels, the roles, the settings and the member actions, each marked added (+), changed (~), moved, removed (delete badge) or waiting for a
 * decision, with counts. One pure builder serves the three places the sheet appears: "Apply a template", "Import setup" and an AI assistant's
 * change set. No React, no network.
 *
 * Inputs are what the dry run already produced: the API's plan (adds, changes, conflicts), the server's current structure (the described export),
 * the desired structure (where a new channel goes), and an assistant's edits / deletes / member actions with their targets (directOps.ts). The tree
 * is DISPLAY ONLY: what runs is still the plan and the direct ops the review's fingerprint covers.
 */
import type { BlueprintV1, FieldChange, Op, Plan, Resolution } from '@cipherline/shared';
import { TOP_BAND_BASE, compareLayoutItems, isLabelDividerStyle, mergeTopLevel, type LayoutItemKind } from '@cipherline/shared';
import { fieldText, safetyChangeText, type ConflictRow } from './templateApplyModel';
import { t } from '../../i18n';
import { dangerousPermissions } from '../mcpAssistant/batch';

// ------------------------------------------------------------------ inputs

export interface TreeStructure {
    /** `style` set = a DIVIDER CATEGORY (its header is drawn as a labelled divider); `parent` set = a sub-category (one level). */
    categories: Array<{ id: string | null; ref: string; name: string; kind: string; position: number; parent: string | null; style?: string | null; color?: string | null; icon?: string | null }>;
    channels: Array<{ id: string | null; ref: string; name: string; kind: string; category: string | null; position: number }>;
    roles: Array<{ id: string | null; ref: string; name: string; position: number }>;
    /** Decorative dividers in the channel list: `category` is the container's ref (null = the top of the list). `before` (a desired one) = the
     *  channel / category ref it is drawn just above; absent = the end of its container. */
    dividers?: TreeDividerIn[];
}
export interface TreeDividerIn { id: string | null; ref: string; category: string | null; style: string; label: string | null; color: string | null; position: number | null; before?: string | null; list?: 'calls' }

const MAX_CHANNELS = 600, MAX_CATEGORIES = 200, MAX_ROLES = 250, MAX_DIVIDERS = 300;

/** Dividers as a blueprint carries them (`structure.dividers`, unknown[] in the shared type): every field checked. */
function readDividers(v: unknown): TreeDividerIn[] {
    return arr(v).slice(0, MAX_DIVIDERS).map(rec).filter((x) => !!s(x.ref, 200) || !!s(x.id, 80)).map((x) => ({
        id: s(x.id, 80), ref: s(x.ref, 200) ?? `d:${s(x.id, 80)}`, category: s(x.category, 200), style: s(x.style, 20) ?? 'line',
        label: s(x.label, 64), color: s(x.color, 9), position: typeof x.position === 'number' && Number.isFinite(x.position) ? x.position : null, before: s(x.before, 200),
        ...(x.list === 'calls' ? { list: 'calls' as const } : {}),
    }));
}

/** The parts of a blueprint the tree needs, small enough to travel in a review payload. Refs stay refs (the current server's refs in the described form). */
export function compactStructure(bp: BlueprintV1 | null | undefined): TreeStructure | null {
    const s = bp?.structure;
    if (!s) return null;
    return {
        categories: s.categories.slice(0, MAX_CATEGORIES).map((c) => ({
            id: c.id ?? null, ref: c.ref, name: c.name, kind: c.kind, position: c.position, parent: c.parent ?? null,
            ...(c.header_style ? { style: c.header_style, color: c.header_color ?? null } : {}), ...(c.icon_name ? { icon: c.icon_name } : {}),
        })),
        channels: s.channels.slice(0, MAX_CHANNELS).map((c) => ({ id: c.id ?? null, ref: c.ref, name: c.name, kind: c.kind, category: c.category, position: c.position })),
        roles: s.roles.filter((r) => r.ref !== 'r:everyone').slice(0, MAX_ROLES).map((r) => ({ id: r.id ?? null, ref: r.ref, name: r.name, position: r.position })),
        ...(Array.isArray(s.dividers) && s.dividers.length ? { dividers: readDividers(s.dividers) } : {}),
    };
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown, max = 160): string | null => (typeof v === 'string' ? v.slice(0, max) : null);
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** A structure read back out of a review payload: every field checked, nothing trusted to be the right type. */
export function readStructure(v: unknown): TreeStructure | null {
    if (!v || typeof v !== 'object') return null;
    const o = rec(v);
    const ok = (x: Record<string, unknown>) => !!s(x.ref, 200) && s(x.name) !== null;
    return {
        categories: arr(o.categories).slice(0, MAX_CATEGORIES).map(rec).filter(ok).map((x) => ({
            id: s(x.id, 80), ref: s(x.ref, 200)!, name: s(x.name)!, kind: s(x.kind, 20) ?? 'text', position: n(x.position), parent: s(x.parent, 200),
            ...(s(x.style, 20) ? { style: s(x.style, 20), color: s(x.color, 9) } : {}), ...(s(x.icon, 60) ? { icon: s(x.icon, 60) } : {}),
        })),
        channels: arr(o.channels).slice(0, MAX_CHANNELS).map(rec).filter(ok).map((x) => ({ id: s(x.id, 80), ref: s(x.ref, 200)!, name: s(x.name)!, kind: s(x.kind, 20) ?? 'text', category: s(x.category, 200), position: n(x.position) })),
        roles: arr(o.roles).slice(0, MAX_ROLES).map(rec).filter(ok).map((x) => ({ id: s(x.id, 80), ref: s(x.ref, 200)!, name: s(x.name)!, position: n(x.position) })),
        ...(Array.isArray(o.dividers) ? { dividers: readDividers(o.dividers) } : {}),
    };
}

/** The server's channel list as the app loads it (`GET .../categories?tree=1`, `GET .../dividers?list=all`), only the fields the preview needs. */
export interface LiveLayout {
    categories: Array<{ category_id: string; parent_category_id?: string | null; header_style?: string | null; header_color?: string | null; icon_name?: string | null }>;
    dividers: Array<{ divider_id: string; parent_category_id: string | null; position: number; style: string; label: string | null; color: string | null }>;
}

/**
 * Fill in what a described server leaves out, from the live channel list: divider-category looks, icons, sub-category parents, and the
 * dividers themselves (matched by id). A structure that already carries dividers keeps its own. Display only.
 */
export function withLiveLayout(st: TreeStructure | null, live: LiveLayout | null | undefined): TreeStructure | null {
    if (!st || !live) return st;
    const byId = new Map(live.categories.map((c) => [c.category_id, c]));
    const refOfId = new Map(st.categories.flatMap((c) => (c.id ? [[c.id, c.ref] as const] : [])));
    const categories = st.categories.map((c) => {
        const l = c.id ? byId.get(c.id) : undefined;
        if (!l) return c;
        const parent = c.parent ?? (l.parent_category_id ? refOfId.get(l.parent_category_id) ?? null : null);
        return {
            ...c, parent,
            ...(c.style === undefined && l.header_style ? { style: l.header_style, color: l.header_color ?? null } : {}),
            ...(c.icon === undefined && l.icon_name ? { icon: l.icon_name } : {}),
        };
    });
    const dividers = st.dividers?.length ? st.dividers : live.dividers.slice(0, MAX_DIVIDERS).map((d) => ({
        id: d.divider_id, ref: `d:${d.divider_id}`, category: d.parent_category_id ? refOfId.get(d.parent_category_id) ?? null : null,
        style: d.style, label: d.label, color: d.color, position: d.position,
    }));
    return { ...st, categories, dividers };
}

/** An edit, delete or member action (utils/mcpAssistant/directOps.ts `DirectRow`, as the review reads it back). */
export interface TreeDirectRow {
    key: string; kind: 'edit' | 'delete' | 'member'; text: string; lines: string[]; red: boolean;
    target?: {
        kind: string; id: string | null; name: string; rename?: string; moveTo?: { id: string | null; name: string | null }; position?: number;
        withContents?: { channels: number; subcategories: number; dividers: number }; holders?: number;
    } | null;
}

export function readTarget(v: unknown): TreeDirectRow['target'] {
    if (!v || typeof v !== 'object') return null;
    const o = rec(v);
    const kind = s(o.kind, 20);
    const name = s(o.name, 200);
    if (!kind || name === null) return null;
    const mt = o.moveTo && typeof o.moveTo === 'object' ? rec(o.moveTo) : null;
    const wc = o.withContents && typeof o.withContents === 'object' ? rec(o.withContents) : null;
    return {
        kind, id: s(o.id, 120), name,
        ...(s(o.rename, 200) !== null ? { rename: s(o.rename, 200)! } : {}),
        ...(mt ? { moveTo: { id: s(mt.id, 120), name: s(mt.name, 200) } } : {}),
        ...(typeof o.position === 'number' && Number.isFinite(o.position) ? { position: o.position } : {}),
        ...(wc ? { withContents: { channels: n(wc.channels), subcategories: n(wc.subcategories), dividers: n(wc.dividers) } } : {}),
        ...(typeof o.holders === 'number' && Number.isFinite(o.holders) ? { holders: o.holders } : {}),
    };
}

export interface TreeExtras {
    /** Message filter rows (an assistant's filters patch). */
    filters?: Array<{ text: string; kind: 'add' | 'change' | 'remove'; red: boolean }>;
    words?: { added: number; removed: number; mode: 'add' | 'replace' } | null;
    lockdown?: { action: 'start' | 'end'; text: string } | null;
}

// ------------------------------------------------------------------ output

export type Mark = 'add' | 'change' | 'move' | 'remove' | 'decide' | 'device' | 'same';
export type ItemKind = 'category' | 'divider' | 'channel' | 'call' | 'role' | 'everyone' | 'setting' | 'automation' | 'menu' | 'server' | 'member' | 'filter' | 'device';
export interface TreeItem {
    key: string;
    kind: ItemKind;
    name: string;
    /** The new name, when it is renamed. */
    renameTo?: string;
    mark: Mark;
    /** Plain lines: what changes, before → after. */
    details: string[];
    /** A short tag beside the name ("Moved from Community", "12 members have it"). */
    note?: string;
    /** Weakens protection, deletes, or needs the person's OK. */
    red?: boolean;
    /** A decision this row waits on (a `ConflictRow.ref`). */
    decideRef?: string;
    /** The assistant's edit/delete row this item shows (`TreeDirectRow.key`), so its "Needs your OK" tick can sit next to it. */
    directKey?: string;
    /** A divider, or a divider category's header: how it draws (ChannelDividerRow styles). */
    look?: { style: string; color: string | null };
    /** A category's own icon (lucide name). */
    icon?: string;
    children?: TreeItem[];
}
export interface Counts { add: number; change: number; remove: number; decide: number }
export type SectionId = 'channels' | 'roles' | 'settings' | 'members';
export interface TreeSection { id: SectionId; title: string; items: TreeItem[]; counts: Counts; unchanged: number }
export interface Deletions { channels: string[]; categories: string[]; roles: string[]; other: string[]; withContents: number; holders: number }
export interface ChangeTree { sections: TreeSection[]; totals: Counts; deletions: Deletions; empty: boolean }

export interface TreeInput {
    plan: Plan | null;
    current: TreeStructure | null;
    desired: TreeStructure | null;
    direct?: readonly TreeDirectRow[];
    extras?: TreeExtras;
    /** Red rows of the plan (weaker protection), keyed by text: shown on the Protection item. */
    weaker?: readonly string[];
    /** Conflicts the person explicitly answered "Keep yours": shown as unchanged ("Yours is kept"), not as still to decide. */
    keptYours?: ReadonlySet<string>;
}

// ------------------------------------------------------------------ copy

/** Plain names for the moderation sections (the API's plan names them by key). */
export const MOD_SECTION_COPY: Record<string, string> = {
    get ladder() { return t('Warning steps'); }, get honeypot() { return t('Trap channel'); }, get protected_roles() { return t('Protected roles'); },
    get landing() { return t('Landing channel'); }, get mod_settings() { return t('Moderator settings'); }, get join_checks() { return t('Join checks'); },
    get logs() { return t('Moderator log'); }, get spam() { return t('Spam protection'); }, get automod() { return t('Automatic moderation'); },
    get ai_changes() { return t('AI changes'); },
};
export const modSectionName = (key: string): string => MOD_SECTION_COPY[key] ?? key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

export interface DecisionCopy { title: string; body: string }
/**
 * What a decision says, written here rather than taken from the API's sentence (which said "Your mod settings settings are already set up
 * differently." for the `mod_settings` section). `theirs` is "the template" or "the assistant".
 */
export function decisionCopy(c: Pick<ConflictRow, 'name' | 'message'> & { kind?: string; ref: string }, theirs: 'template' | 'assistant'): DecisionCopy {
    const kind = c.kind ?? (c.ref.startsWith('moderation.') ? 'moderation' : c.ref === 'welcome' ? 'welcome' : c.ref.startsWith('r:') ? 'role' : c.ref.startsWith('c:') ? 'channel' : c.ref.startsWith('k:') ? 'category' : 'other');
    const tpl = theirs === 'template';
    switch (kind) {
        case 'moderation': {
            const name = modSectionName(c.ref.slice('moderation.'.length) || c.name);
            return { title: name, body: tpl ? t('Your server already has its own {name} set up, and it is different from the template’s.', { name: name.toLowerCase() }) : t('Your server already has its own {name} set up, and it is different from what the assistant proposed.', { name: name.toLowerCase() }) };
        }
        case 'welcome':
            return { title: t('Welcome'), body: tpl ? t('Your server already has a welcome set up, and it is different from the template’s.') : t('Your server already has a welcome set up, and it is different from what the assistant proposed.') };
        case 'role':
            return { title: t('Role “{name}”', { name: c.name }), body: tpl ? t('A role with this name already exists with different settings.') : t('This role already exists with different settings.') };
        case 'channel':
            return { title: `#${c.name}`, body: t('A channel with this name already exists in this category with different settings.') };
        case 'category':
            return { title: c.name, body: t('A category with this name already exists with different settings.') };
        default:
            return { title: c.name, body: c.message };
    }
}

// ------------------------------------------------------------------ decisions that stay on screen

export interface Decision extends ConflictRow {
    /** What the person picked (or the default, keep yours). */
    chosen: Resolution;
    /** The server applied the choice: the conflict is gone from the new plan (it became a change). */
    settled: boolean;
    /** The person chose "Use theirs" but the plan still keeps theirs out (an API that cannot replace this yet). */
    unsupported: boolean;
}

/**
 * The decisions to show. A conflict the person settled with "Use the template's" disappears from the next plan (it becomes a change), which made
 * the card vanish under the click and looked like the button did nothing. `seen` remembers every conflict this review has shown, so the card stays,
 * with the choice visibly selected.
 */
export function decisionsFor(seen: ReadonlyMap<string, ConflictRow>, current: readonly ConflictRow[], choices: Readonly<Record<string, Resolution>>): Decision[] {
    const now = new Map(current.map((c) => [c.ref, c]));
    const out: Decision[] = [];
    const refs = [...new Set([...seen.keys(), ...now.keys()])];
    for (const ref of refs) {
        const live = now.get(ref);
        const base = live ?? seen.get(ref)!;
        const chosen: Resolution = choices[ref] ?? base.resolution;
        if (!live && chosen !== 'use_template') continue; // gone for another reason (a re-plan, a left-out group): nothing to decide
        out.push({ ...base, chosen, settled: !live, unsupported: !!live && chosen === 'use_template' && !live.ambiguous });
    }
    return out;
}

/** Remember the conflicts a plan shows (call with every new plan). */
export function rememberConflicts(seen: Map<string, ConflictRow>, current: readonly ConflictRow[]): Map<string, ConflictRow> {
    const next = new Map(seen);
    for (const c of current) if (!next.has(c.ref)) next.set(c.ref, c);
    return next;
}

// ------------------------------------------------------------------ the builder

const zero = (): Counts => ({ add: 0, change: 0, remove: 0, decide: 0 });
const lc = (x: string) => x.toLowerCase();
const fields = (fs: FieldChange[]) => fs.map(fieldText);

function count(items: readonly TreeItem[], c: Counts = zero()): Counts {
    for (const it of items) {
        if (it.mark === 'add') c.add++;
        else if (it.mark === 'change' || it.mark === 'move' || it.mark === 'device') c.change++;
        else if (it.mark === 'remove') c.remove++;
        else if (it.mark === 'decide') c.decide++;
        if (it.children) count(it.children, c);
    }
    return c;
}
function unchangedIn(items: readonly TreeItem[]): number {
    let k = 0;
    for (const it of items) { if (it.mark === 'same') k++; if (it.children) k += unchangedIn(it.children); }
    return k;
}

/** True when this item or anything under it changes. */
export const touched = (it: TreeItem): boolean => it.mark !== 'same' || (it.children ?? []).some(touched);

const raise = (it: TreeItem, mark: Mark): void => {
    // remove > decide > add > change/move > device > same
    const rank: Record<Mark, number> = { same: 0, device: 1, move: 2, change: 3, add: 4, decide: 5, remove: 6 };
    if (rank[mark] > rank[it.mark]) it.mark = mark;
};

/** New items are drawn after everything already in their container. */
const NEW = 2e12;
const lookOf = (c: { style?: string | null; color?: string | null; icon?: string | null }): Pick<TreeItem, 'look' | 'icon'> => ({
    ...(c.style && isLabelDividerStyle(c.style) ? { look: { style: c.style, color: c.color ?? null } } : {}), ...(c.icon ? { icon: c.icon } : {}),
});

export function buildChangeTree(input: TreeInput): ChangeTree {
    const { plan, current, desired } = input;
    const ops: Op[] = plan?.ops ?? [];
    const direct = input.direct ?? [];
    const deletions: Deletions = { channels: [], categories: [], roles: [], other: [], withContents: 0, holders: 0 };

    // ---------------- channels
    const cats = new Map<string, TreeItem>(); // by id (current) or ref (new), lower-cased
    const chans = new Map<string, TreeItem>();
    const parentOf = new Map<TreeItem, TreeItem | null>();
    const order = new Map<TreeItem, number>();
    const top: TreeItem[] = [];
    const callsItems = new Set<TreeItem>(); // Calls categories and dividers (a call says so itself)
    const curCatByRef = new Map<string, string>(); // current category ref -> key
    const catKey = (c: { id: string | null; ref: string }) => lc(c.id ?? c.ref);

    for (const c of [...(current?.categories ?? [])].sort((a, b) => a.position - b.position)) {
        const it: TreeItem = { key: `cat:${catKey(c)}`, kind: 'category', name: c.name, mark: 'same', details: [], children: [], ...lookOf(c) };
        cats.set(catKey(c), it); curCatByRef.set(lc(c.ref), catKey(c)); order.set(it, c.position);
        if (c.kind === 'huddle') callsItems.add(it);
    }
    for (const c of current?.categories ?? []) {
        const it = cats.get(catKey(c))!;
        const parent = c.parent ? cats.get(curCatByRef.get(lc(c.parent)) ?? '') ?? null : null;
        attach(it, parent);
    }
    for (const ch of [...(current?.channels ?? [])].sort((a, b) => a.position - b.position)) {
        const it: TreeItem = { key: `ch:${lc(ch.id ?? ch.ref)}`, kind: ch.kind === 'huddle' || ch.kind === 'voice' ? 'call' : 'channel', name: ch.name, mark: 'same', details: [] };
        chans.set(lc(ch.id ?? ch.ref), it); order.set(it, ch.position);
        attach(it, ch.category ? cats.get(curCatByRef.get(lc(ch.category)) ?? '') ?? null : null);
    }
    const divs = new Map<string, TreeItem>();
    for (const d of current?.dividers ?? []) {
        const it: TreeItem = { key: `div:${lc(d.id ?? d.ref)}`, kind: 'divider', name: d.label ?? '', mark: 'same', details: [], look: { style: d.style, color: d.color } };
        divs.set(lc(d.ref), it); if (d.id) divs.set(lc(d.id), it); order.set(it, d.position ?? 0);
        if (d.list === 'calls') callsItems.add(it);
        attach(it, d.category ? cats.get(curCatByRef.get(lc(d.category)) ?? '') ?? null : null);
    }

    function attach(it: TreeItem, parent: TreeItem | null): void {
        const old = parentOf.get(it);
        if (old !== undefined) {
            const list = old ? old.children! : top;
            const i = list.indexOf(it);
            if (i >= 0) list.splice(i, 1);
        }
        parentOf.set(it, parent);
        (parent ? (parent.children ??= []) : top).push(it);
    }
    const desiredCat = (ref: string | null): TreeItem | null => {
        if (!ref) return null;
        const k = lc(ref);
        if (cats.has(k)) return cats.get(k)!; // a new category (keyed by ref)
        const matched = plan?.matched.categories[ref];
        if (matched && cats.has(lc(matched))) return cats.get(lc(matched))!;
        // the desired category may match a current one by name (the API matched it, but an assistant's plan may not list it)
        const want = desired?.categories.find((c) => lc(c.ref) === k);
        const byName = want ? (current?.categories ?? []).find((c) => lc(c.name) === lc(want.name)) : undefined;
        return byName ? cats.get(catKey(byName)) ?? null : null;
    };
    const catByAny = (id: string | null | undefined): TreeItem | null => {
        if (!id) return null;
        const k = lc(id.replace(/^pending:/, ''));
        return cats.get(k) ?? cats.get(curCatByRef.get(k) ?? '') ?? null;
    };
    const chanByAny = (id: string | null | undefined): TreeItem | null => {
        if (!id) return null;
        const k = lc(id.replace(/^pending:/, ''));
        if (chans.has(k)) return chans.get(k)!;
        const byRef = (current?.channels ?? []).find((c) => lc(c.ref) === k);
        return byRef ? chans.get(lc(byRef.id ?? byRef.ref)) ?? null : null;
    };

    // A plan row whose object is not in the current structure we were given (an older review, or the server's list failed to load) still shows,
    // at the top level under its own name, instead of silently dropping out of the review.
    const ghostChan = (ref: string, name: string, kind: 'channel' | 'category'): TreeItem => {
        const map = kind === 'category' ? cats : chans;
        const k = lc(ref);
        const had = map.get(k); if (had) return had;
        const it: TreeItem = { key: `${kind === 'category' ? 'cat' : 'ch'}:${k}`, kind, name, mark: 'same', details: [], ...(kind === 'category' ? { children: [] } : {}) };
        map.set(k, it); attach(it, null);
        return it;
    };

    // plan: new categories first (so new channels can go into them)
    for (const o of ops) if (o.op === 'create_category') {
        const want = desired?.categories.find((c) => c.ref === o.ref);
        const it: TreeItem = { key: `cat:${lc(o.ref)}`, kind: 'category', name: o.name, mark: 'add', details: o.kind === 'huddle' ? [t('A category for calls')] : [], children: [], ...(want ? lookOf(want) : {}) };
        if (o.kind === 'huddle') callsItems.add(it);
        cats.set(lc(o.ref), it); order.set(it, NEW + (want?.position ?? 0) + (o.kind === 'huddle' ? TOP_BAND_BASE : 0));
    }
    // then into their parent (a new sub-category may sit in another new category)
    for (const o of ops) if (o.op === 'create_category') {
        const want = desired?.categories.find((c) => c.ref === o.ref);
        const parent = want?.parent ? desiredCat(want.parent) : null;
        const it = cats.get(lc(o.ref))!;
        attach(it, parent && parent !== it ? parent : null);
        if (parent && parent !== it) it.details.push(t('A sub-category of {name}', { name: parent.name }));
    }
    for (const o of ops) {
        switch (o.op) {
            case 'create_channel': {
                const it: TreeItem = { key: `ch:${lc(o.ref)}`, kind: o.kind === 'huddle' || o.kind === 'voice' ? 'call' : 'channel', name: o.name, mark: 'add', details: [] };
                chans.set(lc(o.ref), it); order.set(it, NEW + (desired?.channels.find((c) => c.ref === o.ref)?.position ?? 0));
                attach(it, desiredCat(o.category));
                break;
            }
            case 'update_channel': {
                const it = chanByAny(o.id) ?? chanByAny(plan?.matched.channels[o.ref]) ?? ghostChan(o.ref, o.name, 'channel');
                raise(it, 'change'); it.details.push(...fields(o.fields));
                break;
            }
            case 'set_overrides': {
                const it = o.target === 'channel' ? chanByAny(o.id) : catByAny(o.id);
                if (!it) break; // a new object: its access comes with it
                const nAdd = o.add.length, nChange = o.applied_change ? o.change.length : 0;
                if (nAdd + nChange > 0) { raise(it, 'change'); it.details.push(t('{count, plural, one {Who can see and use it: # role setting} other {Who can see and use it: # role settings}}', { count: nAdd + nChange })); }
                if (!o.applied_change && o.change.length) it.details.push(t('{count, plural, one {Kept yours for # role that is already set differently} other {Kept yours for # roles that are already set differently}}', { count: o.change.length }));
                break;
            }
            case 'conflict': {
                if (o.kind === 'channel') { const it = chanByAny(plan?.matched.channels[o.ref]) ?? ghostChan(o.ref, o.name, 'channel'); raise(it, 'decide'); it.decideRef = o.ref; }
                if (o.kind === 'category') { const it = catByAny(plan?.matched.categories[o.ref]) ?? ghostChan(o.ref, o.name, 'category'); raise(it, 'decide'); it.decideRef = o.ref; }
                break;
            }
            default: break;
        }
    }

    // new dividers (op `create_divider`, newer plans): drawn where the change set puts them (after the new channels, so `before` can name one)
    for (const o of ops as unknown as Array<{ op: string; ref?: string; name?: string; category?: string | null; style?: string }>) {
        if (o.op !== 'create_divider' || typeof o.ref !== 'string') continue;
        const want = desired?.dividers?.find((d) => d.ref === o.ref);
        const style = want?.style ?? o.style ?? 'line';
        const label = want?.label ?? (typeof o.name === 'string' ? o.name : '');
        const it: TreeItem = { key: `div:${lc(o.ref)}`, kind: 'divider', name: label ?? '', mark: 'add', details: [], look: { style, color: want?.color ?? null } };
        divs.set(lc(o.ref), it);
        const container = desiredCat(want?.category ?? o.category ?? null);
        attach(it, container);
        const before = want?.before ? chans.get(lc(want.before)) ?? desiredCat(want.before) ?? chanByAny(want.before) : null;
        order.set(it, before && (parentOf.get(before) ?? null) === container ? (order.get(before) ?? 0) - 0.5 : NEW + (want?.position ?? 1e6));
    }
    // direct: channels and categories
    for (const r of direct) {
        const tg = r.target;
        if (!tg) continue;
        if (tg.kind === 'channel') {
            const it = chanByAny(tg.id);
            if (!it) continue;
            if (r.kind === 'delete') {
                raise(it, 'remove'); it.red = true; it.note = t('Deleted with all its messages'); it.directKey = r.key;
                deletions.channels.push(it.name);
                continue;
            }
            if (tg.rename) it.renameTo = tg.rename;
            if (tg.moveTo) {
                const from = parentOf.get(it) ?? null;
                const to = tg.moveTo.id ? catByAny(tg.moveTo.id) : null;
                if (to !== from) { attach(it, to); it.note = from ? t('Moved from {name}', { name: from.name }) : t('Moved into a category'); raise(it, 'move'); }
            }
            if (typeof tg.position === 'number') { order.set(it, tg.position); raise(it, 'move'); if (!it.note) it.note = t('New position'); }
            raise(it, tg.rename || r.lines.some((l) => !/^(Position|Moved)/.test(l)) ? 'change' : 'move');
            it.details.push(...r.lines);
            if (r.red) it.red = true;
        } else if (tg.kind === 'category') {
            const it = catByAny(tg.id);
            if (!it) continue;
            if (r.kind === 'delete') {
                raise(it, 'remove'); it.red = true; it.directKey = r.key;
                deletions.categories.push(it.name);
                if (tg.withContents) {
                    it.note = t('Deleted with everything in it');
                    deletions.withContents += tg.withContents.channels;
                    const sweep = (x: TreeItem) => { for (const c of x.children ?? []) { raise(c, 'remove'); c.red = true; if (c.kind === 'channel' || c.kind === 'call') { c.note = t('Deleted with all its messages'); deletions.channels.push(c.name); } sweep(c); } };
                    sweep(it);
                } else {
                    it.note = t('Deleted; its channels move out of it');
                    for (const c of [...(it.children ?? [])]) { attach(c, parentOf.get(it) ?? null); raise(c, 'move'); c.note = t('Moved out of {name}', { name: it.name }); }
                }
                continue;
            }
            if (tg.rename) it.renameTo = tg.rename;
            if (typeof tg.position === 'number') { order.set(it, tg.position); if (!it.note) it.note = t('New position'); }
            raise(it, tg.rename || r.lines.some((l) => !/^Position/.test(l)) ? 'change' : 'move');
            it.details.push(...r.lines);
        }
    }

    // The order the channel list draws (@cipherline/shared channel-layout.ts): inside a container channels, dividers and sub-categories share
    // one position order; at the top level, loose items sit above the categories (or between them, in the category band). New items go last.
    const layoutKind = (it: TreeItem): LayoutItemKind => (it.kind === 'category' ? 'subcategory' : it.kind === 'divider' ? 'divider' : 'channel');
    const asLayout = (it: TreeItem) => ({ kind: layoutKind(it), id: it.key, position: order.get(it) ?? 0, it });
    const sortChildren = (list: TreeItem[]) => {
        const sorted = list.map(asLayout).sort(compareLayoutItems).map((x) => x.it);
        list.splice(0, list.length, ...sorted);
        for (const it of list) if (it.children) sortChildren(it.children);
    };
    {
        // Calls sit in the same list; the shared rule knows which of them somebody has placed.
        const callsSide = (it: TreeItem) => it.kind === 'call' || callsItems.has(it);
        const leaves = top.filter((i) => i.kind !== 'category').map((it) => ({ ...asLayout(it), calls: callsSide(it) }));
        const fresh = leaves.filter((l) => l.position >= NEW);
        const old = leaves.filter((l) => l.position < NEW);
        const merged = mergeTopLevel(old, top.filter((i) => i.kind === 'category').map((it) => ({ id: it.key, position: order.get(it) ?? 0, calls: callsSide(it), it })));
        const pre = merged.findIndex((e) => e.type === 'category');
        const list = merged.map((e) => e.item.it);
        list.splice(pre < 0 ? list.length : pre, 0, ...fresh.sort(compareLayoutItems).map((x) => x.it)); // new loose items: above the categories
        top.splice(0, top.length, ...list);
        for (const it of top) if (it.children) sortChildren(it.children);
    }

    // ---------------- roles
    const roleItems: TreeItem[] = [];
    const roles = new Map<string, TreeItem>();
    for (const r of [...(current?.roles ?? [])].sort((a, b) => b.position - a.position)) {
        const it: TreeItem = { key: `role:${lc(r.id ?? r.ref)}`, kind: 'role', name: r.name, mark: 'same', details: [] };
        roles.set(lc(r.id ?? r.ref), it); roles.set(lc(r.ref), it); roleItems.push(it);
    }
    const roleBy = (id: string | null | undefined) => (id ? roles.get(lc(id.replace(/^pending:/, ''))) ?? null : null);
    let everyone: TreeItem | null = null;
    const everyoneItem = () => (everyone ??= { key: 'role:everyone', kind: 'everyone', name: '@everyone', mark: 'same', details: [] });
    const ghostRole = (ref: string, name: string): TreeItem => {
        const had = roles.get(lc(ref)); if (had) return had;
        const it: TreeItem = { key: `role:${lc(ref)}`, kind: 'role', name, mark: 'same', details: [] };
        roles.set(lc(ref), it); roleItems.push(it);
        return it;
    };
    for (const o of ops) {
        switch (o.op) {
            case 'create_role': { const it: TreeItem = { key: `role:${lc(o.ref)}`, kind: 'role', name: o.name, mark: 'add', details: [] }; roles.set(lc(o.ref), it); roleItems.push(it); break; }
            case 'update_role': {
                const it = roleBy(o.id) ?? roleBy(plan?.matched.roles[o.ref]) ?? ghostRole(o.ref, o.name); raise(it, 'change'); it.details.push(...fields(o.fields));
                // a role gaining a powerful permission is one of the review's "Needs your OK" items (utils/mcpAssistant/batchOps.ts)
                const pf = o.fields.find((f) => f.field === 'permissions');
                if (pf && Array.isArray(pf.to)) { const before = new Set(Array.isArray(pf.from) ? pf.from as string[] : []); if (dangerousPermissions((pf.to as string[]).filter((x) => !before.has(x))).length) { it.red = true; it.note = t('Needs your OK'); } }
                break;
            }
            case 'conflict': if (o.kind === 'role') { const it = roleBy(plan?.matched.roles[o.ref]) ?? ghostRole(o.ref, o.name); raise(it, 'decide'); it.decideRef = o.ref; it.details.push(...fields(o.fields)); } break;
            case 'set_everyone_permissions': {
                const list = (xs: string[]) => xs.map((x) => x.toLowerCase().replace(/_/g, ' ')).join(', ');
                const e = everyoneItem();
                if (o.applied) {
                    raise(e, 'change');
                    if (o.add.length) e.details.push(t('Everyone gains: {perms}', { perms: list(o.add) }));
                    if (o.remove.length) e.details.push(t('Everyone loses: {perms}', { perms: list(o.remove) }));
                } else e.details.push(t('Kept yours: the template would change what everyone can do'));
                break;
            }
            default: break;
        }
    }
    for (const r of direct) {
        const tg = r.target;
        if (!tg || (tg.kind !== 'role' && tg.kind !== 'everyone')) continue;
        const it = tg.kind === 'everyone' ? everyoneItem() : roleBy(tg.id);
        if (!it) continue;
        if (r.kind === 'delete') {
            raise(it, 'remove'); it.red = true; it.directKey = r.key;
            it.note = typeof tg.holders === 'number' ? t('{count, plural, =0 {Deleted (nobody has it)} one {Deleted (# member has it)} other {Deleted (# members have it)}}', { count: tg.holders }) : t('Deleted');
            deletions.roles.push(it.name);
            deletions.holders += tg.holders ?? 0;
            continue;
        }
        if (tg.rename) it.renameTo = tg.rename;
        raise(it, 'change');
        it.details.push(...r.lines.filter((l) => !/^Needs your OK/.test(l)));
        if (r.red) { it.red = true; it.note = t('Needs your OK'); it.directKey = r.key; }
    }
    if (everyone) roleItems.push(everyone);

    // ---------------- settings
    const settings: TreeItem[] = [];
    const weaker = input.weaker ?? [];
    for (const o of ops) {
        switch (o.op) {
            case 'set_safety': {
                const details: string[] = [];
                if (o.level.from !== o.level.applied) details.push(t('Level: {from} → {to}', { from: o.level.from ?? t('none'), to: o.level.applied }));
                else if (o.level.applied !== o.level.to) details.push(t('Yours is already stronger than “{to}”, so it stays', { to: o.level.to }));
                for (const c of o.changes) if (c.applied && c.kind !== 'weaker') details.push(safetyChangeText(c));
                for (const c of o.changes) if (c.kind === 'weaker' && !c.applied) details.push(t('Kept yours: {change}', { change: safetyChangeText(c) }));
                if (o.rules_text) details.push(t('Server rules text'));
                if (o.rules_gate !== null) details.push(o.rules_gate ? t('Members accept the rules before they can chat') : t('Members no longer have to accept the rules'));
                const red = weaker.length > 0;
                for (const w of weaker) details.push(w);
                settings.push({ key: 'set:safety', kind: 'setting', name: t('Protection'), mark: 'change', details, ...(red ? { red, note: t('Less protected than now') } : {}) });
                break;
            }
            case 'set_moderation': settings.push({ key: 'set:moderation', kind: 'setting', name: t('Moderation'), mark: 'change', details: o.sections.map(modSectionName) }); break;
            case 'set_logs': settings.push({ key: 'set:logs', kind: 'setting', name: t('Moderator log'), mark: 'change', details: o.mod_log_channel ? [t('Posts to {channel}', { channel: o.mod_log_channel.replace(/^c:/, '#') })] : [] }); break;
            case 'set_welcome': settings.push({ key: 'set:welcome', kind: 'setting', name: t('Welcome'), mark: 'change', details: [o.channel ? t('Greets new members in {channel}', { channel: o.channel.replace(/^c:/, '#') }) : t('Greets new members'), ...(o.starting_roles.length ? [t('{count, plural, one {Gives # starting role} other {Gives # starting roles}}', { count: o.starting_roles.length })] : [])] }); break;
            case 'set_onboarding': settings.push({ key: 'set:onboarding', kind: 'setting', name: t('Join questions'), mark: 'change', details: [t('{count, plural, one {# question when people join} other {# questions when people join}}', { count: o.questions })] }); break;
            case 'set_sticky_roles': settings.push({ key: 'set:sticky', kind: 'setting', name: t('Returning-member roles'), mark: 'change', details: [t('Members who come back get their roles back')] }); break;
            case 'set_activity': settings.push({ key: 'set:activity', kind: 'setting', name: t('Activity counting'), mark: 'change', details: [o.enabled ? t('Counts member activity') : t('Stays off')] }); break;
            case 'create_automation': settings.push({ key: `auto:${lc(o.ref)}`, kind: 'automation', name: o.name, mark: 'add', details: [t('Automation')] }); break;
            case 'create_role_menu': settings.push({ key: `menu:${lc(o.ref)}`, kind: 'menu', name: o.name, mark: 'add', details: [t('Role picker')] }); break;
            case 'publish_rules': settings.push({ key: 'dev:rules', kind: 'device', name: t('Message filters'), mark: 'device', details: [t('{count, plural, one {Turns on # filter. This device signs it after you apply.} other {Turns on # filters. This device signs them after you apply.}}', { count: o.rule_ids.length })] }); break;
            case 'post_info_card': settings.push({ key: `dev:card:${lc(o.ref)}`, kind: 'device', name: t('Info card'), mark: 'device', details: [t('This device posts it in {channel}{pin, select, top { and pins it} bottom { and pins it} other {}}', { channel: o.channel.replace(/^c:/, '#'), pin: o.pin ?? 'none' })] }); break;
            case 'conflict':
                if (o.kind === 'moderation') settings.push({ key: `set:${o.ref}`, kind: 'setting', name: modSectionName(o.ref.slice('moderation.'.length)), mark: 'decide', details: [], decideRef: o.ref });
                if (o.kind === 'welcome') settings.push({ key: 'set:welcome-decide', kind: 'setting', name: t('Welcome'), mark: 'decide', details: [], decideRef: o.ref });
                break;
            default: break;
        }
    }
    for (const r of direct) {
        const tg = r.target;
        if (r.kind === 'member' || (tg && ['channel', 'category', 'role', 'everyone'].includes(tg.kind))) continue;
        const kind: ItemKind = tg?.kind === 'automation' ? 'automation' : tg?.kind === 'menu' ? 'menu' : tg?.kind === 'server' ? 'server' : 'setting';
        const name = tg?.kind === 'server' ? t('Server') : tg?.name ?? r.text;
        const it: TreeItem = { key: `direct:${r.key}`, directKey: r.key, kind, name, mark: r.kind === 'delete' ? 'remove' : 'change', details: r.lines.filter((l) => !/^Needs your OK/.test(l)), ...(tg?.rename ? { renameTo: tg.rename } : {}) };
        if (kind === 'server' && tg?.name) it.name = tg.name;
        if (r.kind === 'delete') { it.red = true; it.note = t('Deleted'); deletions.other.push(name); } else if (r.red) { it.red = true; it.note = t('Needs your OK'); }
        settings.push(it);
    }
    const ex = input.extras ?? {};
    if ((ex.filters?.length ?? 0) > 0 || (ex.words && (ex.words.added + ex.words.removed) > 0)) {
        const details = (ex.filters ?? []).map((f) => `${f.kind === 'add' ? '+ ' : f.kind === 'remove' ? '− ' : ''}${f.text}`);
        if (ex.words && ex.words.added) details.push(ex.words.mode === 'replace' ? t('{count, plural, one {Blocked words: replaced with # word} other {Blocked words: replaced with # words}}', { count: ex.words.added }) : t('{count, plural, one {Blocked words: # added} other {Blocked words: # added}}', { count: ex.words.added }));
        if (ex.words && ex.words.removed) details.push(t('{count, plural, one {Blocked words: # removed} other {Blocked words: # removed}}', { count: ex.words.removed }));
        const red = (ex.filters ?? []).some((f) => f.red);
        settings.push({ key: 'dev:filters', kind: 'filter', name: t('Message filters'), mark: 'change', details, ...(red ? { red, note: t('Needs your OK') } : {}) });
    }
    if (ex.lockdown) settings.push({ key: 'dev:lockdown', kind: 'setting', name: t('Lockdown'), mark: 'change', details: [ex.lockdown.text], ...(ex.lockdown.action === 'start' ? { red: true, note: t('Needs your OK') } : {}) });

    // ---------------- members
    const members: TreeItem[] = direct.filter((r) => r.kind === 'member').map((r) => ({ key: `member:${r.key}`, directKey: r.key, kind: 'member' as const, name: r.text, mark: 'change' as const, details: r.lines, red: true, note: t('Needs your OK') }));

    const kept = input.keptYours;
    if (kept?.size) {
        const settle = (list: TreeItem[]) => { for (const it of list) { if (it.mark === 'decide' && it.decideRef && kept.has(it.decideRef)) { it.mark = 'same'; it.note = t('Yours is kept'); delete it.decideRef; } if (it.children) settle(it.children); } };
        settle(top); settle(roleItems); settle(settings);
        for (let i = settings.length - 1; i >= 0; i--) if (settings[i].mark === 'same' && settings[i].note === t('Yours is kept') && settings[i].details.length === 0) settings.splice(i, 1);
    }

    const section = (id: SectionId, title: string, items: TreeItem[]): TreeSection => ({ id, title, items, counts: count(items), unchanged: unchangedIn(items) });
    const sections = [
        section('channels', t('Channels'), top),
        section('roles', t('Roles'), roleItems),
        section('settings', t('Settings'), settings),
        section('members', t('Members'), members),
    ].filter((x) => x.items.some(touched));
    const totals = sections.reduce((acc, x) => ({ add: acc.add + x.counts.add, change: acc.change + x.counts.change, remove: acc.remove + x.counts.remove, decide: acc.decide + x.counts.decide }), zero());
    return { sections, totals, deletions, empty: sections.length === 0 };
}

/** "3 added · 2 changed · 1 deleted · 1 to decide" */
export function totalsLine(c: Counts): string {
    const bits: string[] = [];
    if (c.add) bits.push(t('{count} added', { count: c.add }));
    if (c.change) bits.push(t('{count} changed', { count: c.change }));
    if (c.remove) bits.push(t('{count} deleted', { count: c.remove }));
    if (c.decide) bits.push(t('{count} to decide', { count: c.decide }));
    return bits.join(' · ');
}

/** The one-line warning above everything when something is deleted. Null when nothing is. */
/** "2 categories and 5 channels": what a delete list holds, in words, so a count never says 7 above two rows.  */
export function deletionLabel(d: Deletions): string | null {
    const parts: string[] = [];
    if (d.channels.length) parts.push(t('{count, plural, one {# channel} other {# channels}}', { count: d.channels.length }));
    if (d.categories.length) parts.push(t('{count, plural, one {# category} other {# categories}}', { count: d.categories.length }));
    if (d.roles.length) parts.push(t('{count, plural, one {# role} other {# roles}}', { count: d.roles.length }));
    if (d.other.length) parts.push(t('{count, plural, one {# other item} other {# other items}}', { count: d.other.length }));
    if (!parts.length) return null;
    return parts.length > 1 ? t('{list} and {last}', { list: parts.slice(0, -1).join(', '), last: parts[parts.length - 1] }) : parts[0];
}
export function deletionSummary(d: Deletions): string | null {
    const what = deletionLabel(d);
    if (!what) return null;
    return d.channels.length
        ? t('This deletes {what}. Deleted channels lose all their messages, and this can’t be undone.', { what })
        : t('This deletes {what}, and this can’t be undone.', { what });
}
export const deletionCount = (d: Deletions): number => d.channels.length + d.categories.length + d.roles.length + d.other.length;

// ------------------------------------------------------------------ the compact review (owner, 2026-12-08)
//
// The tree above, folded into what the owner asked for: "lay out a channel preview of what the channels are going to look like in the end game, a drop
// down showing the channels that are deleted ... and drop downs for all the different categories of settings". Three parts:
//   preview  the channel list AFTER the apply (deleted rows gone, new names in place, moved channels in their new category), each row tagged;
//   deletes  everything deleted, flat, each with what goes with it;
//   areas    one small dropdown per kind of setting, plus "Channel changes" (the details behind the preview's tags) and "Member actions".

export type PreviewTag = 'new' | 'renamed' | 'moved' | 'changed' | 'decide' | null;
/** One row of the end-state channel list. `sub` = a sub-category (inside a top-level category); `look` = a divider, or a divider category's header. */
export interface PreviewRow { key: string; kind: ItemKind; name: string; was?: string; tag: PreviewTag; sub?: boolean; look?: { style: string; color: string | null }; icon?: string; children?: PreviewRow[] }
export interface DeleteRow { key: string; kind: ItemKind; name: string; note?: string; directKey?: string; inside: string[] }
export type AreaId = 'channels' | 'roles' | 'moderation' | 'protection' | 'welcome' | 'automations' | 'menus' | 'server' | 'members' | 'other';
export interface Area { id: AreaId; title: string; items: TreeItem[]; counts: Counts; red: number; decideRefs: string[] }
export interface CompactReview {
    preview: PreviewRow[];
    previewCounts: { channels: number; categories: number; dividers: number };
    deletes: DeleteRow[];
    areas: Area[];
}

const AREA_TITLE: Record<AreaId, () => string> = {
    channels: () => t('Channel changes'), roles: () => t('Roles'), moderation: () => t('Moderation'), protection: () => t('Protection and filters'),
    welcome: () => t('Welcome and joining'), automations: () => t('Automations'), menus: () => t('Role pickers'), server: () => t('Server'),
    members: () => t('Member actions'), other: () => t('Other changes'),
};

/** Which dropdown a setting row belongs in. */
export function areaOf(it: TreeItem): AreaId {
    const k = it.key;
    if (it.kind === 'automation' || k.startsWith('auto:')) return 'automations';
    if (it.kind === 'menu' || k.startsWith('menu:')) return 'menus';
    if (it.kind === 'server' || k === 'set:activity') return 'server';
    if (k === 'set:moderation' || k.startsWith('set:moderation.') || k === 'set:logs') return 'moderation';
    if (k === 'set:safety' || k === 'dev:rules' || k === 'dev:filters' || k === 'dev:lockdown' || it.kind === 'filter') return 'protection';
    if (k === 'set:welcome' || k === 'set:welcome-decide' || k === 'set:onboarding' || k === 'set:sticky' || k.startsWith('dev:card:')) return 'welcome';
    if (k.startsWith('direct:')) {
        const n = it.name.toLowerCase();
        if (/returning-member|sticky/.test(n)) return 'welcome';
        if (/activity/.test(n)) return 'server';
    }
    return 'other';
}

const tagOf = (it: TreeItem): PreviewTag => (it.mark === 'add' ? 'new' : it.mark === 'decide' ? 'decide' : it.renameTo ? 'renamed' : it.mark === 'move' ? 'moved' : it.mark === 'change' ? 'changed' : null);
const flatTouched = (items: readonly TreeItem[]): TreeItem[] => items.flatMap((i) => [...(i.mark !== 'same' && i.mark !== 'remove' && i.mark !== 'add' ? [i] : []), ...flatTouched(i.children ?? [])]);

export function compactReview(tree: ChangeTree): CompactReview {
    const sec = (id: SectionId) => tree.sections.find((s) => s.id === id)?.items ?? [];
    // preview: the end state
    let channels = 0, categories = 0, dividers = 0;
    const toPreview = (items: readonly TreeItem[], depth = 0): PreviewRow[] => items.filter((i) => i.mark !== 'remove').map((i) => {
        if (i.kind === 'category') categories++; else if (i.kind === 'divider') dividers++; else channels++;
        return {
            key: i.key, kind: i.kind, name: i.renameTo ?? i.name, ...(i.renameTo ? { was: i.name } : {}), tag: tagOf(i),
            ...(i.kind === 'category' && depth > 0 ? { sub: true } : {}), ...(i.look ? { look: i.look } : {}), ...(i.icon ? { icon: i.icon } : {}),
            ...(i.children ? { children: toPreview(i.children, depth + 1) } : {}),
        };
    });
    const preview = toPreview(sec('channels'));

    // deletes: flat; a deleted category lists what goes with it instead of listing each child again
    const deletes: DeleteRow[] = [];
    const walk = (items: readonly TreeItem[]) => {
        for (const i of items) {
            if (i.mark === 'remove') {
                const inside = (i.children ?? []).flatMap(function names(c: TreeItem): string[] { return [...(c.kind === 'divider' ? [] : [`${c.kind === 'channel' ? '#' : ''}${c.name}`]), ...(c.children ?? []).flatMap(names)]; });
                deletes.push({ key: i.key, kind: i.kind, name: i.kind === 'divider' ? (i.name || t('Divider')) : i.name, ...(i.note ? { note: i.note } : {}), ...(i.directKey ? { directKey: i.directKey } : {}), inside });
                continue;
            }
            if (i.children) walk(i.children);
        }
    };
    for (const s of tree.sections) walk(s.items);

    // areas
    const buckets = new Map<AreaId, TreeItem[]>();
    const put = (id: AreaId, it: TreeItem) => { const l = buckets.get(id) ?? []; l.push(it); buckets.set(id, l); };
    for (const it of flatTouched(sec('channels'))) put('channels', it);
    for (const it of sec('roles')) if (it.mark !== 'same' && it.mark !== 'remove') put('roles', it);
    for (const it of sec('settings')) if (it.mark !== 'remove' && (it.mark !== 'same' || it.details.length)) put(areaOf(it), it);
    for (const it of sec('members')) put('members', it);
    const ORDER: AreaId[] = ['channels', 'roles', 'moderation', 'protection', 'welcome', 'automations', 'menus', 'server', 'members', 'other'];
    const areas: Area[] = ORDER.filter((id) => buckets.has(id)).map((id) => {
        const items = buckets.get(id)!;
        return { id, title: AREA_TITLE[id](), items, counts: count(items.map((i) => ({ ...i, children: undefined }))), red: items.filter((i) => i.red).length, decideRefs: items.flatMap((i) => (i.decideRef ? [i.decideRef] : [])) };
    });
    return { preview, previewCounts: { channels, categories, dividers }, deletes, areas };
}
