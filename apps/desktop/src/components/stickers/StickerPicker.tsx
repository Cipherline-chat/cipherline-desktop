/**
 * The sticker picker — its own button next to the emoji button in the
 * composer (owner 2026-11-22: "treat it like emojis ... call it stickers and
 * have its own button").
 *
 * Sections, in order: Recent (this device), This server (when composing in a
 * server channel), My stickers, then every other server you are in that has
 * stickers. One scrolling list with headings; the rail on the left jumps to a
 * section. Search matches name, description and tags across all of them.
 *
 * Keyboard: focus starts in search; ArrowDown/Enter moves into / picks from
 * the grid; arrows move between tiles (4 per row), Enter/Space sends, Escape
 * closes. A sticker of your own also has a right-click menu (Rename, Delete;
 * F2 and Delete on the keyboard). Data: My stickers is local (personalStickers()); server stickers come
 * from one GET /v1/stickers (utils/stickers/serverStickers.ts), refreshed when
 * opened if older than a minute and live on server:stickers_updated.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Clock, Search, Plus, Sticker as StickerIcon, RefreshCw, User, X, Pencil, Trash2 } from 'lucide-react';
import { stickerMatches, PERSONAL_STICKER_LIBRARY_MAX } from '@cipherline/shared';
import { useDismissOnOutsideClick } from '../../hooks/useDismissOnOutsideClick';
import { useEscape } from '../../hooks/useEscape';
import { usePersonalStickerLibrary } from '../../hooks/usePersonalStickers';
import {
    allStickersLoadedAt, refreshAllServerStickers, stickerListCache, useStickerCacheVersion, type ServerSticker,
} from '../../utils/stickers/serverStickers';
import { loadRecentStickers, type RecentSticker } from '../../utils/stickers/recent';
import type { EmojiEntry } from '../../utils/personalEmoji/library';
import { StickerImage } from './StickerImage';
import { RenameStickerDialog } from './RenameStickerDialog';
import { ContextMenu } from '../primitives/ContextMenu';
import { ClConfirm } from '../cl/ClConfirm';
import { personalStickers } from '../../utils/personalEmoji/service';
import { AddStickerDialog } from './AddStickerDialog';
import { emojiFileProblem } from '../../utils/personalEmoji/pickFile';
import { ServerIcon } from '../server/ServerIcon';
import { stickerSectionServer, type StickerServerLite, type StickerSectionServer } from '../../utils/stickers/sectionServer';
import * as i18n from '../../i18n';

export type StickerPick =
    | { kind: 'personal'; entry: Pick<EmojiEntry, 'id' | 'name' | 'mime' | 'animated'> }
    | { kind: 'server'; sticker: ServerSticker };

interface Props {
    anchorRect: DOMRect | null;
    token: string | null;
    /** The server whose channel is open, or null (DM / group). */
    currentServerId: string | null;
    /** For section names and icons (the same icon fields as the server rail). */
    servers: readonly StickerServerLite[];
    onPick: (pick: StickerPick) => void;
    onClose: () => void;
}

const COLS = 4;
const TILE = 84;
const INDEX_MAX_AGE_MS = 60_000;

interface Tile { key: string; pick: StickerPick; name: string; hint: string }
interface Section {
    id: string;
    title: string;
    /** Recent / My stickers: their own glyph. A server section has `server` instead. */
    icon?: React.ReactNode;
    /** A server section: drawn with that server's icon (or its abbreviation tile). */
    server?: StickerSectionServer;
    tiles: Tile[];
    empty?: React.ReactNode;
}

const personalTile = (e: Pick<EmojiEntry, 'id' | 'name' | 'mime' | 'animated'>, prefix: string): Tile => ({
    key: `${prefix}:p:${e.id}`, pick: { kind: 'personal', entry: e }, name: e.name, hint: e.name,
});
const serverTile = (s: ServerSticker, prefix: string): Tile => ({
    key: `${prefix}:s:${s.sticker_id}`, pick: { kind: 'server', sticker: s }, name: s.name,
    hint: s.description ? `${s.name} — ${s.description}` : s.name,
});

