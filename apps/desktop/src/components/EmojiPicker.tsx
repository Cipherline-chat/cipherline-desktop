import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import data from '@emoji-mart/data';
import Picker from '@emoji-mart/react';
import { init, Data, SearchIndex } from 'emoji-mart';
import { useDismissOnOutsideClick } from '../hooks/useDismissOnOutsideClick';
import { useTheme } from '../theme/engine';
import { useEscape } from '../hooks/useEscape';
import { useServerEmojiUrls } from '../hooks/useServerEmojiUrl';
import { peekEmojiUrl } from '../utils/serverEmojiLoader';
import type { ServerEmoji } from '../hooks/useServerEmojis';
import { usePersonalEmojiLibrary } from '../hooks/usePersonalEmojis';
import { CUSTOM_EMOJI_PLACEHOLDER_SRC, placeholderSrcFor, useFillResolvedPlaceholders } from './emojiPickerPlaceholders';
import { personalEmojis } from '../utils/personalEmoji/service';
import { PLACEHOLDER_HIDE_CSS, buildEmojiTabCategories, emptySectionHideCss, isEmptyPlaceholderId, pickerCategoryOrder } from './emojiPickerTabs';
import { useEmptyTabOverlay } from './useEmptyTabOverlay';
import EmojiPickerEmptyState from './EmojiPickerEmptyState';
import { useMyEmojiContextMenu } from './useMyEmojiContextMenu';
import { useHoverShortcodePlaceholder } from './useHoverShortcodePlaceholder';
import { useAddMyEmoji } from './useAddMyEmoji';
import { ADD_BUTTON_CSS, useMyEmojiAddButton } from './useMyEmojiAddButton';
import { MY_EMOJI_TAB, OTHER_SERVERS_CSS, buildOtherServerCategories, type OtherServerInput } from './emojiPickerTabs';
import { OTHER_SERVER_BUTTON_CSS, useOtherServerHeaderButtons } from './useOtherServerHeaderButtons';
import { emojiListCache } from '../utils/emojiListCache';
import { ensureOtherServerEmojis } from '../utils/otherServerEmojis';
import { serverEmojiAsPersonal } from '../utils/otherServerEmojis/carry';
import { setEmojiServerHidden, useHiddenEmojiServers } from '../utils/otherServerEmojis/hidden';
import { useContextMenu } from '../hooks/useContextMenu';
import { useToast } from '../contexts/ToastContext';
import { MenuHost } from './primitives/MenuHost';
import * as i18n from '../i18n';
import { besideSide, rightInside } from './pickerBeside';

// Initialise the picker's own index once at module load (used by the
// <Picker> component below).
init({ data });

// ── Scoping custom emojis out of emoji-mart's OWN global search/frequently-
// used machinery ─────────────────────────────────────────────────────────
//
// `Data`/`SearchIndex` are GLOBAL MUTABLE SINGLETONS shared by every
// <Picker> instance in the whole app — nothing about them is scoped per
// component or per server. Once a custom emoji's id is pushed into
// `Data.emojis` (by the `custom` prop's own init pass), it stays there
// FOREVER unless something deletes it:
//   - `SearchIndex`'s own `Pool` cache is invalidated only when a genuinely
//     NEW (never-before-seen) emoji needs indexing — a stale id from a
//     DIFFERENT server keeps matching the picker's own search bar
//     regardless of which server (or DM, which should offer none at all)
//     is currently open.
//   - The "Frequently Used" row resolves its stored ids against
//     `Data.emojis` on every render; an id it can't resolve there gets
//     silently dropped — so pruning `Data.emojis` fixes the frequently-
//     used leak too, with no need to separately touch its own localStorage
//     index.
// Fix: every time a Picker is about to mount with a specific custom-emoji
// scope (this server's ids, or none for a DM), diff against whatever the
// PREVIOUS scope left behind and delete anything no longer valid. Each
// open is a fresh mount (EmojiPickerPopover is conditionally rendered, not
// kept alive hidden), so this runs exactly once per open — comparing
// against whatever the last open, anywhere in the app, registered.
let registeredCustomEmojiIds = new Set<string>();

function scopeCustomEmojis(currentIds: Set<string>): void {
    const pruned = new Set<string>();
    for (const id of registeredCustomEmojiIds) {
        if (!currentIds.has(id)) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
            delete (Data as any).emojis[id];
            pruned.add(id);
        }
    }
    if (pruned.size > 0) {
        SearchIndex.reset();
        dropFromRenderedCategories(pruned);
    }
    registeredCustomEmojiIds = currentIds;
}

