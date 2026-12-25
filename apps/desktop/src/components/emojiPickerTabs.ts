/**
 * The custom tabs of the emoji picker's bottom bar: "Server emojis" (the open
 * server's custom emojis; ONLY when the picker was opened in a server context,
 * never in DMs / group DMs / the status editor) and "My Emojis" (the user's
 * personal ones; always present).
 *
 * emoji-mart skips a custom category that has no emojis, so an empty tab would
 * simply not exist. To keep a present tab visible (and explain itself when
 * empty) an empty category carries ONE hidden placeholder entry; picking the
 * tab then shows an empty-state panel (EmojiPickerEmptyState) over the grid.
 * Pure data + helpers, so it is unit-tested without emoji-mart or a DOM.
 */

import * as i18n from '../i18n';
export type EmojiTabId = 'server' | 'mine';

export interface EmojiTabDef {
    id: EmojiTabId;
    /** emoji-mart category id. */
    categoryId: string;
    /** Tab tooltip / aria-label and the category heading. */
    label: string;
    /** emoji-mart emoji id AND name of the hidden placeholder (the name becomes
     *  the button's title, which the injected CSS keys on). */
    placeholder: string;
    emptyTitle: string;
    emptyBody: string;
    /** Inline SVG (emoji-mart takes markup, not a component): solid versions of
     *  the lucide `Server` / `SmilePlus` glyphs Create Server and Personalize use. */
    iconSvg: string;
}

// Solid, like emoji-mart's own category glyphs on the same bar (outline icons
// read as a different set next to them). Holes are even-odd cut-outs.
const svg = (d: string) =>
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">'
    + `<path fill="currentColor" fill-rule="evenodd" d="${d}"/></svg>`;