/** The section's glyph: a server's icon through the shared ServerIcon (same
 *  decrypt + cache path as the server rail, abbreviation tile when it has none),
 *  otherwise the section's own icon. Decorative: the caller names the section. */
const SectionGlyph: React.FC<{ section: Section; token: string | null; className: string }> = ({ section, token, className }) => {
    if (!section.server) return <>{section.icon}</>;
    const sv = section.server;
    return (
        <span aria-hidden="true" className="inline-flex shrink-0">
            <ServerIcon
                serverId={sv.serverId}
                name={sv.name}
                attachmentId={sv.attachmentId}
                keyB64={sv.keyB64}
                nonceB64={sv.nonceB64}
                token={token}
                className={className}
            />
        </span>
    );
};

export const StickerPicker: React.FC<Props> = ({ anchorRect, token, currentServerId, servers, onPick, onClose }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const tileRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
    const [query, setQuery] = useState('');
    const [style, setStyle] = useState<React.CSSProperties>({ position: 'fixed', opacity: 0, pointerEvents: 'none' });
    const [indexState, setIndexState] = useState<'idle' | 'loading' | 'error'>(() => (allStickersLoadedAt() ? 'idle' : 'loading'));
    const [addFile, setAddFile] = useState<File | null>(null);
    const [focusKey, setFocusKey] = useState<string | null>(null);
    const mine = usePersonalStickerLibrary();
    const cacheVersion = useStickerCacheVersion();
    // One of my own stickers being managed: the right-click menu, then its dialog.
    const [menu, setMenu] = useState<{ id: string; name: string; key: string; x: number; y: number } | null>(null);
    const [renaming, setRenaming] = useState<{ id: string; name: string; key: string } | null>(null);
    const [deleting, setDeleting] = useState<{ id: string; key: string } | null>(null);
    const [recent] = useState<RecentSticker[]>(() => loadRecentStickers());

    useLayoutEffect(() => {
        if (!anchorRect) return;
        const width = Math.min(420, window.innerWidth - 16);
        const right = Math.max(8, window.innerWidth - anchorRect.right);
        setStyle({
            position: 'fixed',
            bottom: window.innerHeight - anchorRect.top + 8,
            right: Math.min(right, window.innerWidth - width - 8),
            width,
            height: Math.min(440, Math.max(260, anchorRect.top - 24)),
            zIndex: 9999,
            opacity: 1,
            pointerEvents: 'auto',
        });
    }, [anchorRect]);

    // An open menu or dialog owns Escape and outside clicks.
    const covered = !!(addFile || menu || renaming || deleting);
    useDismissOnOutsideClick(containerRef, !covered, onClose);
    useEscape(onClose, !covered);

    const loadIndex = useCallback(async () => {
        if (!token) return;
        setIndexState(s => (allStickersLoadedAt() ? s : 'loading'));
        try {
            await refreshAllServerStickers(token);
            setIndexState('idle');
        } catch {
            setIndexState(allStickersLoadedAt() ? 'idle' : 'error');
        }
    }, [token]);

    useEffect(() => {
        if (Date.now() - allStickersLoadedAt() > INDEX_MAX_AGE_MS) void loadIndex();
        else setIndexState('idle');
    }, [loadIndex]);

    useEffect(() => { requestAnimationFrame(() => searchRef.current?.focus()); }, []);

    const serverName = useCallback((id: string) => stickerSectionServer(id, servers).name, [servers]);

    const sections = useMemo<Section[]>(() => {
        void cacheVersion;
        const q = query.trim();
        const out: Section[] = [];
        const mineById = new Map(mine.map(e => [e.id, e]));

        // Recent — only what still exists.
        if (!q && recent.length) {
            const tiles: Tile[] = [];
            for (const r of recent) {
                if (r.source === 'personal') {
                    const e = mineById.get(r.id);
                    if (e) tiles.push(personalTile(e, 'recent'));
                } else if (r.server_id) {
                    const s = stickerListCache.get(r.server_id)?.find(x => x.sticker_id === r.id);
                    if (s) tiles.push(serverTile(s, 'recent'));
                }
            }
            if (tiles.length) out.push({ id: 'recent', title: i18n.t('Recent'), icon: <Clock size={16} />, tiles });
        }

        const serverSection = (id: string, title: string): Section | null => {
            const list = (stickerListCache.get(id) ?? []).filter(s => stickerMatches(q, s));
            if (!list.length) return null;
            return { id: `server:${id}`, title, server: stickerSectionServer(id, servers), tiles: list.map(s => serverTile(s, id)) };
        };

        if (currentServerId) {
            const sec = serverSection(currentServerId, `${serverName(currentServerId)} (this server)`);
            if (sec) out.push(sec);
            else if (!q && stickerListCache.has(currentServerId)) {
                out.push({
                    id: `server:${currentServerId}`, title: i18n.t('{serverName} (this server)', { serverName: serverName(currentServerId) }),
                    server: stickerSectionServer(currentServerId, servers), tiles: [],
                    empty: <span>{i18n.t('No stickers on this server yet. People who can manage emojis and stickers add them in Server Settings → Stickers.')}</span>,
                });
            }
        }

        const mineTiles = mine.filter(e => stickerMatches(q, { name: e.name })).map(e => personalTile(e, 'mine'));
        if (mineTiles.length || !q) {
            out.push({
                id: 'mine', title: i18n.t('My stickers'), icon: <User size={16} />, tiles: mineTiles,
                empty: <span>{i18n.t('No stickers of your own yet. Add a picture, or right-click a sticker someone sent and choose Add to My stickers.')}</span>,
            });
        }

        const others = stickerListCache.serverIds()
            .filter(id => id !== currentServerId)
            .sort((a, b) => serverName(a).localeCompare(serverName(b)));
        for (const id of others) {
            const sec = serverSection(id, serverName(id));
            if (sec) out.push(sec);
        }
        return out;
    }, [query, mine, recent, currentServerId, serverName, servers, cacheVersion]);

    const flat = useMemo(() => sections.flatMap(s => s.tiles), [sections]);

    // Keep the roving focus on a tile that still exists.
    useEffect(() => {
        if (focusKey && !flat.some(t => t.key === focusKey)) setFocusKey(null);
    }, [flat, focusKey]);

    const focusTile = (key: string | undefined) => {
        if (!key) return;
        setFocusKey(key);
        requestAnimationFrame(() => tileRefs.current.get(key)?.focus());
    };

    const pick = (t: Tile) => onPick(t.pick);

    /** Back to the tile (or the search box, if it is gone) after a menu or dialog. */
    const refocus = (key: string) => requestAnimationFrame(() => (tileRefs.current.get(key) ?? searchRef.current)?.focus());

    const openMenu = (e: React.MouseEvent<HTMLElement>, t: Tile) => {
        if (t.pick.kind !== 'personal') return;
        e.preventDefault();
        e.stopPropagation();
        // The keyboard's menu key reports no pointer position: open at the tile.
        const box = e.currentTarget.getBoundingClientRect();
        const at = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        setMenu({ id: t.pick.entry.id, name: t.pick.entry.name, key: t.key, ...at });
    };

    const doDelete = () => {
        if (!deleting) return;
        const i = flat.findIndex(t => t.key === deleting.key);
        const next = flat[i + 1] ?? flat[i - 1];
        personalStickers().remove(deleting.id);
        setDeleting(null);
        refocus(next?.key ?? '');
    };

    const onGridKey = (e: React.KeyboardEvent, t: Tile) => {
        // Arrow movement within the tile's own section grid (rows of COLS).
        const sec = sections.find(s => s.tiles.includes(t));
        if (!sec) return;
        const i = sec.tiles.indexOf(t);
        const gi = flat.indexOf(t);
        let next: Tile | undefined;
        if (e.key === 'ArrowRight') next = flat[gi + 1];
        else if (e.key === 'ArrowLeft') next = flat[gi - 1];
        else if (e.key === 'ArrowDown') {
            next = sec.tiles[i + COLS];
            if (!next) {
                const after = sections.slice(sections.indexOf(sec) + 1).find(s => s.tiles.length);
                next = after?.tiles[Math.min(i % COLS, after.tiles.length - 1)];
            }
        } else if (e.key === 'ArrowUp') {
            next = sec.tiles[i - COLS];
            if (!next) {
                if (i < COLS && sections.indexOf(sec) === sections.findIndex(s => s.tiles.length)) {
                    e.preventDefault(); searchRef.current?.focus(); return;
                }
                const before = sections.slice(0, sections.indexOf(sec)).reverse().find(s => s.tiles.length);
                if (before) {
                    const lastRow = Math.floor((before.tiles.length - 1) / COLS) * COLS;
                    next = before.tiles[Math.min(lastRow + (i % COLS), before.tiles.length - 1)];
                }
            }
        } else if (e.key === 'Home') next = flat[0];
        else if (e.key === 'End') next = flat[flat.length - 1];
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(t); return; }
        else if (e.key === 'F2' && t.pick.kind === 'personal') { e.preventDefault(); setRenaming({ id: t.pick.entry.id, name: t.pick.entry.name, key: t.key }); return; }
        else if (e.key === 'Delete' && t.pick.kind === 'personal') { e.preventDefault(); setDeleting({ id: t.pick.entry.id, key: t.key }); return; }
        else return;
        e.preventDefault();
        if (next) focusTile(next.key);
    };

    const onSearchKey = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); focusTile(flat[0]?.key); }
        else if (e.key === 'Enter') { e.preventDefault(); if (flat[0]) pick(flat[0]); }
    };

    const jumpTo = (id: string) => {
        const el = scrollRef.current?.querySelector<HTMLElement>(`[data-sticker-section="${CSS.escape(id)}"]`);
        if (el && scrollRef.current) scrollRef.current.scrollTo({ top: el.offsetTop - 4, behavior: 'smooth' });
    };

    const fileRef = useRef<HTMLInputElement>(null);
    const [fileError, setFileError] = useState('');
    const startAdd = async () => { setFileError(''); fileRef.current?.click(); };
    const onFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        const problem = emojiFileProblem(f);
        if (problem) { setFileError(problem); return; }
        setAddFile(f);
    };

    const mineFull = mine.length >= PERSONAL_STICKER_LIBRARY_MAX;
    const firstTileKey = flat[0]?.key ?? null;
    const showIndexLoading = indexState === 'loading' && !allStickersLoadedAt();

    return createPortal(
        <>
            <div
                ref={containerRef}
                role="dialog"
                aria-label={i18n.t('Sticker picker')}
                data-cl-picker=""
                className="cl-sticker-picker flex flex-col overflow-hidden text-cl-text"
                style={style}
                onClick={e => e.stopPropagation()}
            >
                <div className="stk-head flex items-center gap-2 px-3 py-2">
                    <div className="relative flex-1">
                        <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-cl-faint" aria-hidden="true" />
                        <input
                            ref={searchRef}
                            type="search"
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            onKeyDown={onSearchKey}
                            placeholder={i18n.t('Search stickers')}
                            aria-label={i18n.t('Search stickers')}
                            maxLength={64}
                            className="stk-search w-full rounded-lg pl-8 pr-7 py-1.5 text-[13px] text-cl-text placeholder:text-cl-faint focus:outline-none focus-visible:ring-2 focus-visible:ring-cl-lume"
                        />
                        {query && (
                            <button type="button" aria-label={i18n.t('Clear search')} onClick={() => { setQuery(''); searchRef.current?.focus(); }}
                                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-cl-faint hover:text-cl-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-cl-lume">
                                <X size={12} />
                            </button>
                        )}
                    </div>
                    <button
                        type="button"
                        onClick={() => void startAdd()}
                        disabled={mineFull}
                        title={mineFull ? i18n.t('My stickers is full ({PERSONAL_STICKER_LIBRARY_MAX}). Remove one to add another.', { PERSONAL_STICKER_LIBRARY_MAX }) : i18n.t('Add a sticker to My stickers')}
                        aria-label={i18n.t('Add a sticker to My stickers')}
                        className="stk-add stk-hover inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[12px] text-cl-muted hover:text-cl-text disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cl-lume"
                    >
                        <Plus size={14} aria-hidden="true" /> {' '}{i18n.t('Add')}</button>
                    <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onFilePicked} aria-hidden="true" tabIndex={-1} />
                </div>
                {fileError && <div className="px-3 py-1.5 text-[12px] text-cl-flash-text border-b border-cl-border" role="alert">{fileError}</div>}

                <div className="flex flex-1 min-h-0">
                    <nav aria-label={i18n.t('Sticker sections')} className="stk-rail flex flex-col items-center gap-1 py-2 px-1.5 overflow-y-auto" style={{ width: 48 }}>
                        {sections.map(s => (
                            <button
                                key={s.id}
                                type="button"
                                title={s.title}
                                aria-label={s.title}
                                onClick={() => jumpTo(s.id)}
                                className="stk-hover flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-cl-muted hover:text-cl-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-cl-lume"
                            >
                                <SectionGlyph section={s} token={token} className="h-7 w-7 shrink-0 overflow-hidden rounded-[7px] text-[10px] leading-none" />
                            </button>
                        ))}
                    </nav>

                    <div ref={scrollRef} className="relative flex-1 overflow-y-auto px-2 pb-2" role="presentation">
                        {sections.map(sec => (
                            <section key={sec.id} data-sticker-section={sec.id} aria-label={sec.title}>
                                <h3 className="stk-sec-head sticky top-0 z-10 flex items-center gap-1.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide">
                                    {sec.server && <SectionGlyph section={sec} token={token} className="h-[18px] w-[18px] shrink-0 overflow-hidden rounded-[5px] text-[8px] leading-none normal-case tracking-normal" />}
                                    <span className="min-w-0 truncate">{sec.title}</span>
                                </h3>
                                {sec.tiles.length === 0 ? (
                                    <div className="px-1 pb-3 text-[12px] leading-relaxed text-cl-faint">
                                        {sec.empty}
                                        {sec.id === 'mine' && (
                                            <div className="mt-2">
                                                <button type="button" onClick={() => void startAdd()} disabled={mineFull}
                                                    className="inline-flex items-center gap-1 rounded-lg bg-cl-lume px-2.5 py-1 text-[12px] font-semibold text-cl-on-lume hover:bg-cl-lume-hi disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cl-lume">
                                                    <Plus size={13} aria-hidden="true" /> {' '}{i18n.t('Add a sticker')}</button>
                                            </div>
                                        )}
                                    </div>
                                ) : (
                                    <div role="grid" aria-label={sec.title} className="grid gap-1 pb-2" style={{ gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))` }}>
                                        {sec.tiles.map(t => {
                                            const ref = t.pick.kind === 'personal'
                                                ? { source: 'personal' as const, id: t.pick.entry.id, name: t.pick.entry.name }
                                                : { source: 'server' as const, id: t.pick.sticker.sticker_id, name: t.pick.sticker.name, server_id: t.pick.sticker.server_id };
                                            const tabbable = focusKey ? focusKey === t.key : t.key === firstTileKey;
                                            return (
                                                <button
                                                    key={t.key}
                                                    ref={el => { if (el) tileRefs.current.set(t.key, el); else tileRefs.current.delete(t.key); }}
                                                    type="button"
                                                    role="gridcell"
                                                    tabIndex={tabbable ? 0 : -1}
                                                    title={t.hint}
                                                    aria-label={i18n.t('Send sticker {hint}', { hint: t.hint })}
                                                    onClick={() => pick(t)}
                                                    onContextMenu={e => openMenu(e, t)}
                                                    onFocus={() => setFocusKey(t.key)}
                                                    onKeyDown={e => onGridKey(e, t)}
                                                    className="stk-hover flex items-center justify-center rounded-lg p-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cl-lume"
                                                    style={{ height: TILE }}
                                                >
                                                    <StickerImage
                                                        sticker={ref}
                                                        token={token}
                                                        size={TILE - 12}
                                                        row={t.pick.kind === 'server' ? t.pick.sticker : undefined}
                                                    />
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </section>
                        ))}

                        {showIndexLoading && (
                            <div className="flex items-center gap-2 px-1 py-3 text-[12px] text-cl-faint" role="status">
                                <span className="h-4 w-4 animate-spin rounded-full border-2 border-cl-border border-t-cl-lume" aria-hidden="true" />
                                {i18n.t('Loading server stickers…')}</div>
                        )}
                        {indexState === 'error' && (
                            <div className="flex items-center gap-2 px-1 py-3 text-[12px] text-cl-flash-text" role="alert">
                                {i18n.t('Couldn\'t load server stickers.')}<button type="button" onClick={() => void loadIndex()}
                                    className="stk-hover inline-flex items-center gap-1 rounded border border-cl-border px-2 py-0.5 text-cl-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-cl-lume">
                                    <RefreshCw size={12} aria-hidden="true" /> {' '}{i18n.t('Retry')}</button>
                            </div>
                        )}
                        {query.trim() && flat.length === 0 && !showIndexLoading && (
                            <div className="flex flex-col items-center gap-2 py-10 text-[13px] text-cl-faint" role="status">
                                <StickerIcon size={22} aria-hidden="true" />
                                {i18n.t('No stickers match “{query}”.', { query: query.trim() })}</div>
                        )}
                    </div>
                </div>
            </div>
            {menu && (
                <ContextMenu
                    // A right-click on another sticker starts a fresh menu, not the closing one.
                    key={`${menu.key}:${menu.x}:${menu.y}`}
                    anchor={{ x: menu.x, y: menu.y }}
                    title={menu.name}
                    onClose={() => setMenu(null)}
                    items={[
                        { icon: <Pencil size={14} />, label: i18n.t('Rename'), onSelect: () => setRenaming(menu) },
                        { icon: <Trash2 size={14} />, label: i18n.t('Delete'), danger: true, onSelect: () => setDeleting(menu) },
                    ]}
                />
            )}
            {renaming && (
                <RenameStickerDialog
                    id={renaming.id}
                    name={renaming.name}
                    onClose={() => { refocus(renaming.key); setRenaming(null); }}
                    overlayStyle={{ zIndex: 10000 }}
                />
            )}
            <ClConfirm
                open={!!deleting}
                onClose={() => { if (deleting) refocus(deleting.key); setDeleting(null); }}
                onConfirm={doDelete}
                danger
                title={i18n.t('Delete this sticker?')}
                message={i18n.t('It disappears from your picker and your other devices. Messages that already used it keep showing it for the people who got them.')}
                confirmLabel={i18n.t('Delete')}
                cancelLabel={i18n.t('Cancel')}
                overlayStyle={{ zIndex: 10000 }}
            />
            {addFile && (
                <AddStickerDialog
                    file={addFile}
                    onClose={() => { setAddFile(null); requestAnimationFrame(() => searchRef.current?.focus()); }}
                    overlayStyle={{ zIndex: 10000 }}
                />
            )}
        </>,
        document.body,
    );
};

export default StickerPicker;