/**
 * An OPEN picker can lose emojis (Hide on an "Other servers" section, a
 * server's list changing): the prune above runs at once, but emoji-mart's
 * re-init is async, and until it lands the grid still draws from the OLD
 * `Data.categories`. Any re-render meanwhile (a hover) then looked up a
 * deleted id and threw (`emoji.skins` of undefined), killing the picker.
 * Take the pruned ids out of those old lists too (in place: they are the
 * arrays the grid reads); an emptied slot renders as a blank cell for that
 * moment.
 */
function dropFromRenderedCategories(pruned: ReadonlySet<string>): void {
    const cats = (Data as unknown as { categories?: { emojis?: unknown[] }[] } | null)?.categories;
    if (!Array.isArray(cats)) return;
    for (const c of cats) {
        const list = c?.emojis;
        if (!Array.isArray(list)) continue;
        for (let i = list.length - 1; i >= 0; i--) {
            const e = list[i];
            const id = typeof e === 'string' ? e : (e as { id?: unknown } | null)?.id;
            if (typeof id === 'string' && pruned.has(id)) list.splice(i, 1);
        }
    }
}

// ── Section order: Frequently used, Server emojis, My Emojis, then the library ──
//
// emoji-mart appends custom categories AFTER its own library; its `categories`
// prop reorders them. But that prop is applied by filtering
// `Data.originalCategories`, which emoji-mart fills only on its FIRST init (the
// module-level init above, before any custom category existed), and never
// refreshes: every later init rebuilds `Data.categories` but leaves the
// original list as it was. So before each Picker (re)init we put this open's
// custom categories into `Data.originalCategories` ourselves, next to the
// library's own (unnamed) ones. Same render-time timing as scopeCustomEmojis.
type DataCategory = { id: string; name?: string };
const LIBRARY_CATEGORY_IDS: string[] = ((data as { categories: DataCategory[] }).categories)
    .filter(c => !c.name && c.id !== 'frequent')
    .map(c => c.id);

function syncOriginalCategories(custom: readonly DataCategory[]): void {
    const d = Data as unknown as { originalCategories?: DataCategory[] } | null;
    if (!d?.originalCategories) return;
    // emoji-mart's own test for "custom": a category with a name.
    d.originalCategories = [...d.originalCategories.filter(c => !c.name), ...custom];
}

// The `:query` autocomplete's search lives in emojiSearch.ts so it can load the
// dataset on demand without pulling this whole module (and emoji-mart) into
// the boot bundle. Re-exported here so existing importers keep working.
// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export; splitting the file would only affect dev Fast Refresh, not runtime behaviour
export { searchEmoji } from './emojiSearch';
export type { EmojiSuggestion } from './emojiSearch';

/** What the caller passes in to make a server's custom emojis selectable —
 *  a plain subset of ServerEmoji (the encrypted-blob key material, not a
 *  resolved image). EmojiPickerPopover resolves these to decrypted object
 *  URLs itself (see EmojiPickerCustomResolver below) only while it's open,
 *  since that's the only place a plain `src` string (not a React element) is
 *  actually needed — emoji-mart's own grid renders `<img src>` internally
 *  from its `custom` prop data, so it can't take a component. Every OTHER
 *  custom-emoji surface (autocomplete dropdown, reaction chips, inline
 *  message render) is ChatPane's own JSX and renders EmojiImage directly,
 *  with no resolver needed. */
export type CustomEmojiInput = Pick<ServerEmoji, 'emoji_id' | 'name' | 'attachment_id' | 'key_b64' | 'nonce_b64'>
    & Partial<Pick<ServerEmoji, 'server_id'>>;

/** Payload emoji-mart's onEmojiSelect hands back. For a native pick, `native`
 *  is the unicode character and `id`/`src` describe emoji-mart's own dataset
 *  entry. For a custom pick, `native` is absent, `id` is the emoji_id we gave
 *  it, `name` is the emoji's name, and `src` is the decrypted object URL —
 *  see emoji-mart's getEmojiByEvent (skin.src present ⇒ emojiData.src set,
 *  native always undefined for a custom-category entry). */
export interface EmojiSelection {
    native?: string;
    id?: string;
    name?: string;
    src?: string;
}

// ── EmojiPickerPopover ────────────────────────────────────────────────────────
// Rendered via React portal at document.body so it is NEVER clipped by any
// ancestor's overflow:hidden (e.g. the rounded input-box container).
// Position is computed from the anchor element's bounding rect.