const dot = (cx: number, cy: number, r: number) =>
    `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

export const SERVER_EMOJI_TAB: EmojiTabDef = {
    id: 'server',
    categoryId: 'server_emojis',
    get label() { return i18n.t('Server emojis'); },
    placeholder: 'cl-empty-server',
    emptyTitle: 'No server emojis here yet',
    emptyBody: 'Emojis added to this server show up here.',
    iconSvg: svg('M4.5 2.5h15a2.5 2.5 0 0 1 2.5 2.5v3a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 8V5a2.5 2.5 0 0 1 2.5-2.5z'
        + dot(6.5, 6.5, 1.4)
        + 'M4.5 13.5h15a2.5 2.5 0 0 1 2.5 2.5v3a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 19v-3a2.5 2.5 0 0 1 2.5-2.5z'
        + dot(6.5, 17.5, 1.4)),
};

export const MY_EMOJI_TAB: EmojiTabDef = {
    id: 'mine',
    categoryId: 'my_emojis',
    get label() { return i18n.t('My Emojis'); },
    placeholder: 'cl-empty-mine',
    emptyTitle: 'No emojis of your own yet',
    emptyBody: 'Save emojis with right-click or add your own in Settings → Activity & Style.',
    iconSvg: svg(dot(10.5, 13.5, 8.5)
        + dot(7.6, 11.2, 1.35) + dot(13.4, 11.2, 1.35)
        + 'M6.9 14.6q3.6 4.4 7.2 0q-3.6 2.2-7.2 0z'
        + 'M18.2 1.5h1.6v3.2H23v1.6h-3.2v3.2h-1.6V6.3H15V4.7h3.2z'),
};

export const EMOJI_TABS: readonly EmojiTabDef[] = [SERVER_EMOJI_TAB, MY_EMOJI_TAB];

export const EMPTY_PLACEHOLDER_PREFIX = 'cl-empty-';
export const isEmptyPlaceholderId = (id: string | null | undefined): boolean =>
    !!id && id.startsWith(EMPTY_PLACEHOLDER_PREFIX);

export interface PickerEmojiInput { id: string; name: string; src: string }

export interface PickerCategory { id: string; name: string; icon: { svg: string }; emojis: unknown[] }

/**
 * The tabs, in bar order: Server emojis (only when `serverTab`) then My Emojis.
 * Without a server context the Server tab and its placeholder do not exist at
 * all, so it can never be reported empty. An empty list becomes the placeholder.
 * `search: ','` pre-fills emoji-mart's search haystack so the placeholder can
 * never match a query. `mineTab` false leaves My Emojis out altogether.
 */
export function buildEmojiTabCategories(
    server: readonly PickerEmojiInput[],
    mine: readonly PickerEmojiInput[],
    placeholderSrc: string,
    serverTab: boolean,
    mineTab = true,
): { categories: PickerCategory[]; emptyTabs: EmojiTabId[] } {
    const emptyTabs: EmojiTabId[] = [];
    const categories = EMOJI_TABS.filter(tab => (tab.id === 'server' ? serverTab : mineTab)).map(tab => {
        const list = tab.id === 'server' ? server : mine;
        let emojis: unknown[];
        if (list.length > 0) {
            emojis = list.map(e => ({ id: e.id, name: e.name, keywords: [e.name], skins: [{ src: e.src }] }));
        } else {
            emptyTabs.push(tab.id);
            emojis = [{ id: tab.placeholder, name: tab.placeholder, keywords: [], search: ',', skins: [{ src: placeholderSrc }] }];
        }
        return { id: tab.categoryId, name: tab.label, icon: { svg: tab.iconSvg }, emojis };
    });
    return { categories, emptyTabs };
}

/** Which EMPTY tab a nav-bar button label refers to, else null. */
export function emptyTabForLabel(label: string | null | undefined, emptyTabs: readonly EmojiTabId[]): EmojiTabDef | null {
    if (!label) return null;
    const tab = EMOJI_TABS.find(t => t.label === label);
    return tab && emptyTabs.includes(tab.id) ? tab : null;
}

/** The hidden tile of the "Other servers" anchor (see buildOtherServerCategories). */
export const OTHER_SERVERS_PLACEHOLDER = 'cl-empty-other';

/** Shadow-root CSS: keep the placeholder tile invisible. */
export const PLACEHOLDER_HIDE_CSS = [...EMOJI_TABS.map(t => t.placeholder), OTHER_SERVERS_PLACEHOLDER].map(p => `button[title="${p}"]`).join(', ') + ' { display: none !important; }';

/** The "+" that adds a personal emoji from the picker: enabled until My Emojis is full. */
export function addEmojiButtonState(count: number, max: number): { disabled: boolean; label: string; tooltip: string } {
    const disabled = count >= max;
    return {
        disabled,
        label: i18n.t('Add an emoji'),
        tooltip: disabled ? i18n.t('My Emojis is full ({max}). Remove one to add another.', { max }) : i18n.t('Add an emoji to My Emojis'),
    };
}

/**
 * Section (and bottom-bar tab) order, owner 2026-12-05: Frequently used, then
 * this server's emojis (server context only), then My Emojis, then the rest of
 * the standard library. emoji-mart on its own appends custom categories AFTER
 * the library; its `categories` prop is what puts them up front. Pass the ids
 * of the custom categories actually built (buildEmojiTabCategories) and the
 * library's own category ids, in the dataset's order.
 */
export function pickerCategoryOrder(customIds: readonly string[], libraryIds: readonly string[]): string[] {
    const lib = libraryIds.filter(id => id !== 'frequent' && !customIds.includes(id));
    return ['frequent', ...customIds, ...lib];
}

/**
 * Shadow-root CSS that hides an EMPTY section's heading and blank row in the
 * scrolling list. Its tab stays on the bar, so choosing it still shows the
 * empty-state panel (and My Emojis' Add button) — see useEmptyTabOverlay.
 */
export function emptySectionHideCss(emptyTabs: readonly EmojiTabId[]): string {
    return EMOJI_TABS.filter(t => emptyTabs.includes(t.id))
        .map(t => `.category[data-id="${t.categoryId}"] { display: none !important; }`)
        .join('\n');
}

// ── Other servers (owner 2026-12-12) ─────────────────────────────────────────
//
// Every OTHER server the person is in gets its own section, headed by the
// server's name, after My Emojis. They share ONE tab on the bar: emoji-mart
// gives no tab to a custom category without an `icon` that follows another
// custom category (it sets `category.target` to the previous one, and its
// scroll-spy then lights that tab). So the group starts with an anchor
// category ("Other servers", the tab's icon) holding only the hidden
// placeholder - its blank row is hidden by OTHER_SERVERS_CSS - and every
// server section after it has no icon. The anchor also always exists while
// any server is HIDDEN, so the "Hidden" list (to show them again) is never
// out of reach, even when every server is hidden.

export const OTHER_SERVERS_CATEGORY_ID = 'other_servers';
export const otherServerCategoryId = (serverId: string) => `other_server_${serverId}`;

export const OTHER_SERVERS_ICON_SVG = svg(
    // A globe: the emojis come from elsewhere.
    'M12 1.75a10.25 10.25 0 1 1 0 20.5a10.25 10.25 0 0 1 0-20.5z'
    + 'M12 3.6c-.9 0-2.3 1.9-2.9 5.15h5.8C14.3 5.5 12.9 3.6 12 3.6z'
    + 'M8.9 10.6c-.07.45-.1.92-.1 1.4s.03.95.1 1.4h6.2c.07-.45.1-.92.1-1.4s-.03-.95-.1-1.4z'
    + 'M9.1 15.25c.6 3.25 2 5.15 2.9 5.15s2.3-1.9 2.9-5.15z'
    + 'M7.2 10.6H3.75a8.4 8.4 0 0 0 0 2.8H7.2a12 12 0 0 1 0-2.8z'
    + 'M16.8 10.6a12 12 0 0 1 0 2.8h3.45a8.4 8.4 0 0 0 0-2.8z',
);

export interface OtherServerInput {
    serverId: string;
    name: string;
    emojis: readonly PickerEmojiInput[];
}

/** Longest server name shown as a section heading, so the "Hide" button keeps its room. */
export const SERVER_HEADING_MAX = 24;

/** A long server name, cut with "..." (by code point, so an emoji is never split). */
export function shortServerName(name: string): string {
    const chars = [...name];
    return chars.length > SERVER_HEADING_MAX ? `${chars.slice(0, SERVER_HEADING_MAX).join('').trimEnd()}...` : name;
}

export interface OtherServersBuild {
    categories: PickerCategory[];
    /** The server sections actually shown, in order (index i = the i-th section after the anchor). */
    shown: { serverId: string; name: string }[];
    /** Hidden servers the person is in that have emojis, by name - the "Hidden" list. */
    hidden: { serverId: string; name: string }[];
}

/**
 * The "Other servers" group. `servers` = every server the person is in except
 * the open one, in rail order; a server with no emojis is left out (nothing to
 * pick, nothing to hide). Shown servers are sorted by name, like the sticker
 * picker's "by server" sections. No group at all when nothing is shown or hidden.
 */
export function buildOtherServerCategories(
    servers: readonly OtherServerInput[],
    hiddenIds: ReadonlySet<string>,
    placeholderSrc: string,
): OtherServersBuild {
    const withEmojis = servers.filter(s => s.emojis.length > 0);
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    const shownServers = withEmojis.filter(s => !hiddenIds.has(s.serverId)).sort(byName);
    const hidden = withEmojis.filter(s => hiddenIds.has(s.serverId)).sort(byName).map(s => ({ serverId: s.serverId, name: s.name }));
    if (shownServers.length === 0 && hidden.length === 0) return { categories: [], shown: [], hidden: [] };
    const anchor: PickerCategory = {
        id: OTHER_SERVERS_CATEGORY_ID,
        name: i18n.t('Other servers'),
        icon: { svg: OTHER_SERVERS_ICON_SVG },
        emojis: [{ id: OTHER_SERVERS_PLACEHOLDER, name: OTHER_SERVERS_PLACEHOLDER, keywords: [], search: ',', skins: [{ src: placeholderSrc }] }],
    };
    const sections = shownServers.map(s => ({
        id: otherServerCategoryId(s.serverId),
        name: shortServerName(s.name),
        // No icon on purpose: emoji-mart then files it under the anchor's tab.
        emojis: s.emojis.map(e => ({ id: e.id, name: e.name, keywords: [e.name], skins: [{ src: e.src }] })),
    })) as unknown as PickerCategory[];
    return {
        categories: [anchor, ...sections],
        shown: shownServers.map(s => ({ serverId: s.serverId, name: s.name })),
        hidden,
    };
}

/**
 * Shadow-root CSS for the group: the anchor's blank placeholder row goes (its
 * heading stays as the group's title). Every section of the group carries the
 * anchor's data-id (emoji-mart's `target`), so the anchor is "the first one
 * after a category that is not part of the group".
 */
export const OTHER_SERVERS_CSS = `
    .category:not([data-id="${OTHER_SERVERS_CATEGORY_ID}"]) + .category[data-id="${OTHER_SERVERS_CATEGORY_ID}"] > .relative { display: none !important; }
`;