export interface PickerProps {
    onEmojiSelect: (emoji: EmojiSelection) => void;
    onClose: () => void;
    /** The button that triggered the picker — used for positioning. */
    anchorEl: HTMLElement | null;
    /** This server's custom emojis (omit/empty for DMs and groups — there is
     *  no server, so no custom category). See docs/custom-emoji-design.md. */
    customEmojis?: CustomEmojiInput[];
    /** True only when opened for a server (channel composer / server-message
     *  reaction): shows the "Server emojis" tab, even while that server has no
     *  emojis yet. Omitted/false (DMs, group DMs, the status editor) = no such
     *  tab at all. */
    serverContext?: boolean;
    /** Needed to decrypt customEmojis' blobs — see EmojiPickerCustomResolver. */
    token?: string | null;
    /** Every server the person is in. Given = the "Other servers" sections
     *  (owner 2026-12-12): the emojis of each server other than
     *  `currentServerId`, usable here. A pick from one of them is sent as
     *  bytes inside the encrypted message (utils/otherServerEmojis/carry.ts),
     *  so `onEmojiSelect` receives a PERSONAL-style id (`p_...`). Omitted
     *  (status editor, role icons) = no such sections. */
    otherServers?: readonly { server_id: string; name: string }[];
    /** The server the picker was opened in (null/omitted in DMs and groups). */
    currentServerId?: string | null;
    /** True = no My Emojis tab: for a pick whose result others must be able to see (in-chat apps). */
    noPersonal?: boolean;
    /** When there is room neither above nor below the anchor, go beside it instead of covering it. */
    avoidAnchor?: boolean;
    /** The picker's top stays at or below this (a window title bar above it would take its clicks). */
    minTop?: number;
    /** With `avoidAnchor`: what the button belongs to; beside it, the picker stays inside this when it can. */
    keepIn?: Element | null;
    /** False = the picker is kept alive but hidden (emojiPickerLazy's host keeps ONE
     *  instance between opens so a repeat open is a show, not a rebuild). Default true. */
    active?: boolean;
}

// Styles injected into emoji-mart's shadow root. emoji-mart's public CSS
// custom properties (--rgb-*, --font-family) only reach so far — its own
// focus rule (input[type=search]:focus { background-color: rgb(var(--em-rgb-input)) },
// full 100% opacity, solid white) and its header/footer chrome aren't
// covered by that surface at all, so those need real rule overrides
// injected straight into the shadow root instead. This is also where
// the emoji picker is brought in line with GifPicker's exact divider
// treatment (border rgb(var(--cl-bright-rgb) / 0.07) under the header, above the
// footer) so the two read as a matched set instead of one being a
// generic bundled widget and the other custom-built chrome.
const SHADOW_OVERRIDES = `
    input[type=search] {
        background: rgb(var(--cl-bright-rgb) / 0.07) !important;
        border: 1px solid rgb(var(--cl-bright-rgb) / 0.10) !important;
        outline: none !important;
        box-shadow: none !important;
        transition: border-color 0.15s, box-shadow 0.15s !important;
        border-radius: 8px !important;
    }
    input[type=search]:focus {
        background: rgb(var(--cl-bright-rgb) / 0.07) !important;
        border-color: rgb(var(--cl-lume-rgb) / 0.65) !important;
        box-shadow: 0 0 0 3px rgb(var(--cl-lume-rgb) / 0.15) !important;
    }
    /* :has() scopes this to the specific .padding-lr wrapping the search
       row (there are several unrelated .padding-lr wrappers elsewhere in
       the picker, e.g. around category rows) — same header divider color/
       weight as GifPicker's header border-bottom. */
    .padding-lr:has(.search) {
        border-bottom: 1px solid rgb(var(--cl-bright-rgb) / 0.07) !important;
        padding-bottom: 8px !important;
        margin-bottom: 4px !important;
    }
    /* #nav is emoji-mart's own id for the bottom category bar — safe to
       target directly, no collision risk. Same footer divider GifPicker
       uses above its GIF count text. */
    #nav {
        border-top: 1px solid rgb(var(--cl-bright-rgb) / 0.07) !important;
    }
    /* The placeholder that keeps an EMPTY Server emojis / My Emojis tab on the
       bar — see emojiPickerTabs.ts. */
    ${PLACEHOLDER_HIDE_CSS}
    /* The "+ Add" in the My Emojis section header (useMyEmojiAddButton). */
    ${ADD_BUTTON_CSS}
    /* Other servers: the group's anchor row, and its Hide / Hidden buttons. */
    ${OTHER_SERVERS_CSS}
    ${OTHER_SERVER_BUTTON_CSS}
`;

const EmojiPickerPopover: React.FC<PickerProps> = ({ onEmojiSelect, onClose, anchorEl, customEmojis, serverContext = false, token, otherServers, currentServerId = null, active = true, noPersonal = false, avoidAnchor = false, minTop = 0, keepIn = null }) => {
    const ref = useRef<HTMLDivElement>(null);
    const [style, setStyle] = useState<React.CSSProperties>({ opacity: 0, pointerEvents: 'none', position: 'fixed', top: -9999 });

    // This server's custom emojis → decrypted object URLs, through the
    // batched emoji loader (one URL request per 100 emojis, bounded download
    // pool, encrypted disk cache). `useServerEmojiUrls` coalesces resolutions:
    // emoji-mart rebuilds its WHOLE grid on every `custom` change, so 100
    // cold emojis must not mean 100 rebuilds. Unresolved emojis render a
    // placeholder tile in their final slot meanwhile.
    const emojiRefs = useMemo(
        () => (customEmojis ?? []).map(e => ({
            serverId: e.server_id ?? null,
            attachmentId: e.attachment_id,
            keyB64: e.key_b64,
            nonceB64: e.nonce_b64,
        })),
        [customEmojis],
    );
    const resolvedUrls = useServerEmojiUrls(emojiRefs, token ?? null);

    // The user's own My Emojis: a category of their own in every chat (DMs,
    // groups and servers alike). Their images are decrypted from the local
    // store into blob: URLs; the grid shows a placeholder tile until each is ready.
    const { entries: myEmojis } = usePersonalEmojiLibrary();
    const [myUrls, setMyUrls] = useState<Record<string, string>>({});
    useEffect(() => {
        let live = true;
        const store = personalEmojis().store;
        void Promise.all(myEmojis.map(async e => [e.id, await store.getUrl(e.id)] as const)).then(pairs => {
            if (!live) return;
            const next: Record<string, string> = {};
            for (const [id, url] of pairs) if (url) next[id] = url;
            setMyUrls(next);
        });
        return () => { live = false; };
    }, [myEmojis]);

    // ── Other servers' emojis (owner 2026-12-12) ────────────────────────────
    // Every other server's list, through the same session cache the open
    // server's list lives in; loaded on open when stale (one GET /v1/emojis).
    const otherIds = useMemo(
        () => (otherServers ?? []).map(s => s.server_id).filter(id => id !== currentServerId),
        [otherServers, currentServerId],
    );
    const [listTick, setListTick] = useState(0);
    useEffect(() => emojiListCache.subscribe(() => setListTick(t => t + 1)), []);
    // `active` too: the picker is kept alive between opens, so each re-open has to ask.
    useEffect(() => { if (active) void ensureOtherServerEmojis(token ?? null, otherIds); }, [active, token, otherIds]);
    const hiddenServerIds = useHiddenEmojiServers();
    const hiddenSet = useMemo(() => new Set(hiddenServerIds), [hiddenServerIds]);
    const otherLists = useMemo(() => {
        const names = new Map((otherServers ?? []).map(s => [s.server_id, s.name] as const));
        return otherIds.map(id => ({ serverId: id, name: names.get(id) ?? '', emojis: emojiListCache.get(id) ?? [] }));
    // listTick: the cache changed (a list arrived or was refreshed).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [otherIds, otherServers, listTick]);
    // Images only for the servers that are shown: a hidden server costs nothing.
    const otherRefs = useMemo(
        () => otherLists.filter(l => !hiddenSet.has(l.serverId)).flatMap(l => l.emojis.map(e => ({
            serverId: l.serverId, attachmentId: e.attachment_id, keyB64: e.key_b64, nonceB64: e.nonce_b64,
        }))),
        [otherLists, hiddenSet],
    );
    const otherUrls = useServerEmojiUrls(otherRefs, token ?? null);
    /** emoji id -> its row, for every emoji of every OTHER server (the carry on pick). */
    const otherEmojiById = useMemo(() => {
        const m = new Map<string, CustomEmojiInput & { server_id: string }>();
        for (const l of otherLists) for (const e of l.emojis) m.set(e.emoji_id, { ...e, server_id: l.serverId });
        return m;
    }, [otherLists]);

    const { customCategories, emptyTabs, otherBuild } = useMemo(() => {
        const list = customEmojis ?? [];
        // Deliberately called here (during render), not in a useEffect: the
        // child <Picker>'s own mount effect (which triggers emoji-mart's
        // internal init()) fires BEFORE a sibling/parent useEffect would —
        // effects run child-before-parent on mount — so a prune scheduled
        // via useEffect would lose that race on the very first open and
        // leave the FIRST mount of a session showing stale data. Mutating
        // emoji-mart's module-level singleton during render is technically
        // impure, but safe here: it's idempotent (recomputing with the same
        // ids is a no-op) and touches no React state, only an external
        // library's own global — see scopeCustomEmojis's own comment.
        const built = buildEmojiTabCategories(
            list.map(e => ({ id: e.emoji_id, name: e.name, src: resolvedUrls[e.attachment_id] ?? placeholderSrcFor(e.emoji_id) })),
            myEmojis.map(e => ({ id: e.id, name: e.name, src: myUrls[e.id] ?? placeholderSrcFor(e.id) })),
            CUSTOM_EMOJI_PLACEHOLDER_SRC,
            serverContext,
            !noPersonal,
        );
        const others = buildOtherServerCategories(
            otherLists.map((l): OtherServerInput => ({
                serverId: l.serverId,
                name: l.name || i18n.t('A server'),
                // Not `otherUrls`: an image arriving must not rebuild the whole grid (slow with
                // many servers). useFillResolvedPlaceholders swaps it into the tile instead.
                emojis: l.emojis.map(e => ({ id: e.emoji_id, name: e.name, src: peekEmojiUrl(e.attachment_id) ?? placeholderSrcFor(e.emoji_id) })),
            })),
            hiddenSet,
            CUSTOM_EMOJI_PLACEHOLDER_SRC,
        );
        const categories = [...built.categories, ...others.categories];
        const ids = new Set<string>();
        for (const c of categories) for (const e of c.emojis as { id: string }[]) ids.add(e.id);
        scopeCustomEmojis(ids);
        syncOriginalCategories(categories);
        return { customCategories: categories, emptyTabs: built.emptyTabs, otherBuild: others };
    }, [customEmojis, resolvedUrls, myEmojis, myUrls, serverContext, noPersonal, otherLists, hiddenSet]);

    // A new `src` does not reach a tile already on screen, like the Frequently Used row.
    const urlById = useMemo(() => {
        const out: Record<string, string> = { ...myUrls };
        for (const e of customEmojis ?? []) {
            const url = resolvedUrls[e.attachment_id];
            if (url) out[e.emoji_id] = url;
        }
        for (const e of otherEmojiById.values()) {
            const url = otherUrls[e.attachment_id];
            if (url) out[e.emoji_id] = url;
        }
        return out;
    }, [customEmojis, resolvedUrls, myUrls, otherEmojiById, otherUrls]);
    useFillResolvedPlaceholders(ref, urlById);

    // Frequently used, then Server emojis (server context only), My Emojis, then the library.
    const categoryOrder = useMemo(
        () => pickerCategoryOrder(customCategories.map(c => c.id), LIBRARY_CATEGORY_IDS),
        [customCategories],
    );

    // An empty Server emojis / My Emojis section would sit near the top as a
    // heading over a blank row: hide it in the list (its tab stays on the bar
    // and opens the empty-state panel).
    const emptySectionCss = useMemo(() => emptySectionHideCss(emptyTabs), [emptyTabs]);
    useEffect(() => {
        let styleEl: HTMLStyleElement | null = null;
        let interval: ReturnType<typeof setInterval> | null = null;
        const apply = () => {
            const root = (ref.current?.querySelector('em-emoji-picker') as (Element & { shadowRoot: ShadowRoot | null }) | null)?.shadowRoot;
            if (!root) return false;
            styleEl = document.createElement('style');
            styleEl.id = 'cl-empty-sections';
            styleEl.textContent = emptySectionCss;
            root.appendChild(styleEl);
            return true;
        };
        if (emptySectionCss && !apply()) {
            interval = setInterval(() => { if (apply() && interval) { clearInterval(interval); interval = null; } }, 16);
        }
        return () => {
            if (interval) clearInterval(interval);
            styleEl?.remove();
        };
    }, [emptySectionCss]);

    const { overlay: emptyOverlay, dismiss: dismissEmpty } = useEmptyTabOverlay(ref, emptyTabs);
    // Right-click a My Emojis emoji -> Remove (with Undo). The menu is a portal
    // to <body>, so the outside-click check below has to count it as "inside".
    const { menu: myEmojiMenu } = useMyEmojiContextMenu(ref, myEmojis, myUrls);
    // Hovering an emoji shows its :shortcode: in the search box's placeholder.
    useHoverShortcodePlaceholder(ref);

    // "Hide" on each other server's section, "Hidden (N)" to show them again.
    const toast = useToast();
    const hiddenMenu = useContextMenu();
    const onHideServer = useCallback((serverId: string, name: string) => {
        setEmojiServerHidden(serverId, true);
        toast.push({
            kind: 'info',
            message: i18n.t("Hid {serverName}'s emojis. They're under Hidden in Other servers.", { serverName: name }),
            durationMs: 6000,
            action: { label: i18n.t('Undo'), onClick: () => setEmojiServerHidden(serverId, false) },
        });
    }, [toast]);
    const hiddenList = otherBuild.hidden;
    const onOpenHidden = useCallback((anchor: HTMLElement) => {
        const r = anchor.getBoundingClientRect();
        hiddenMenu.open(
            { clientX: r.left, clientY: r.bottom + 4 },
            hiddenList.map(h => ({
                label: i18n.t('Show {serverName}', { serverName: h.name }),
                onSelect: () => setEmojiServerHidden(h.serverId, false),
            })),
            i18n.t('Hidden servers'),
            260,
        );
    }, [hiddenMenu, hiddenList]);
    useOtherServerHeaderButtons(ref, { shown: otherBuild.shown, hiddenCount: hiddenList.length }, onHideServer, onOpenHidden);

    // "+" to add a personal emoji without leaving the picker: the SAME dialog
    // Settings -> Activity & Style -> My Emojis uses (AddEmojiDialog), opened over the picker.
    // The library is live (usePersonalEmojiLibrary), so the new emoji appears
    // in My Emojis by itself; we only bring that section into view.
    const showMyEmojis = useCallback(() => {
        const root = (ref.current?.querySelector('em-emoji-picker') as (Element & { shadowRoot: ShadowRoot | null }) | null)?.shadowRoot;
        root?.querySelector<HTMLElement>(`#nav button[aria-label="${MY_EMOJI_TAB.label}"]`)?.click();
    }, []);
    const addEmoji = useAddMyEmoji({
        onAdded: () => {
            // The empty-state panel (if it was up) is no longer true; then scroll to the section.
            // Deferred a beat so the tab bar has re-read the (now non-empty) library.
            dismissEmpty();
            window.setTimeout(() => { showMyEmojis(); addButton.focus(); }, 120);
        },
        // Whatever the outcome, focus returns to the "+" (after the dialog's own focus restore).
        onSettled: () => {
            window.setTimeout(() => {
                if (addButton.focus()) return;
                // Empty My Emojis: the panel's own button.
                ref.current?.querySelector<HTMLElement>('[data-testid="emoji-picker-empty-add"]')?.focus();
            }, 0);
        },
    });
    const addButton = useMyEmojiAddButton(ref, addEmoji.state, addEmoji.open);

    // Two-pass positioning: first render off-screen (invisible) so we can measure
    // the picker's actual rendered height, then snap to the correct position.
    const firstActiveRun = useRef(true);
    useLayoutEffect(() => {
        if (!anchorEl || !active) return;
        // A kept-alive picker being shown again is already laid out (hidden, not display:none), so
        // it can be measured and placed right now; a fresh mount measures after its first paint.
        const reshow = !firstActiveRun.current;
        firstActiveRun.current = false;

        const compute = () => {
            const r = anchorEl.getBoundingClientRect();
            const MARGIN = 8;
            // A picker still filling in is only its own border: it is placed by the size it is about to be.
            const h = ref.current?.offsetHeight ?? 0, w = ref.current?.offsetWidth ?? 0;
            const pickerH = h > 100 ? h : 435;
            const pickerW = w > 100 ? w : 352;

            // Vertical: prefer above, fall back to below if insufficient space.
            const top0 = Math.max(MARGIN, minTop + MARGIN);
            const spaceAbove = r.top - top0;
            let posStyle: Pick<React.CSSProperties, 'top' | 'bottom'>;
            if (spaceAbove >= pickerH) {
                posStyle = { bottom: window.innerHeight - r.top + MARGIN };
            } else if (window.innerHeight - r.bottom - MARGIN >= pickerH) {
                // Enough room below — place under the anchor
                posStyle = { top: r.bottom + MARGIN };
            } else {
                // Not enough room either side — pin to top margin
                posStyle = { top: top0 };
            }

            // Horizontal: right-align to anchor, clamp so picker stays on screen.
            const rawRight = window.innerWidth - r.right;
            let right = rightInside(Math.max(MARGIN, Math.min(rawRight, window.innerWidth - pickerW - MARGIN)), pickerW, window.innerWidth, keepIn?.getBoundingClientRect());

            // Neither above nor below: beside the anchor, level with it, when the window is wide enough.
            if (avoidAnchor && spaceAbove < pickerH && window.innerHeight - r.bottom - MARGIN < pickerH) {
                const side = besideSide(r, pickerW, window.innerWidth, MARGIN, keepIn?.getBoundingClientRect());
                if (side) {
                    right = side === 'before' ? window.innerWidth - r.left + MARGIN : window.innerWidth - r.right - MARGIN - pickerW;
                    posStyle = { top: Math.max(top0, Math.min(r.top + r.height / 2 - pickerH / 2, window.innerHeight - pickerH - MARGIN)) };
                }
            }

            setStyle({
                position: 'fixed',
                ...posStyle,
                right,
                zIndex: 9999,
                opacity: 1,
                pointerEvents: 'auto',
            });
        };

        // A fresh one is measured after the browser has painted it off-screen, so offsetHeight is accurate.
        const raf = reshow ? (compute(), 0) : requestAnimationFrame(compute);
        // Opened from anywhere on the screen (an app's button), it must be placed again when it reaches its full height:
        // the first measure can be of a picker still filling in, which would then grow past the window's edge.
        const grown = avoidAnchor && ref.current && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => compute()) : null;
        if (grown && ref.current) grown.observe(ref.current);
        return () => { cancelAnimationFrame(raf); grown?.disconnect(); };
    }, [anchorEl, active, avoidAnchor, minTop, keepIn]);

    // Close on outside click (exclude the anchor button itself so the button's
    // own toggle handler can close it without immediately reopening). The
    // predicate form of useDismissOnOutsideClick lets us treat both the
    // picker AND the anchor as "inside."
    useDismissOnOutsideClick(
        useCallback(
            (t: Node) => !!(ref.current?.contains(t)) || !!(anchorEl?.contains(t))
                || !!(t as Element).closest?.('.ctxm')
                // The Add-an-emoji dialog opens over the picker (a portal to <body>). Without My Emojis there is none, and
                // a dialog is then what the picker was opened OVER: a press on it closes the picker.
                || (!noPersonal && !!(t as Element).closest?.('.mod')),
            [anchorEl, noPersonal],
        ),
        active,
        onClose,
    );

    // TASK 2: this popover had no Escape-to-close at all before. Capture
    // phase wins over any internal handling emoji-mart's own search input
    // might do (e.g. clearing its query) — a single Escape closes the whole
    // picker, matching the other pickers in the app.
    useEscape(onClose, active);

    // A kept-alive picker shown again opens like a fresh one: empty search, top of the list, search focused.
    const wasActive = useRef(active);
    useEffect(() => {
        const was = wasActive.current;
        wasActive.current = active;
        if (!active || was) return;
        const root = (ref.current?.querySelector('em-emoji-picker') as (Element & { shadowRoot: ShadowRoot | null }) | null)?.shadowRoot;
        if (!root) return;
        const input = root.querySelector<HTMLInputElement>('input[type=search]');
        if (input && input.value) {
            input.value = '';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const scroller = root.querySelector<HTMLElement>('.scroll');
        if (scroller && scroller.scrollTop > 0) scroller.scrollTo(0, 0);
        input?.focus();
    }, [active]);

    // Inject search-input focus styles directly into emoji-mart's shadow root.
    // CSS custom properties can't target :focus states inside shadow DOM, so we
    // adopt a constructed stylesheet onto the shadow root after the picker mounts.
    useEffect(() => {
        let styleEl: HTMLStyleElement | null = null;
        let interval: ReturnType<typeof setInterval> | null = null;

        const inject = () => {
            const picker = ref.current?.querySelector('em-emoji-picker');
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped cast across a dynamic boundary (REST/WS payload, DOM, or third-party type gap)
            const root = (picker as any)?.shadowRoot as ShadowRoot | null | undefined;
            if (!root) return false;
            // Avoid double-injection on HMR re-runs
            if (root.querySelector('#cl-search-overrides')) return true;
            styleEl = document.createElement('style');
            styleEl.id = 'cl-search-overrides';
            styleEl.textContent = SHADOW_OVERRIDES;
            root.appendChild(styleEl);
            return true;
        };

        // The shadow root may not exist on the first tick if the custom element
        // hasn't upgraded yet — poll with rAF until it's available.
        if (!inject()) {
            interval = setInterval(() => { if (inject() && interval) clearInterval(interval!); }, 16);
        }

        return () => {
            if (interval) clearInterval(interval);
            styleEl?.remove();
        };
    }, []);

    // PERF: @emoji-mart/react calls `picker.update(props)` on EVERY render of
    // its wrapper, and emoji-mart treats any update that includes `custom`
    // (always present here) as a grid reset: it re-runs its whole data init
    // over ~1,900 emojis and rebuilds the grid. This popover re-renders right
    // after mount (the positioning pass below) and whenever ChatPane does
    // (typing, hover, presence), so every open built the picker twice and an
    // open picker kept rebuilding itself. Keep the <Picker> element identical
    // across renders unless its real inputs change — React then skips the
    // wrapper and no update() is sent. The select handler goes through a ref
    // so a new parent closure doesn't count as a change.
    const onSelectRef = useRef(onEmojiSelect);
    useLayoutEffect(() => { onSelectRef.current = onEmojiSelect; });
    // Another server's emoji: carried as bytes (utils/otherServerEmojis/carry.ts)
    // before the caller sees it. The picker stays open the moment that takes
    // (the image is almost always already decrypted in memory); a second
    // click meanwhile is ignored.
    const carryRef = useRef({ otherEmojiById, token, toast });
    useLayoutEffect(() => { carryRef.current = { otherEmojiById, token, toast }; });
    const carrying = useRef(false);
    const stableOnSelect = useCallback((e: EmojiSelection) => {
        // The hidden placeholder that keeps an empty tab on the bar is not an emoji.
        if (isEmptyPlaceholderId(e.id)) return;
        const other = e.id && !e.native ? carryRef.current.otherEmojiById.get(e.id) : undefined;
        if (!other) { onSelectRef.current(e); return; }
        const { token: tok, toast: tst } = carryRef.current;
        if (carrying.current || !tok) return;
        carrying.current = true;
        void serverEmojiAsPersonal(
            { serverId: other.server_id, attachmentId: other.attachment_id, keyB64: other.key_b64, nonceB64: other.nonce_b64 },
            other.name, tok,
        ).then(res => {
            if (res.ok) { onSelectRef.current({ id: res.id, name: res.name, src: e.src }); return; }
            tst.push({
                kind: 'error',
                message: res.reason === 'too_large'
                    ? i18n.t('That emoji is too big to use outside its own server.')
                    : i18n.t("That emoji couldn't be loaded. Try again."),
            });
        }).finally(() => { carrying.current = false; });
    }, []);
    const themeScheme = useTheme().scheme;
    const pickerEl = useMemo(() => (
            <Picker
                data={data}
                custom={customCategories}
                categories={categoryOrder}
                onEmojiSelect={stableOnSelect}
                theme={themeScheme}
                set="native"
                // Focus the search box as soon as the picker opens (from the message
                // bar or a reaction) so typing searches immediately, like the GIF picker.
                autoFocus
                skinTonePosition="search"
                previewPosition="none"
                navPosition="bottom"
                perLine={8}
                // Default is a fully circular ("100%") hover/press shape —
                // the one other place in the app that has grid cells with
                // their own hover state (GifPicker's thumbnails) uses a
                // rounded square (6px), matching cl-ds buttons generally.
                // A circle here was the single biggest "this is a stock
                // library widget" tell independent of color.
                emojiButtonRadius="8px"
            />
    ), [customCategories, categoryOrder, stableOnSelect, themeScheme]);

    return createPortal(
        <>
            <div
            ref={ref}
            data-cl-emoji-picker=""
            data-cl-picker=""
            style={{
                ...style,
                overflow:     'hidden',
                // Hidden, not display:none: the laid-out grid stays warm, so showing it again is a move, not a re-layout.
                ...(active ? null : { visibility: 'hidden' as const, pointerEvents: 'none' as const, top: -9999, bottom: 'auto' as const }),
            }}
            onClick={e => e.stopPropagation()}
        >
            {pickerEl}
            {myEmojiMenu}
            <MenuHost>{hiddenMenu.menu}</MenuHost>
            {addEmoji.node}
            {emptyOverlay && <EmojiPickerEmptyState overlay={emptyOverlay} onClose={onClose} onDismiss={dismissEmpty} onAddEmoji={addEmoji.open} addState={addEmoji.state} />}
            {/*
              * Override emoji-mart's web-component (em-emoji-picker) CSS variables.
              * CSS custom properties cross the shadow-DOM boundary, so --rgb-background
              * changes the picker's internal background to match the GIF picker (#1e2024).
              * border/box-shadow/border-radius !important strips the picker's own shell
              * so our wrapper div provides those instead.
              */}
            {/*
              * --rgb-* (no em- prefix) are the PUBLIC override variables.
              * Internally emoji-mart does: --em-rgb-background: var(--rgb-background, 21,22,23)
              * so setting --rgb-background from outside cascades through.
              * --rgb-input is intentionally omitted — our shadow-root injection
              * controls the search input colours directly to match the GIF picker.
              *
              * --rgb-accent drives the picker's own selected-category underline,
              * hover highlight, and skin-tone-selected ring. It shipped as a
              * generic blue (94,142,224) that doesn't match the app's brand
              * teal (--cl-lume, 37,224,200 — the same accent GifPicker's search
              * focus ring and every other cl-ds control uses), which is the
              * main thing that made this picker read as "a bundled library
              * widget" rather than a native part of the app. --font-family
              * pulls in the app's own body font so category labels and the
              * "no results" text don't fall back to emoji-mart's own default
              * instead of matching every other piece of chrome around it.
              */}
            <style>{`
                em-emoji-picker {
                    --rgb-background: 30, 32, 36;
                    --rgb-color: 255, 255, 255;
                    --rgb-accent: 37, 224, 200;
                    --color-border: rgb(var(--cl-bright-rgb) / 0.07);
                    --font-family: var(--cl-font-body);
                    /* --category-icon-size has no --em- indirection layer —
                       :host hardcodes its own 18px default at the same
                       specificity a plain type-selector override can't
                       beat, so this needs !important to actually win.
                       20px brings the category row closer to the icon
                       sizing used elsewhere in cl-ds instead of reading
                       slightly undersized/generic. */
                    --category-icon-size: 20px !important;
                    border: none !important;
                    box-shadow: none !important;
                    border-radius: 0 !important;
                }
                /* Light: white card, ink text. emoji-mart takes comma-separated channels. */
                                :root[data-scheme="light"] [data-testid="emoji-picker-empty"] { background: var(--cl-deep) !important; }
                :root[data-scheme="light"] em-emoji-picker { --rgb-background: 255, 255, 255; --rgb-color: 28, 34, 64; --rgb-accent: 10, 107, 96; }
            `}</style>
        </div>
        </>,
        document.body
    );
};

export default EmojiPickerPopover;
