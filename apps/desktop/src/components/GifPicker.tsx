/**
 * GifPicker — two tabs. It always opens on Favorites (owner 2026-12-12).
 *
 *   KLIPY  — trending + search, requested DIRECTLY from KLIPY by this device
 *            (utils/klipy.ts) and shown straight from KLIPY's CDN. OPT-IN:
 *            until the user turns it on, this tab shows a one-line notice and
 *            makes no request at all. Sending a KLIPY GIF sends a `klipy_gif`
 *            REFERENCE (no bytes uploaded) inside the normal E2EE envelope.
 *   Saved  — the user's library: GIFs imported from files (AES-256-GCM
 *            encrypted on disk, synced, backed up) plus KLIPY GIFs saved as
 *            references (slug + rendition — never the media itself). A saved
 *            KLIPY GIF is displayed by loading it from KLIPY, so it too only
 *            loads for an opted-in user.
 *
 *            Favorites can be filed in FOLDERS (gifFolders.ts): a rail on the
 *            left jumps between Favorites and each folder, like the sticker
 *            picker. A Favorites search is LOCAL; only when it finds nothing,
 *            and only for a user who turned KLIPY on, the same query goes to
 *            KLIPY (the same searchKlipy path as the KLIPY tab) and its results
 *            show under a divider.
 *
 * KLIPY attribution: the search placeholder "Search KLIPY" is REQUIRED by
 * KLIPY's guidelines — keep it verbatim. "Powered by KLIPY" is shown too.
 *
 * Rendered via React portal at document.body (same pattern as
 * EmojiPickerPopover) so it is never clipped by ancestor overflow:hidden.
 */

import React, {
    memo,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, FolderInput, FolderPlus, MoreHorizontal, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { KlipyGifRef } from '@cipherline/shared';
import { useDismissOnOutsideClick } from '../hooks/useDismissOnOutsideClick';
import { useEscape } from '../hooks/useEscape';
import { ClSearch, ClButton, ClInput, ClMenu, ClMenuItem, ClMenuLabel, ClMenuSeparator, ClModal } from './cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader } from './dialog/DialogFrame';
import { GifPlayer } from './GifPlayer';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { useGifLibrarySync } from '../hooks/useGifLibrarySync';
import { useGifSettings } from '../hooks/useGifSettings';
import { useNetworkStatus } from '../hooks/useNetworkStatus';
import {
    loadFavorites,
    addFavorite,
    addKlipyFavorite,
    removeFavorite,
    loadGifFile,
    findKlipyFavorite,
    loadFolders,
    createGifFolder,
    renameGifFolder,
    deleteGifFolder,
    moveGifsToGifFolder,
    GIF_LIBRARY_CHANGED,
    type FavoriteGif,
} from '../utils/gifStorage';
import {
    effectiveFolderId,
    folderInitials,
    liveFolders,
    GIF_FOLDER_NAME_MAX,
    GIF_FOLDERS_MAX,
    type FolderNameProblem,
    type GifFolder,
} from '../utils/gifFolders';
import { dedupeKlipyRefs, isKlipyRefEntry } from '../utils/gifLibrarySync';
import { trackActivity } from '../utils/freezeLog';
import { acquireDecryptedMedia, peekDecryptedMedia, peekDecryptedMediaBlob, putDecryptedMediaBlob, releaseDecryptedMedia } from '../utils/decryptedMediaCache';

/** Decrypted-media cache key of a saved GIF's preview (ids are per-favorite UUIDs). */
const gifCacheKey = (id: string) => `gif:${id}`;
import {
    fetchKlipyBySlug,
    fetchKlipyTrending,
    isAbort,
    klipyConfigured,
    klipyErrorKind,
    klipyErrorDetail,
    klipyErrorMessage,
    klipyRefOf,
    initialGifTab,
    searchKlipy,
    KLIPY_MAX_QUERY_LENGTH,
    KLIPY_NOT_AVAILABLE_TEXT,
    KLIPY_NOTICE_TEXT,
    KLIPY_SEARCH_DEBOUNCE_MS,
    KLIPY_SEARCH_PLACEHOLDER,
    type KlipyErrorKind,
    type GifPickerTab,
    type KlipyGif,
} from '../utils/klipy';
import { nextGridIndex, nextSectionedIndex } from '../utils/gifGridNav';
import * as i18n from '../i18n';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Props {
    /**
     * Bounding rect of the trigger button, captured at click time in the
     * parent so the measurement is taken before any re-render shifts the layout.
     */
    anchorRect:  DOMRect | null;
    /** A GIF from the user's own files — sent as an encrypted attachment. */
    onGifSelect: (file: File) => void;
    /** A KLIPY GIF — sent as a `klipy_gif` reference, no upload. */
    onKlipySelect: (ref: KlipyGifRef) => void;
    onClose:     () => void;
}

type Tab = GifPickerTab;

type KlipyState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'error'; kind: KlipyErrorKind; detail: string }
    | { status: 'ready'; results: KlipyGif[]; page: number; hasNext: boolean; loadingMore: boolean; moreError: boolean };

const COLUMNS = 3;

/** Drag payload type for moving a saved GIF onto a folder. In-picker only. */
const GIF_DRAG_TYPE = 'application/x-cipherline-gif';
/** Section id of "not in a folder". Folder ids are UUIDs, so it can't clash. */
const FAV_SECTION = 'fav';

interface SavedSection {
    id: string;
    folder: GifFolder | null;
    items: FavoriteGif[];
}

type PickerMenu =
    | { kind: 'move'; gifId: string }
    | { kind: 'folder'; folderId: string };

type NameDialog =
    | { mode: 'create'; moveIds: string[] }
    | { mode: 'rename'; folderId: string; initial: string };

const folderProblemText = (p: FolderNameProblem): string => (
    p === 'empty' ? i18n.t('Give the folder a name.')
        : p === 'duplicate' ? i18n.t('You already have a folder with that name.')
            : i18n.t('You can have up to {max} folders.', { max: GIF_FOLDERS_MAX })
);

/** Does a saved GIF match a Favorites search (its name, or its folder's name)? */
function savedMatches(g: FavoriteGif, q: string, folderName: string | null): boolean {
    if (!q) return true;
    return (g.label ?? g.fileName).toLowerCase().includes(q) || (!!folderName && folderName.toLowerCase().includes(q));
}

// ── Small hooks ───────────────────────────────────────────────────────────────

function useDebounced<T>(value: T, ms: number): T {
    const [v, setV] = useState(value);
    useEffect(() => {
        const t = setTimeout(() => setV(value), ms);
        return () => clearTimeout(t);
    }, [value, ms]);
    return v;
}

// ── Styles shared by both grids ───────────────────────────────────────────────

const cellStyle: React.CSSProperties = {
    position:     'relative',
    aspectRatio:  '1 / 1',
    borderRadius: 6,
    overflow:     'hidden',
    background:   'rgb(var(--cl-bright-rgb) / 0.04)',
};
const cellBtnStyle: React.CSSProperties = {
    all:        'unset',
    display:    'block',
    width:      '100%',
    height:     '100%',
    cursor:     'pointer',
    position:   'relative',
};
const imgStyle: React.CSSProperties = {
    width:     '100%',
    height:    '100%',
    objectFit: 'cover',
    display:   'block',
};
const fillStyle: React.CSSProperties = { display: 'block', width: '100%', height: '100%' };
const gridStyle: React.CSSProperties = {
    display:             'grid',
    gridTemplateColumns: `repeat(${COLUMNS}, 1fr)`,
    gap:                 4,
};

/** A KLIPY image in a grid cell. Loads from KLIPY's CDN, no referrer; frozen
 *  until hover when autoplay is off or the OS asks for reduced motion. */
const KlipyThumb: React.FC<{ url: string; alt: string; onError: () => void }> = ({ url, alt, onError }) => (
    <GifPlayer
        src={url}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={onError}
        wrapperStyle={fillStyle}
        imgStyle={imgStyle}
    />
);

// ── KLIPY result cell ─────────────────────────────────────────────────────────

interface KlipyCellProps {
    gif: KlipyGif;
    index: number;
    focusable: boolean;
    saved: boolean;
    onSend: (gif: KlipyGif) => void;
    onToggleSave: (gif: KlipyGif) => void;
    onGridKey: (e: React.KeyboardEvent, index: number) => void;
    onFocusIndex: (index: number) => void;
}

const KlipyCell = memo(function KlipyCell({
    gif, index, focusable, saved, onSend, onToggleSave, onGridKey, onFocusIndex,
}: KlipyCellProps) {
    i18n.useLocale(); // memoised: repaint on a language switch
    const [failed, setFailed] = useState(false);
    const label = gif.title || 'GIF';
    return (
        <div className={`gif-cell${saved ? ' is-saved' : ''}`} role="gridcell" style={cellStyle}>
            <button
                type="button"
                className="gif-cell-btn"
                data-gif-index={index}
                tabIndex={focusable ? 0 : -1}
                onClick={() => onSend(gif)}
                onKeyDown={e => onGridKey(e, index)}
                onFocus={() => onFocusIndex(index)}
                aria-label={i18n.t('Send {label}', { label })}
                aria-keyshortcuts="S"
                title={(saved ? i18n.t('{label} — Enter to send, S to unsave', { label }) : i18n.t('{label} — Enter to send, S to save', { label }))}
                style={cellBtnStyle}
            >
                {!failed ? (
                    <KlipyThumb url={gif.preview.url} alt={label} onError={() => setFailed(true)} />
                ) : gif.placeholder ? (
                    <img src={gif.placeholder} alt="" aria-hidden style={{ ...imgStyle, filter: 'blur(6px)', transform: 'scale(1.1)' }} draggable={false} />
                ) : (
                    <span className="gif-skel gif-skel--still" aria-hidden />
                )}
            </button>
            <button
                type="button"
                className="gif-bookmark-btn gif-save-btn"
                tabIndex={-1}
                onClick={e => { e.stopPropagation(); onToggleSave(gif); }}
                aria-pressed={saved}
                title={saved ? i18n.t('Remove from favorites') : i18n.t('Add to favorites')}
                aria-label={saved ? i18n.t('Remove from favorites') : i18n.t('Add to favorites')}
            >
                <Bookmark style={{ width: 12, height: 12, fill: saved ? 'currentColor' : 'none' }} />
            </button>
        </div>
    );
});

// ── Saved KLIPY reference cell content ────────────────────────────────────────

/**
 * A saved KLIPY GIF in the Saved grid. Shown by loading its stored URL from
 * KLIPY; if that stops working, re-resolve the slug through KLIPY's Items API
 * once (in memory only — the stored reference is not rewritten). Not opted in
 * → a still tile, nothing requested.
 */
const SavedKlipyThumb: React.FC<{ fav: FavoriteGif; enabled: boolean; online: boolean }> = ({ fav, enabled, online }) => {
    const ref = fav.klipy!;
    const [url, setUrl] = useState(ref.media.url);
    const [state, setState] = useState<'ok' | 'refetching' | 'gone'>('ok');

    const onError = useCallback(() => {
        if (state !== 'ok' || !online) { setState('gone'); return; }
        setState('refetching');
        fetchKlipyBySlug(ref.slug)
            .then(g => {
                if (g && g.preview.url !== url) { setUrl(g.preview.url); setState('ok'); }
                else setState('gone');
            })
            .catch(() => setState('gone'));
    }, [state, online, ref.slug, url]);

    if (!enabled || state === 'gone') {
        return (
            <span className="gif-ref-tile" aria-hidden>
                <span className="gif-ref-badge">KLIPY</span>
                <span className="gif-ref-title">{state === 'gone' ? i18n.t('Unavailable') : (ref.title || 'GIF')}</span>
            </span>
        );
    }
    if (state === 'refetching') return <span className="gif-skel" aria-hidden />;
    return <KlipyThumb url={url} alt={ref.title || 'GIF'} onError={onError} />;
};

// ── Saved local GIF cell content ──────────────────────────────────────────────

/** At most this many saved-GIF file reads + decrypts at once. */
const SAVED_DECRYPT_CONCURRENCY = 4;
let savedDecryptActive = 0;
const savedDecryptQueue: Array<() => void> = [];
function acquireSavedDecryptSlot(): Promise<() => void> {
    return new Promise(resolve => {
        const grant = () => {
            savedDecryptActive++;
            let done = false;
            resolve(() => {
                if (done) return;
                done = true;
                savedDecryptActive--;
                savedDecryptQueue.shift()?.();
            });
        };
        if (savedDecryptActive < SAVED_DECRYPT_CONCURRENCY) grant();
        else savedDecryptQueue.push(grant);
    });
}

/**
 * A GIF saved from the user's own files: encrypted on disk, so it has to be
 * read and decrypted before it can show. Done when the tile comes within a
 * screen of the visible grid (not for the whole library up front), four at a
 * time. The decrypted URL lives in the shared decrypted-media cache (key
 * `gif:<id>`): held while the tile is mounted, kept warm in the bounded LRU
 * after the picker closes so re-opening it paints instantly with no file read
 * and no decrypt, and revoked when the cache evicts it or on sign-out.
 */
export const SavedLocalThumb = memo(function SavedLocalThumb({ fav }: { fav: FavoriteGif }) {
    i18n.useLocale(); // memoised: repaint on a language switch
    const holderRef = useRef<HTMLSpanElement>(null);
    const favId = fav.id;
    const favFile = fav.fileName;
    // Already decrypted earlier this session: no need to wait for the viewport.
    const [near, setNear] = useState(() => peekDecryptedMedia(gifCacheKey(favId)) !== null);
    const [url, setUrl] = useState<string | null>(null);
    useEffect(() => {
        if (near) return;
        const el = holderRef.current;
        if (!el || typeof IntersectionObserver === 'undefined') { setNear(true); return; }
        // The grid's own scroller is the root, so the margin means "within
        // ~2 rows of what the grid shows", not of the window.
        const root = el.closest<HTMLElement>('[data-gif-scroll]');
        const io = new IntersectionObserver(entries => {
            if (entries.some(e => e.isIntersecting)) { io.disconnect(); setNear(true); }
        }, { root, rootMargin: '240px 0px' });
        io.observe(el);
        return () => io.disconnect();
    }, [near, favId]);
    useEffect(() => {
        if (!near) return;
        let cancelled = false;
        let held = false;
        const key = gifCacheKey(favId);
        (async () => {
            const hit = acquireDecryptedMedia(key);
            if (hit) { held = true; setUrl(hit); return; }
            const release = await acquireSavedDecryptSlot();
            try {
                if (cancelled) return;
                // Another tile / an earlier open may have finished it while queued.
                const again = acquireDecryptedMedia(key);
                if (again) { held = true; setUrl(again); return; }
                const blob = await trackActivity('gif:decrypt', () => loadGifFile(fav));
                const made = putDecryptedMediaBlob(key, blob);
                // Unmounted while decrypting: leave it warm in the cache, unheld.
                if (cancelled) { releaseDecryptedMedia(key); return; }
                held = true;
                setUrl(made);
            } catch { /* broken entry — stays a skeleton, as before */ }
            finally { release(); }
        })();
        return () => {
            cancelled = true;
            if (held) releaseDecryptedMedia(key);
        };
        // Keyed on the file, not the object: a library reload hands us new
        // objects for the same GIF and must not re-decrypt it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [near, favId, favFile]);
    return url
        ? <img src={url} alt={fav.label ?? 'GIF'} style={imgStyle} decoding="async" draggable={false} />
        : <span ref={holderRef} className="gif-skel" aria-hidden />;
});

// ── Component ─────────────────────────────────────────────────────────────────

const GifPicker: React.FC<Props> = ({ anchorRect, onGifSelect, onKlipySelect, onClose }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const scrollRef    = useRef<HTMLDivElement>(null);
    const searchRef    = useRef<HTMLInputElement>(null);
    const sentinelRef  = useRef<HTMLDivElement>(null);
    const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({
        opacity: 0, pointerEvents: 'none',
    });

    const toast = useToast();
    const { userId, deviceId, token } = useAuth();
    const { syncing, syncNow } = useGifLibrarySync({ userId, deviceId, token });
    const { settings: { klipyEnabled }, setKlipyEnabled, dismissKlipyNotice } = useGifSettings();
    const online = useNetworkStatus();
    const configured = useMemo(() => klipyConfigured(), []);

    const [tab, setTab] = useState<Tab>(() => initialGifTab());

    const [queries, setQueries] = useState<Record<Tab, string>>({ klipy: '', saved: '' });
    const search = queries[tab];
    const setSearch = (v: string) => setQueries(q => ({ ...q, [tab]: v }));

    // ── Saved library state ──────────────────────────────────────────────
    const [gifs, setGifs]         = useState<FavoriteGif[]>([]);
    const [folders, setFolders]   = useState<GifFolder[]>([]);
    const [loading, setLoading]   = useState(false);
    const [removing, setRemoving] = useState<string | null>(null);

    // ── Folders: menus, name dialog, drag, rail highlight ────────────────
    const [menu, setMenu] = useState<PickerMenu | null>(null);
    const menuAnchorRef = useRef<HTMLElement | null>(null);
    const [nameDialog, setNameDialog] = useState<NameDialog | null>(null);
    const [dragOver, setDragOver] = useState<string | null>(null);
    const [activeSection, setActiveSection] = useState<string>(FAV_SECTION);
    /** Set by a rail jump: the rail keeps showing that section (a short last
     *  folder can't scroll to the top) until the user scrolls by hand. */
    const jumpLockRef = useRef(false);

    // ── KLIPY state ──────────────────────────────────────────────────────
    const [klipy, setKlipy] = useState<KlipyState>({ status: 'idle' });
    const [focusIndex, setFocusIndex] = useState(0);
    const reqSeq  = useRef(0);
    const abortRef = useRef<AbortController | null>(null);
    const debouncedQuery = useDebounced(queries.klipy.trim(), KLIPY_SEARCH_DEBOUNCE_MS);
    const debouncedSavedQuery = useDebounced(queries.saved.trim(), KLIPY_SEARCH_DEBOUNCE_MS);

    // ── Position above anchor using the rect captured at click time ───────
    // Same frame as the sticker picker: up to 408 wide (room for the folder
    // rail plus three columns), kept inside the window on a narrow one.
    useLayoutEffect(() => {
        if (!anchorRect) return;
        const width = Math.min(408, window.innerWidth - 16);
        const right = Math.max(8, window.innerWidth - anchorRect.right);
        setPopoverStyle({
            position:      'fixed',
            bottom:        window.innerHeight - anchorRect.top + 8,
            right:         Math.min(right, window.innerWidth - width - 8),
            width,
            height:        Math.min(440, Math.max(300, anchorRect.top - 24)),
            zIndex:        9999,
            opacity:       1,
            pointerEvents: 'auto',
        });
    }, [anchorRect]);

    // ── Close on outside click — and consume the click so it doesn't fire
    // through to the chat row's save toggle behind us. An open folder menu or
    // name dialog (both portaled outside the picker) owns clicks and Escape.
    const childOpen = !!menu || !!nameDialog;
    useDismissOnOutsideClick(containerRef, !childOpen, onClose);
    useEscape(onClose, !childOpen);

    // ── Saved: load GIFs and decrypt thumbnails (local files only — a KLIPY
    // reference has no file and is shown from KLIPY instead) ─────────────
    const reload = useCallback(() => {
        // PERF: this used to read AND decrypt every saved GIF file (often
        // MBs each) on every open, all in parallel, before any of them could
        // show. Each tile now decrypts itself when it scrolls near the
        // viewport (SavedLocalThumb), a few at a time.
        // One tile per KLIPY slug: the same GIF saved on two devices syncs as
        // two entries (gifLibrarySync.dedupeKlipyRefs).
        setGifs(dedupeKlipyRefs(loadFavorites()));
        setFolders(liveFolders(loadFolders()));
    }, []);

    useEffect(() => {
        reload();
    }, [reload]);

    // Opening the picker is the sync trigger — the library is multi-MB and is
    // only ever looked at from here, so there is no background poller.
    useEffect(() => { syncNow(); }, [syncNow]);

    useEffect(() => {
        const onChange = () => { void reload(); };
        window.addEventListener(GIF_LIBRARY_CHANGED, onChange);
        return () => window.removeEventListener(GIF_LIBRARY_CHANGED, onChange);
    }, [reload]);

    // ── KLIPY: fetch a page ──────────────────────────────────────────────
    // The ONLY condition under which the picker talks to KLIPY. The client
    // module re-checks the opt-in and the key before any request, too.
    const klipyActive = tab === 'klipy' && configured && klipyEnabled;

    // Favorites search → KLIPY fallback. The Favorites search itself is local.
    // The query goes to KLIPY only when (a) it has settled, (b) nothing in
    // the library matches it, and (c) the user has turned KLIPY on — the same
    // consent and the same request path as typing it on the KLIPY tab.
    const folderNameById = useMemo(() => new Map(folders.map(f => [f.id, f.name])), [folders]);
    const liveFolderIds = useMemo(() => new Set(folders.map(f => f.id)), [folders]);
    const folderNameOf = useCallback((g: FavoriteGif): string | null => {
        const fid = effectiveFolderId(g.folderId, liveFolderIds);
        return fid ? folderNameById.get(fid) ?? null : null;
    }, [folderNameById, liveFolderIds]);
    const savedHasMatch = useCallback((q: string) => {
        const lq = q.toLowerCase();
        return gifs.some(g => savedMatches(g, lq, folderNameOf(g)));
    }, [gifs, folderNameOf]);
    const fallbackWanted = tab === 'saved' && debouncedSavedQuery !== '' && !savedHasMatch(debouncedSavedQuery);
    const fallbackActive = fallbackWanted && configured && klipyEnabled;
    const klipyFetching = klipyActive || fallbackActive;
    const activeKlipyQuery = tab === 'klipy' ? debouncedQuery : debouncedSavedQuery;

    const loadKlipy = useCallback(async (q: string, page: number) => {
        abortRef.current?.abort();
        const ac = new AbortController();
        abortRef.current = ac;
        const seq = ++reqSeq.current;
        if (page === 1) setKlipy({ status: 'loading' });
        else setKlipy(s => (s.status === 'ready' ? { ...s, loadingMore: true, moreError: false } : s));
        try {
            const res = q ? await searchKlipy(q, page, ac.signal) : await fetchKlipyTrending(page, ac.signal);
            if (seq !== reqSeq.current) return;
            setKlipy(s => {
                const prev = page > 1 && s.status === 'ready' ? s.results : [];
                const seen = new Set(prev.map(g => g.slug));
                return {
                    status: 'ready',
                    results: [...prev, ...res.results.filter(g => !seen.has(g.slug))],
                    page: res.page,
                    hasNext: res.hasNext,
                    loadingMore: false,
                    moreError: false,
                };
            });
            if (page === 1) { setFocusIndex(0); scrollRef.current?.scrollTo({ top: 0 }); }
        } catch (err) {
            if (isAbort(err) || seq !== reqSeq.current) return;
            const kind = klipyErrorKind(err);
            if (page === 1) setKlipy({ status: 'error', kind, detail: klipyErrorDetail(err) });
            else setKlipy(s => (s.status === 'ready' ? { ...s, loadingMore: false, moreError: true } : s));
        }
    }, []);

    // New query (debounced) / tab switch / opting in / back online → page 1.
    useEffect(() => {
        if (!klipyFetching || !online) {
            // Leaving the fallback (a favorite now matches, the box was
            // cleared): drop any request still in flight for it.
            abortRef.current?.abort();
            return;
        }
        // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-change: the loading state must flip before the request starts
        void loadKlipy(activeKlipyQuery, 1);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [klipyFetching, online, activeKlipyQuery, tab]);

    useEffect(() => () => abortRef.current?.abort(), []);

    const klipyPage = klipy.status === 'ready' ? klipy.page : 0;
    const retryMore = useCallback(() => { void loadKlipy(activeKlipyQuery, klipyPage + 1); }, [loadKlipy, activeKlipyQuery, klipyPage]);

    // Infinite scroll: load the next page when the sentinel scrolls into view.
    const canLoadMore = klipy.status === 'ready' && klipy.hasNext && !klipy.loadingMore && !klipy.moreError;
    useEffect(() => {
        if (!klipyFetching || !canLoadMore) return;
        const el = sentinelRef.current;
        if (!el || typeof IntersectionObserver === 'undefined') return;
        const io = new IntersectionObserver(entries => {
            if (entries.some(e => e.isIntersecting) && klipy.status === 'ready') {
                io.disconnect();
                void loadKlipy(activeKlipyQuery, klipy.page + 1);
            }
        }, { root: scrollRef.current, rootMargin: '200px 0px' });
        io.observe(el);
        return () => io.disconnect();
    }, [klipyFetching, canLoadMore, klipy, activeKlipyQuery, loadKlipy]);

    // ── Saved: import / remove / send ─────────────────────────────────────
    const handleImport = async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- window.electronAPI members are optional/version-dependent and not all declared on the typed bridge
        const result = await (window as any).electronAPI.showOpenDialog({
            title:      'Add GIF',
            filters:    [{ name: 'GIF Images', extensions: ['gif'] }],
            properties: ['openFile'],
        });
        if (result.canceled || !result.filePaths?.length) return;
        setLoading(true);
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- window.electronAPI members are optional/version-dependent and not all declared on the typed bridge
            const ab    = await (window as any).electronAPI.readFile(result.filePaths[0]) as ArrayBuffer;
            const blob  = new Blob([ab], { type: 'image/gif' });
            const label = (result.filePaths[0] as string).split(/[\\/]/).pop() ?? 'animation.gif';
            await addFavorite(blob, 'local', { label });
            await reload();
        } catch (err) {
            console.error('[GifPicker] import failed', err);
            toast.push({ kind: 'error', title: i18n.t('Import Failed'), message: i18n.t('Could not add that GIF.') });
        } finally {
            setLoading(false);
        }
    };

    const handleRemove = async (e: React.SyntheticEvent, id: string) => {
        e.stopPropagation();
        setRemoving(id);
        try {
            await removeFavorite(id);
            await reload();
        } finally {
            setRemoving(null);
        }
    };

    const handleSelectSaved = async (fav: FavoriteGif) => {
        // A saved KLIPY GIF is re-sent as the same reference — no bytes.
        if (isKlipyRefEntry(fav)) { onKlipySelect(fav.klipy); return; }
        try {
            // The preview already holds the decrypted GIF — don't read and
            // decrypt the file a second time just to send it.
            const blob = peekDecryptedMediaBlob(gifCacheKey(fav.id)) ?? await loadGifFile(fav);
            const name = fav.label ?? 'animation.gif';
            onGifSelect(new File([blob], name, { type: fav.mimeType }));
        } catch (err) {
            console.error('[GifPicker] select failed', err);
            toast.push({ kind: 'error', title: i18n.t('GIF Error'), message: i18n.t('Could not load that GIF. It may be missing or corrupted.') });
        }
    };

    // ── KLIPY: send / save ────────────────────────────────────────────────
    const savedSlugs = useMemo(() => {
        const s = new Set<string>();
        for (const g of gifs) if (isKlipyRefEntry(g)) s.add(g.klipy.slug);
        return s;
    }, [gifs]);

    const handleSendKlipy = useCallback((gif: KlipyGif) => {
        // A reference goes on the wire; recipients load it from KLIPY
        // themselves (if they have opted in). Nothing is downloaded here.
        onKlipySelect(klipyRefOf(gif));
    }, [onKlipySelect]);

    const handleToggleSaveKlipy = useCallback(async (gif: KlipyGif) => {
        const existing = findKlipyFavorite(gifs, gif.slug);
        try {
            if (existing) {
                await removeFavorite(existing.id);
            } else {
                // Reference only: slug + rendition. No media bytes are stored.
                addKlipyFavorite(klipyRefOf(gif));
            }
            await reload();
        } catch (err) {
            console.error('[GifPicker] KLIPY save failed', (err as Error)?.message);
            toast.push({ kind: 'error', title: existing ? i18n.t('Couldn\'t remove favorite') : i18n.t('Couldn\'t favorite GIF'), message: i18n.t('Please try again.') });
        }
    }, [gifs, reload, toast]);

    // ── Saved: sections (Favorites, then each folder) ─────────────────────
    const savedQuery = queries.saved.trim().toLowerCase();
    const sections = useMemo<SavedSection[]>(() => {
        const out: SavedSection[] = [{ id: FAV_SECTION, folder: null, items: [] }];
        const byId = new Map<string, SavedSection>();
        for (const f of folders) {
            const sec: SavedSection = { id: f.id, folder: f, items: [] };
            byId.set(f.id, sec);
            out.push(sec);
        }
        for (const g of gifs) {
            const fid = effectiveFolderId(g.folderId, liveFolderIds);
            const sec = fid ? byId.get(fid)! : out[0];
            if (savedMatches(g, savedQuery, sec.folder?.name ?? null)) sec.items.push(g);
        }
        // While searching, only sections with a match are listed.
        return savedQuery ? out.filter(s => s.items.length > 0) : out;
    }, [gifs, folders, liveFolderIds, savedQuery]);

    const savedFiltered = useMemo(() => sections.flatMap(s => s.items), [sections]);
    const sectionSizes = useMemo(() => sections.map(s => s.items.length), [sections]);

    // The fallback grid is on screen: Favorites search, nothing matched, and
    // KLIPY results for what is typed (not a stale earlier query).
    const savedSettled = queries.saved.trim() === debouncedSavedQuery;
    const fallbackShown = tab === 'saved' && savedFiltered.length === 0 && fallbackActive && savedSettled
        && klipy.status === 'ready';
    const showingKlipyGrid = (tab === 'klipy' && klipyActive && klipy.status === 'ready') || fallbackShown;

    const itemCount = tab === 'klipy'
        ? (klipyActive && klipy.status === 'ready' ? klipy.results.length : 0)
        : savedFiltered.length > 0 ? savedFiltered.length : (fallbackShown && klipy.status === 'ready' ? klipy.results.length : 0);

    const focusCell = useCallback((i: number) => {
        const el = scrollRef.current?.querySelector<HTMLElement>(`[data-gif-index="${i}"]`);
        el?.focus();
        el?.scrollIntoView({ block: 'nearest' });
    }, []);

    const openMoveMenu = useCallback((gifId: string, anchor: HTMLElement) => {
        menuAnchorRef.current = anchor;
        setMenu({ kind: 'move', gifId });
    }, []);
    const openFolderMenu = useCallback((folderId: string, anchor: HTMLElement) => {
        menuAnchorRef.current = anchor;
        setMenu({ kind: 'folder', folderId });
    }, []);

    const onGridKey = useCallback((e: React.KeyboardEvent, index: number) => {
        if (showingKlipyGrid && (e.key === 's' || e.key === 'S') && klipy.status === 'ready') {
            e.preventDefault();
            const gif = klipy.results[index];
            if (gif) void handleToggleSaveKlipy(gif);
            return;
        }
        if (tab === 'saved' && !showingKlipyGrid) {
            const g = savedFiltered[index];
            if (g && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); void handleRemove(e, g.id); return; }
            if (g && (e.key === 'm' || e.key === 'M')) { e.preventDefault(); openMoveMenu(g.id, e.currentTarget as HTMLElement); return; }
        }
        const next = showingKlipyGrid
            ? nextGridIndex(index, e.key, itemCount, COLUMNS)
            : nextSectionedIndex(index, e.key, sectionSizes, COLUMNS);
        if (next === null) return;
        e.preventDefault();
        if (next === 'search') { searchRef.current?.focus(); return; }
        setFocusIndex(next);
        focusCell(next);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab, klipy, savedFiltered, sectionSizes, showingKlipyGrid, itemCount, focusCell, handleToggleSaveKlipy, openMoveMenu]);

    const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'ArrowDown' && itemCount > 0) {
            e.preventDefault();
            const i = Math.min(focusIndex, itemCount - 1);
            setFocusIndex(i);
            focusCell(i);
        } else if (e.key === 'Enter' && itemCount > 0) {
            // Enter in the box sends the first result, like Discord/Slack —
            // only once the results on screen belong to what's typed.
            e.preventDefault();
            const settled = queries.klipy.trim() === debouncedQuery;
            if (tab === 'klipy' && settled && klipy.status === 'ready') handleSendKlipy(klipy.results[0]);
            else if (tab === 'saved' && savedFiltered.length > 0) void handleSelectSaved(savedFiltered[0]);
            else if (fallbackShown && klipy.status === 'ready') handleSendKlipy(klipy.results[0]);
        }
    };

    const switchTab = (t: Tab) => {
        if (t === tab) return;
        setTab(t);
        setFocusIndex(0);
        scrollRef.current?.scrollTo({ top: 0 });
        requestAnimationFrame(() => searchRef.current?.focus());
    };

    const handleTurnOn = () => {
        setKlipyEnabled(true);
        requestAnimationFrame(() => searchRef.current?.focus());
    };
    const handleNotNow = () => {
        dismissKlipyNotice();
        switchTab('saved');
    };

    const onTabKey = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault();
            switchTab(tab === 'klipy' ? 'saved' : 'klipy');
            requestAnimationFrame(() => {
                containerRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
            });
        }
    };

    // ── Folders: jump, scroll-spy, drag and drop, menus, dialog ───────────
    const jumpToSection = (id: string) => {
        const find = () => scrollRef.current?.querySelector<HTMLElement>(`[data-gif-section="${CSS.escape(id)}"]`);
        const go = (el: HTMLElement | null | undefined) => {
            if (!el || !scrollRef.current) return;
            jumpLockRef.current = true;
            scrollRef.current.scrollTo({ top: el.offsetTop - 4, behavior: 'smooth' });
            setActiveSection(id);
        };
        const el = find();
        if (el) { go(el); return; }
        // Hidden by the search: clear it, then jump once the sections are back.
        setQueries(q => ({ ...q, saved: '' }));
        requestAnimationFrame(() => requestAnimationFrame(() => go(find())));
    };

    const onSavedScroll = () => {
        const root = scrollRef.current;
        if (!root || tab !== 'saved' || jumpLockRef.current) return;
        let current = FAV_SECTION;
        for (const el of root.querySelectorAll<HTMLElement>('[data-gif-section]')) {
            if (el.offsetTop - 8 <= root.scrollTop) current = el.dataset.gifSection ?? current;
        }
        // At the very bottom the last section is the one being looked at.
        if (root.scrollTop + root.clientHeight >= root.scrollHeight - 2) {
            const all = root.querySelectorAll<HTMLElement>('[data-gif-section]');
            if (all.length) current = all[all.length - 1].dataset.gifSection ?? current;
        }
        if (current !== activeSection) setActiveSection(current);
    };

    const dropProps = (target: string) => ({
        onDragOver: (e: React.DragEvent) => {
            if (!e.dataTransfer.types.includes(GIF_DRAG_TYPE)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (dragOver !== target) setDragOver(target);
        },
        onDragLeave: (e: React.DragEvent) => {
            if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setDragOver(d => (d === target ? null : d));
        },
        onDrop: (e: React.DragEvent) => {
            const id = e.dataTransfer.getData(GIF_DRAG_TYPE);
            setDragOver(null);
            if (!id) return;
            e.preventDefault();
            moveGifsToGifFolder([id], target === FAV_SECTION ? null : target);
        },
    });

    const railDropProps = (target: string) => {
        const p = dropProps(target);
        return {
            ...p,
            onDragOver: (e: React.DragEvent) => {
                if (!e.dataTransfer.types.includes(GIF_DRAG_TYPE)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOver !== `rail:${target}`) setDragOver(`rail:${target}`);
            },
            onDragLeave: () => setDragOver(d => (d === `rail:${target}` ? null : d)),
        };
    };

    const moveGif = (gifId: string, folderId: string | null) => {
        setMenu(null);
        moveGifsToGifFolder([gifId], folderId);
        const name = folderId ? folderNameById.get(folderId) : null;
        toast.push({ kind: 'success', message: name ? i18n.t('Moved to {name}', { name }) : i18n.t('Moved to Favorites') });
    };

    const removeFolder = (folderId: string) => {
        const name = folderNameById.get(folderId) ?? '';
        setMenu(null);
        deleteGifFolder(folderId);
        if (activeSection === folderId) setActiveSection(FAV_SECTION);
        toast.push({ kind: 'success', message: i18n.t('Folder “{name}” deleted. Its GIFs are back in Favorites.', { name }) });
        requestAnimationFrame(() => searchRef.current?.focus());
    };

    const menuGif = menu?.kind === 'move' ? gifs.find(g => g.id === menu.gifId) : undefined;
    const menuGifFolder = menuGif ? effectiveFolderId(menuGif.folderId, liveFolderIds) : null;
    const menuFolder = menu?.kind === 'folder' ? folders.find(f => f.id === menu.folderId) : undefined;

    // ── Render helpers ────────────────────────────────────────────────────
    const renderMessage = (icon: string, text: React.ReactNode, action?: React.ReactNode) => (
        <div className="gif-msg" role="status">
            <span style={{ fontSize: 30 }} aria-hidden>{icon}</span>
            <span style={{ fontSize: 13, lineHeight: 1.5 }}>{text}</span>
            {action}
        </div>
    );

    const retryButton = (
        <ClButton variant="ghost" size="sm" className="gif-import-btn" onClick={() => void loadKlipy(activeKlipyQuery, 1)}>
            {i18n.t('Try again')}</ClButton>
    );
    const toSavedButton = (
        <ClButton variant="ghost" size="sm" className="gif-import-btn" onClick={() => switchTab('saved')}>
            {i18n.t('Show favorites')}</ClButton>
    );

    const renderKlipy = () => {
        if (!configured) return renderMessage('🎞️', KLIPY_NOT_AVAILABLE_TEXT, toSavedButton);
        if (!klipyEnabled) {
            // The opt-in. Nothing has been sent to KLIPY at this point.
            return (
                <div className="gif-msg gif-optin" role="region" aria-label={i18n.t('Turn on GIF search')}>
                    <span style={{ fontSize: 13, lineHeight: 1.5, color: 'rgb(var(--cl-bright-rgb) / 0.7)' }}>{KLIPY_NOTICE_TEXT}</span>
                    <div style={{ display: 'flex', gap: 8 }}>
                        <ClButton variant="primary" size="sm" onClick={handleTurnOn}>
                            {i18n.t('Turn on')}</ClButton>
                        <ClButton variant="ghost" size="sm" className="gif-import-btn" onClick={handleNotNow}>
                            {i18n.t('Not now')}</ClButton>
                    </div>
                </div>
            );
        }
        if (!online) return renderMessage('📡', klipyErrorMessage('offline'), toSavedButton);
        if (klipy.status === 'error') {
            return renderMessage('⚠️', (
                <>
                    {klipyErrorMessage(klipy.kind)}
                    <span style={{ display: 'block', marginTop: 4, fontSize: 11, opacity: 0.6 }} data-testid="klipy-error-detail">
                        {klipy.detail}
                    </span>
                </>
            ), retryButton);
        }
        if (klipy.status === 'idle' || klipy.status === 'loading') {
            return (
                <div style={gridStyle} aria-busy="true" aria-label={i18n.t('Loading GIFs')}>
                    {Array.from({ length: 12 }, (_, i) => (
                        <div key={i} style={cellStyle}><span className="gif-skel" /></div>
                    ))}
                </div>
            );
        }
        if (klipy.results.length === 0) {
            return debouncedQuery
                ? renderMessage('🔍', <>{i18n.t('No GIFs found for “{debouncedQuery}”', { debouncedQuery })}</>)
                : renderMessage('🎞️', i18n.t('Nothing trending right now.'), retryButton);
        }
        return renderKlipyGrid(debouncedQuery ? i18n.t('KLIPY results for {debouncedQuery}', { debouncedQuery }) : i18n.t('Trending on KLIPY'));
    };

    /** KLIPY results as a grid, plus infinite-scroll sentinel and "more" row.
     *  Used by the KLIPY tab and by the Favorites-search fallback. */
    const renderKlipyGrid = (label: string) => {
        if (klipy.status !== 'ready') return null;
        return (
            <>
                <div style={gridStyle} role="grid" aria-label={label}>
                    {klipy.results.map((gif, i) => (
                        <KlipyCell
                            key={gif.slug}
                            gif={gif}
                            index={i}
                            focusable={i === Math.min(focusIndex, klipy.results.length - 1)}
                            saved={savedSlugs.has(gif.slug)}
                            onSend={handleSendKlipy}
                            onToggleSave={handleToggleSaveKlipy}
                            onGridKey={onGridKey}
                            onFocusIndex={setFocusIndex}
                        />
                    ))}
                </div>
                <div ref={sentinelRef} style={{ height: 1 }} />
                {klipy.loadingMore && <div className="gif-more"><span className="gif-spinner gif-spinner--sm" /> {' '}{i18n.t('Loading more…')}</div>}
                {klipy.moreError && (
                    <div className="gif-more">
                        {i18n.t('Couldn’t load more.')}{' '}
                        <button type="button" className="gif-link" onClick={retryMore}>{i18n.t('Retry')}</button>
                    </div>
                )}
            </>
        );
    };

    const renderSavedTile = (gif: FavoriteGif, i: number) => {
        const isRef = isKlipyRefEntry(gif);
        return (
            <div key={gif.id} className="gif-cell" role="gridcell" style={cellStyle}
                onContextMenu={e => { e.preventDefault(); openMoveMenu(gif.id, e.currentTarget as HTMLElement); }}>
                <button
                    type="button"
                    className="gif-cell-btn"
                    data-gif-index={i}
                    tabIndex={i === Math.min(focusIndex, savedFiltered.length - 1) ? 0 : -1}
                    onClick={() => handleSelectSaved(gif)}
                    onKeyDown={e => onGridKey(e, i)}
                    onFocus={() => setFocusIndex(i)}
                    draggable
                    onDragStart={e => {
                        e.dataTransfer.setData(GIF_DRAG_TYPE, gif.id);
                        e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => setDragOver(null)}
                    title={i18n.t('{value} — Enter to send, M to move to a folder, Delete to remove', { value: gif.label ?? (isRef ? 'KLIPY GIF' : gif.fileName) })}
                    aria-label={(isRef ? i18n.t('Send {value} (from KLIPY)', { value: gif.label ?? 'GIF' }) : i18n.t('Send {value}', { value: gif.label ?? 'GIF' }))}
                    aria-keyshortcuts="M Delete"
                    style={cellBtnStyle}
                >
                    {isRef ? (
                        <SavedKlipyThumb fav={gif} enabled={configured && klipyEnabled} online={online} />
                    ) : (
                        <SavedLocalThumb fav={gif} />
                    )}
                </button>
                {/* Move to a folder — top left; the remove bookmark is top right. */}
                <button
                    type="button"
                    onClick={e => { e.stopPropagation(); openMoveMenu(gif.id, e.currentTarget); }}
                    tabIndex={-1}
                    title={i18n.t('Move to folder')}
                    aria-label={i18n.t('Move to folder')}
                    aria-haspopup="menu"
                    className="gif-bookmark-btn gif-folder-btn"
                >
                    <FolderInput style={{ width: 12, height: 12 }} />
                </button>
                {/* Bookmark button — filled (already saved); hover reveals
                    it, click removes. Plain <button>, not ClButton —
                    ClButton's `style` prop lands on the outer wrapper span,
                    not the inner .cap that actually renders. Sizing/
                    position live in .gif-bookmark-btn (index.css). */}
                <button
                    type="button"
                    onClick={e => handleRemove(e, gif.id)}
                    disabled={removing === gif.id}
                    tabIndex={-1}
                    title={i18n.t('Remove from favorites')}
                    aria-label={i18n.t('Remove from favorites')}
                    className="gif-bookmark-btn gif-remove-btn"
                >
                    <Bookmark style={{ width: 12, height: 12, fill: 'currentColor' }} />
                </button>
            </div>
        );
    };

    /** Favorites search found nothing: say so, then KLIPY results under a
     *  divider — or, before the user has turned KLIPY on, the way to do it.
     *  Nothing is sent to KLIPY from here unless KLIPY is on. */
    const renderFallback = () => {
        const q = queries.saved.trim();
        let body: React.ReactNode = null;
        if (!configured) body = null;
        else if (!klipyEnabled) {
            body = (
                <div className="gif-fallback-note" role="region" aria-label={i18n.t('Turn on GIF search')}>
                    <span>{i18n.t('Turn on KLIPY to search for “{q}” there too. Your favorites search stays on this device.', { q })}</span>
                    <ClButton variant="primary" size="sm" onClick={handleTurnOn}>{i18n.t('Turn on')}</ClButton>
                </div>
            );
        } else if (!online) body = <div className="gif-fallback-note">{klipyErrorMessage('offline')}</div>;
        else if (!savedSettled || klipy.status === 'idle' || klipy.status === 'loading') {
            body = (
                <div style={gridStyle} aria-busy="true" aria-label={i18n.t('Loading GIFs')}>
                    {Array.from({ length: 6 }, (_, i) => <div key={i} style={cellStyle}><span className="gif-skel" /></div>)}
                </div>
            );
        } else if (klipy.status === 'error') {
            body = (
                <div className="gif-fallback-note" role="status">
                    <span>{klipyErrorMessage(klipy.kind)}</span>
                    {retryButton}
                </div>
            );
        } else if (klipy.results.length === 0) {
            body = <div className="gif-fallback-note" role="status">{i18n.t('No GIFs found for “{debouncedQuery}”', { debouncedQuery: q })}</div>;
        } else {
            body = renderKlipyGrid(i18n.t('KLIPY results for {debouncedQuery}', { debouncedQuery: q }));
        }
        return (
            <>
                <div className="gif-nomatch" role="status">{i18n.t('No favorites match “{search}”', { search: q })}</div>
                {configured && (
                    <>
                        <div className="gif-divider" role="separator" aria-label={i18n.t('Results from KLIPY')}>
                            <span>{i18n.t('From KLIPY')}</span>
                        </div>
                        {body}
                    </>
                )}
            </>
        );
    };

    const renderSaved = () => {
        if (gifs.length === 0 && folders.length === 0 && !search) {
            return renderMessage('🎞️', <>{(configured ? i18n.tx('No favorite GIFs yet.<br/>Click <strong>+</strong> to add a GIF from your device, or favorite one from KLIPY.', undefined, { br: () => <br />, strong: (chunks) => <strong style={{ color: 'rgb(var(--cl-bright-rgb) / 0.4)' }}>{chunks}</strong> }) : i18n.tx('No favorite GIFs yet.<br/>Click <strong>+</strong> to add a GIF from your device.', undefined, { br: () => <br />, strong: (chunks) => <strong style={{ color: 'rgb(var(--cl-bright-rgb) / 0.4)' }}>{chunks}</strong> }))}</>);
        }
        if (savedFiltered.length === 0 && search) return renderFallback();
        let flat = 0;
        return sections.map(sec => {
            const title = sec.folder ? sec.folder.name : i18n.t('Favorites');
            const start = flat;
            flat += sec.items.length;
            return (
                <section
                    key={sec.id}
                    data-gif-section={sec.id}
                    aria-label={title}
                    className={`gif-sec${dragOver === sec.id ? ' is-drop' : ''}`}
                    {...dropProps(sec.id)}
                >
                    <h3 className="gif-sec-head">
                        {sec.folder ? <span className="gif-sec-ico gif-folder-tile" aria-hidden>{folderInitials(sec.folder.name)}</span> : <Bookmark className="gif-sec-ico" style={{ width: 13, height: 13 }} aria-hidden />}
                        <span className="gif-sec-title">{title}</span>
                        <span className="gif-sec-count">{sec.items.length}</span>
                        {sec.folder && (
                            <button
                                type="button"
                                className="gif-sec-more"
                                aria-label={i18n.t('Folder options for {name}', { name: sec.folder.name })}
                                title={i18n.t('Folder options')}
                                aria-haspopup="menu"
                                onClick={e => openFolderMenu(sec.folder!.id, e.currentTarget)}
                            >
                                <MoreHorizontal style={{ width: 14, height: 14 }} />
                            </button>
                        )}
                    </h3>
                    {sec.items.length === 0 ? (
                        <div className="gif-sec-empty">
                            {sec.folder
                                ? i18n.t('Empty. Drag a favorite here, or use the folder button on a GIF.')
                                : i18n.t('Everything is in a folder. New favorites land here.')}
                        </div>
                    ) : (
                        <div style={gridStyle} role="grid" aria-label={title}>
                            {sec.items.map((gif, k) => renderSavedTile(gif, start + k))}
                        </div>
                    )}
                </section>
            );
        });
    };

    /** The folder rail: Favorites, each folder, then New folder. Like the
     *  sticker picker's rail; every button is also a drop target. */
    const renderRail = () => (
        <nav className="gif-rail" aria-label={i18n.t('Favorite folders')}>
            <button
                type="button"
                className={`gif-rail-btn${activeSection === FAV_SECTION ? ' on' : ''}${dragOver === `rail:${FAV_SECTION}` ? ' is-drop' : ''}`}
                title={i18n.t('Favorites')}
                aria-label={i18n.t('Favorites')}
                aria-current={activeSection === FAV_SECTION ? 'true' : undefined}
                onClick={() => jumpToSection(FAV_SECTION)}
                {...railDropProps(FAV_SECTION)}
            >
                <Bookmark style={{ width: 16, height: 16 }} />
            </button>
            {folders.map(f => (
                <button
                    key={f.id}
                    type="button"
                    className={`gif-rail-btn${activeSection === f.id ? ' on' : ''}${dragOver === `rail:${f.id}` ? ' is-drop' : ''}`}
                    title={f.name}
                    aria-label={f.name}
                    aria-current={activeSection === f.id ? 'true' : undefined}
                    onClick={() => jumpToSection(f.id)}
                    onContextMenu={e => { e.preventDefault(); openFolderMenu(f.id, e.currentTarget); }}
                    {...railDropProps(f.id)}
                >
                    <span className="gif-folder-tile" aria-hidden>{folderInitials(f.name)}</span>
                </button>
            ))}
            <span className="gif-rail-sep" aria-hidden />
            <button
                type="button"
                className="gif-rail-btn gif-rail-add"
                title={folders.length >= GIF_FOLDERS_MAX ? i18n.t('You can have up to {max} folders.', { max: GIF_FOLDERS_MAX }) : i18n.t('New folder')}
                aria-label={i18n.t('New folder')}
                disabled={folders.length >= GIF_FOLDERS_MAX}
                onClick={() => setNameDialog({ mode: 'create', moveIds: [] })}
            >
                <FolderPlus style={{ width: 16, height: 16 }} />
            </button>
        </nav>
    );

    const klipyInputDisabled = tab === 'klipy' && !(configured && klipyEnabled);

    // ── Render ────────────────────────────────────────────────────────────
    return createPortal(
        <>
        <div
            ref={containerRef}
            role="dialog"
            aria-label={i18n.t('GIF picker')}
            data-cl-picker=""
            style={{
                ...popoverStyle,
                display:        'flex',
                flexDirection:  'column',
                overflow:       'hidden',
            }}
            onClick={e => e.stopPropagation()}
        >
            {/* ── Header: tabs, then search (+ import on Saved) ─────────── */}
            <div style={{ padding: '8px 10px', borderBottom: '1px solid rgb(var(--cl-bright-rgb) / 0.07)', flexShrink: 0 }}>
                <div role="tablist" aria-label={i18n.t('GIF source')} className="gif-tabs" onKeyDown={onTabKey}>
                    {([['saved', gifs.length ? `${i18n.t('Favorites')} · ${gifs.length}` : i18n.t('Favorites')], ['klipy', 'KLIPY']] as const).map(([t, label]) => (
                        <button
                            key={t}
                            type="button"
                            role="tab"
                            id={`gif-tab-${t}`}
                            aria-selected={tab === t}
                            aria-controls="gif-tabpanel"
                            tabIndex={tab === t ? 0 : -1}
                            className={`gif-tab${tab === t ? ' on' : ''}`}
                            onClick={() => switchTab(t)}
                        >
                            {label}
                        </button>
                    ))}
                </div>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'stretch', gap: 6, marginTop: 8 }}>
                    <div style={{ position: 'relative', flex: 1 }}>
                        <ClSearch
                            ref={searchRef}
                            icon={<Search style={{ width: 14, height: 14 }} />}
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                            onKeyDown={onSearchKey}
                            // "Search KLIPY" is a REQUIRED attribution string per
                            // KLIPY's guidelines — keep it verbatim.
                            placeholder={tab === 'klipy' ? i18n.tDynamic(KLIPY_SEARCH_PLACEHOLDER) : i18n.t('Search your favorites')}
                            maxLength={tab === 'klipy' ? KLIPY_MAX_QUERY_LENGTH : undefined}
                            disabled={klipyInputDisabled}
                            aria-label={tab === 'klipy' ? i18n.tDynamic(KLIPY_SEARCH_PLACEHOLDER) : i18n.t('Search your favorites')}
                            autoFocus
                            className="gif-search-input"
                        />
                        {search && (
                            <ClButton
                                icon
                                variant="ghost"
                                size="sm"
                                onClick={() => { setSearch(''); searchRef.current?.focus(); }}
                                aria-label={i18n.t('Clear search')}
                                className="gif-clear-btn"
                                style={{ position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)' }}
                            >
                                <X style={{ width: 12, height: 12 }} />
                            </ClButton>
                        )}
                    </div>
                    {tab === 'saved' && (
                        <ClButton
                            icon
                            variant="ghost"
                            size="sm"
                            onClick={handleImport}
                            disabled={loading}
                            loading={loading}
                            tooltip={i18n.t('Add GIF from file')}
                            className="gif-import-btn"
                            style={{ flexShrink: 0 }}
                        >
                            <Plus style={{ width: 15, height: 15 }} />
                        </ClButton>
                    )}
                </div>
            </div>

            {/* ── Body: folder rail (Favorites) + grid ─────────────────── */}
            <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
                {tab === 'saved' && renderRail()}
                <div
                    ref={scrollRef}
                    data-gif-scroll
                    id="gif-tabpanel"
                    role="tabpanel"
                    aria-labelledby={`gif-tab-${tab}`}
                    onScroll={onSavedScroll}
                    onWheel={() => { jumpLockRef.current = false; }}
                    onPointerDown={() => { jumpLockRef.current = false; }}
                    onKeyDown={() => { jumpLockRef.current = false; }}
                    style={{ position: 'relative', flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: tab === 'saved' ? '0 8px 8px' : 8, minHeight: 0, minWidth: 0 }}
                >
                    {tab === 'klipy' ? renderKlipy() : renderSaved()}
                </div>
            </div>

            {/* ── Footer ───────────────────────────────────────────────── */}
            <div className="gif-footer">
                {tab === 'klipy' || (fallbackActive && savedFiltered.length === 0)
                    ? <>{i18n.tx('Powered by <strong>KLIPY</strong>', undefined, { strong: (chunks) => <strong>{chunks}</strong> })}</>
                    : <>{(syncing ? i18n.t('{count, plural, one {# GIF · encrypted on your device · syncing…} other {# GIFs · encrypted on your device · syncing…}}', { count: gifs.length }) : i18n.t('{count, plural, one {# GIF · encrypted on your device} other {# GIFs · encrypted on your device}}', { count: gifs.length }))}</>}
            </div>

            {/* Local styles — portal content can't use Tailwind here. */}
            <style>{`
                .gif-cell:hover { background: rgb(var(--cl-bright-rgb) / 0.09) !important; }
                .gif-cell-btn:focus-visible { outline: 2px solid rgb(var(--cl-lume-rgb) / 0.9); outline-offset: -2px; border-radius: 6px; }
                .gif-cell:focus-within .gif-bookmark-btn { opacity: 1; }
                .gif-remove-btn:hover { background: rgba(220,38,38,0.75) !important; }
                .gif-save-btn:hover { background: rgb(var(--cl-lume-rgb) / 0.75) !important; color: #0b0d10; }
                .gif-cell.is-saved .gif-save-btn { opacity: 1; background: rgb(var(--cl-lume-rgb) / 0.85); color: #0b0d10; }
                .gif-cell.is-saved .gif-save-btn:hover { background: rgba(220,38,38,0.75) !important; color: #fff; }
                /* The kit's .inp is navy (--surface); this popover is neutral
                   gray (#1e2024), so the search field matches it instead of
                   standing out as a blue bar. Focus stays neutral too. */
                .gif-search-input.inp {
                    background: rgb(var(--cl-bright-rgb) / 0.06) !important;
                    border-color: rgb(var(--cl-bright-rgb) / 0.10) !important;
                }
                .gif-search-input.inp:focus {
                    background: rgb(var(--cl-bright-rgb) / 0.08) !important;
                    border-color: rgb(var(--cl-bright-rgb) / 0.32) !important;
                    box-shadow: 0 0 0 3px rgb(var(--cl-bright-rgb) / 0.07) !important;
                    animation: none !important;
                }
                .srch:focus-within > svg { stroke: rgb(var(--cl-bright-rgb) / 0.7) !important; }
                /* ClButton's ghost variant defaults to --surface/--border
                   (navy), tuned for the app's navy chrome. This popover is a
                   neutral gray (#1e2024), so match the search input's own
                   rgba-white resting/hover treatment instead. */
                /* The search field's clear (X) button: the kit's ghost button is
                   navy/teal; here it's a quiet gray to match the neutral field. */
                .gif-clear-btn .cap {
                    background-color: transparent !important;
                    box-shadow: none !important;
                    color: rgb(var(--cl-bright-rgb) / 0.5) !important;
                }
                .gif-clear-btn .cap svg { stroke: currentColor !important; }
                .gif-clear-btn .cap:hover {
                    background-color: rgb(var(--cl-bright-rgb) / 0.10) !important;
                    color: rgb(var(--cl-bright-rgb) / 0.85) !important;
                }
                .gif-import-btn .cap {
                    background-color: rgb(var(--cl-bright-rgb) / 0.07) !important;
                    box-shadow: inset 0 0 0 1.5px rgb(var(--cl-bright-rgb) / 0.10) !important;
                }
                .gif-import-btn .cap:hover {
                    box-shadow: inset 0 0 0 1.5px rgb(var(--cl-lume-rgb) / 0.65) !important;
                }
                .gif-tabs { display: flex; gap: 4px; }
                .gif-tab {
                    all: unset; cursor: pointer;
                    padding: 4px 10px; border-radius: 6px;
                    font-size: 12px; font-weight: 700; letter-spacing: 0.01em;
                    color: rgb(var(--cl-bright-rgb) / 0.45);
                }
                .gif-tab:hover { color: rgb(var(--cl-bright-rgb) / 0.75); background: rgb(var(--cl-bright-rgb) / 0.05); }
                .gif-tab.on { color: var(--cl-bright); background: rgb(var(--cl-bright-rgb) / 0.09); }
                .gif-tab:focus-visible { outline: 2px solid rgb(var(--cl-lume-rgb) / 0.9); outline-offset: 1px; }
                .gif-msg {
                    display: flex; flex-direction: column; align-items: center; justify-content: center;
                    height: 100%; gap: 12px; padding: 0 24px; text-align: center;
                    color: rgb(var(--cl-bright-rgb) / 0.35);
                }
                .gif-skel {
                    display: block; width: 100%; height: 100%;
                    background: linear-gradient(90deg, rgb(var(--cl-bright-rgb) / 0.03), rgb(var(--cl-bright-rgb) / 0.08), rgb(var(--cl-bright-rgb) / 0.03));
                    background-size: 200% 100%;
                    animation: gif-shimmer 1.2s ease-in-out infinite;
                }
                .gif-skel--still { animation: none; }
                .gif-ref-tile {
                    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
                    width: 100%; height: 100%; padding: 6px; box-sizing: border-box;
                    color: rgb(var(--cl-bright-rgb) / 0.45); font-size: 10.5px; text-align: center;
                }
                .gif-ref-badge {
                    font-size: 9.5px; font-weight: 800; letter-spacing: 0.05em;
                    padding: 1px 5px; border-radius: 4px; background: rgb(var(--cl-bright-rgb) / 0.08);
                }
                .gif-ref-title { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
                @keyframes gif-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
                .gif-spinner {
                    width: 20px; height: 20px; border-radius: 50%;
                    border: 2px solid rgb(var(--cl-bright-rgb) / 0.25); border-top-color: var(--cl-bright);
                    animation: spin 0.8s linear infinite; display: inline-block;
                }
                .gif-spinner--sm { width: 11px; height: 11px; border-width: 1.5px; }
                .gif-more {
                    display: flex; align-items: center; justify-content: center; gap: 6px;
                    padding: 8px 0 2px; font-size: 11.5px; color: rgb(var(--cl-bright-rgb) / 0.35);
                }
                .gif-link { all: unset; cursor: pointer; color: rgb(var(--cl-lume-rgb) / 0.9); text-decoration: underline; }
                .gif-footer {
                    flex-shrink: 0; border-top: 1px solid rgb(var(--cl-bright-rgb) / 0.07);
                    padding: 5px 12px; font-size: 11px; color: rgb(var(--cl-bright-rgb) / 0.25);
                    text-align: center; user-select: none;
                }
                .gif-footer strong { color: rgb(var(--cl-bright-rgb) / 0.45); font-weight: 800; letter-spacing: 0.02em; }
                @media (prefers-reduced-motion: reduce) {
                    .gif-skel, .gif-spinner { animation: none; }
                }
                /* ── Folder rail: the sticker picker's rail, in this popover's neutral palette ── */
                .gif-rail {
                    display: flex; flex-direction: column; align-items: center; gap: 4px;
                    width: 48px; flex-shrink: 0; padding: 8px 6px; box-sizing: border-box;
                    border-right: 1px solid rgb(var(--cl-bright-rgb) / 0.07);
                    overflow-y: auto; overflow-x: hidden; scrollbar-width: none;
                }
                .gif-rail::-webkit-scrollbar { display: none; }
                .gif-rail-btn {
                    all: unset; box-sizing: border-box; cursor: pointer; flex-shrink: 0;
                    width: 32px; height: 32px; border-radius: 8px;
                    display: flex; align-items: center; justify-content: center;
                    color: rgb(var(--cl-bright-rgb) / 0.5);
                    transition: background .12s ease, color .12s ease, box-shadow .12s ease;
                }
                .gif-rail-btn:hover { background: rgb(var(--cl-bright-rgb) / 0.07); color: rgb(var(--cl-bright-rgb) / 0.85); }
                .gif-rail-btn.on { background: rgb(var(--cl-bright-rgb) / 0.10); color: var(--cl-bright); }
                .gif-rail-btn.is-drop { box-shadow: inset 0 0 0 2px rgb(var(--cl-lume-rgb) / 0.85); background: rgb(var(--cl-lume-rgb) / 0.12); }
                .gif-rail-btn:focus-visible { outline: 2px solid rgb(var(--cl-lume-rgb) / 0.9); outline-offset: 1px; }
                .gif-rail-btn:disabled { opacity: .35; cursor: default; }
                .gif-rail-sep { width: 20px; height: 1px; flex-shrink: 0; margin: 2px 0; background: rgb(var(--cl-bright-rgb) / 0.10); }
                .gif-folder-tile {
                    display: inline-flex; align-items: center; justify-content: center;
                    width: 26px; height: 26px; border-radius: 7px; flex-shrink: 0;
                    background: rgb(var(--cl-bright-rgb) / 0.09);
                    color: rgb(var(--cl-bright-rgb) / 0.8);
                    font-size: 10.5px; font-weight: 800; letter-spacing: 0.02em; line-height: 1;
                    overflow: hidden; white-space: nowrap;
                }
                .gif-rail-btn.on .gif-folder-tile { background: rgb(var(--cl-lume-rgb) / 0.22); color: var(--cl-bright); }
                .gif-folder-tile--sm { width: 18px; height: 18px; border-radius: 5px; font-size: 8.5px; }
                /* ── Sections (Favorites, each folder) ── */
                .gif-sec { border-radius: 8px; }
                .gif-sec.is-drop { box-shadow: inset 0 0 0 2px rgb(var(--cl-lume-rgb) / 0.6); background: rgb(var(--cl-lume-rgb) / 0.05); }
                .gif-sec-head {
                    position: sticky; top: 0; z-index: 2;
                    display: flex; align-items: center; gap: 6px; margin: 0;
                    padding: 8px 2px 6px; background: var(--cl-picker-bg);
                    font-size: 11px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase;
                    color: rgb(var(--cl-bright-rgb) / 0.45);
                }
                .gif-sec-ico { flex-shrink: 0; }
                .gif-sec-head .gif-folder-tile { width: 18px; height: 18px; border-radius: 5px; font-size: 8.5px; text-transform: none; letter-spacing: 0; }
                .gif-sec-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
                .gif-sec-count { font-weight: 600; color: rgb(var(--cl-bright-rgb) / 0.3); }
                .gif-sec-more {
                    all: unset; cursor: pointer; margin-left: auto; flex-shrink: 0;
                    display: flex; align-items: center; justify-content: center;
                    width: 22px; height: 20px; border-radius: 5px;
                    color: rgb(var(--cl-bright-rgb) / 0.45);
                }
                .gif-sec-more:hover { background: rgb(var(--cl-bright-rgb) / 0.08); color: rgb(var(--cl-bright-rgb) / 0.85); }
                .gif-sec-more:focus-visible { outline: 2px solid rgb(var(--cl-lume-rgb) / 0.9); outline-offset: 1px; }
                .gif-sec-empty { padding: 2px 2px 12px; font-size: 12px; line-height: 1.45; color: rgb(var(--cl-bright-rgb) / 0.38); }
                .gif-sec + .gif-sec { margin-top: 2px; }
                .gif-folder-btn { top: 4px; left: 4px; right: auto; }
                .gif-folder-btn:hover { background: rgb(var(--cl-bright-rgb) / 0.22) !important; }
                /* ── Favorites search → KLIPY fallback ── */
                .gif-nomatch { padding: 14px 4px 4px; font-size: 12.5px; text-align: center; color: rgb(var(--cl-bright-rgb) / 0.45); }
                .gif-divider {
                    display: flex; align-items: center; gap: 8px; margin: 10px 2px 8px;
                    font-size: 10.5px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase;
                    color: rgb(var(--cl-bright-rgb) / 0.35);
                }
                .gif-divider::before, .gif-divider::after { content: ''; flex: 1; height: 1px; background: rgb(var(--cl-bright-rgb) / 0.10); }
                .gif-fallback-note {
                    display: flex; flex-direction: column; align-items: center; gap: 10px;
                    padding: 6px 12px 10px; font-size: 12px; line-height: 1.5; text-align: center;
                    color: rgb(var(--cl-bright-rgb) / 0.5);
                }
                /* Light: the popover is a white card; faint ink-alpha text needs more weight to stay legible. */
                :root[data-scheme="light"] .gif-sec-head, :root[data-scheme="light"] .gif-sec-empty, :root[data-scheme="light"] .gif-nomatch,
                :root[data-scheme="light"] .gif-divider, :root[data-scheme="light"] .gif-fallback-note { color: var(--cl-muted); }
                :root[data-scheme="light"] .gif-sec-count { color: var(--cl-faint); }
                :root[data-scheme="light"] .gif-rail, :root[data-scheme="light"] .gif-sec-head { border-color: var(--cl-border); }
                :root[data-scheme="light"] .gif-rail-btn { color: var(--cl-muted); }
                :root[data-scheme="light"] .gif-rail-btn.on { color: var(--cl-text); background: var(--cl-surface); }
                :root[data-scheme="light"] .gif-folder-tile { color: var(--cl-text); }
                :root[data-scheme="light"] .gif-rail-btn.on .gif-folder-tile { background: rgb(var(--cl-lume-rgb) / 0.28); color: var(--cl-text); }
                :root[data-scheme="light"] .gif-rail-btn:focus-visible, :root[data-scheme="light"] .gif-sec-more:focus-visible { outline-color: var(--cl-lume-text); }
                :root[data-scheme="light"] .gif-msg, :root[data-scheme="light"] .gif-more { color: var(--cl-faint); }
                :root[data-scheme="light"] .gif-footer { color: var(--cl-faint); border-top-color: var(--cl-border); }
                :root[data-scheme="light"] .gif-footer strong { color: var(--cl-muted); }
                :root[data-scheme="light"] .gif-tab { color: var(--cl-muted); }
                :root[data-scheme="light"] .gif-tab:hover { color: var(--cl-text); }
                :root[data-scheme="light"] .gif-tab.on { color: var(--cl-text); background: var(--cl-surface); }
                :root[data-scheme="light"] .gif-clear-btn .cap { color: var(--cl-muted) !important; }
                :root[data-scheme="light"] .gif-clear-btn .cap:hover { color: var(--cl-text) !important; }
                :root[data-scheme="light"] .gif-search-input.inp { background: var(--cl-surface) !important; border-color: var(--cl-border-strong) !important; }
                :root[data-scheme="light"] .gif-search-input.inp:focus { border-color: var(--cl-lume-text) !important; box-shadow: 0 0 0 3px rgb(var(--cl-lume-rgb) / 0.25) !important; }
                :root[data-scheme="light"] .srch:focus-within > svg { stroke: var(--cl-lume-text) !important; }
                :root[data-scheme="light"] .gif-import-btn .cap { background-color: var(--cl-surface) !important; box-shadow: inset 0 0 0 1.5px var(--cl-border-strong) !important; }
                :root[data-scheme="light"] .gif-link { color: var(--cl-lume-text); }
                :root[data-scheme="light"] .gif-cell-btn:focus-visible, :root[data-scheme="light"] .gif-tab:focus-visible { outline-color: var(--cl-lume-text); }
                :root[data-scheme="light"] .gif-skel { background: linear-gradient(90deg, rgb(var(--cl-bright-rgb) / 0.04), rgb(var(--cl-bright-rgb) / 0.10), rgb(var(--cl-bright-rgb) / 0.04)); background-size: 200% 100%; }
                :root[data-scheme="light"] .gif-spinner { border-color: rgb(var(--cl-bright-rgb) / 0.2); border-top-color: var(--cl-lume-text); }
                @keyframes spin { to { transform: rotate(360deg); } }
            `}</style>
        </div>

        {/* ── Move-to-folder menu (a GIF) ─────────────────────────────── */}
        <ClMenu
            open={menu?.kind === 'move' && !!menuGif}
            onClose={() => setMenu(null)}
            anchorRef={menuAnchorRef}
            label={i18n.t('Move to folder')}
            focusFirst
            contentWidth={220}
            className="gif-folder-menu"
        >
            <ClMenuLabel>{i18n.t('Move to folder')}</ClMenuLabel>
            <ClMenuItem role="menuitemcheckbox" checked={menuGifFolder === null} icon={<Bookmark size={14} />}
                onSelect={() => menuGif && moveGif(menuGif.id, null)}>
                {i18n.t('Favorites (no folder)')}
            </ClMenuItem>
            {folders.map(f => (
                <ClMenuItem key={f.id} role="menuitemcheckbox" checked={menuGifFolder === f.id}
                    icon={<span className="gif-folder-tile gif-folder-tile--sm">{folderInitials(f.name)}</span>}
                    onSelect={() => menuGif && moveGif(menuGif.id, f.id)}>
                    {f.name}
                </ClMenuItem>
            ))}
            <ClMenuSeparator />
            <ClMenuItem icon={<FolderPlus size={14} />} disabled={folders.length >= GIF_FOLDERS_MAX}
                onSelect={() => { const id = menuGif?.id; setMenu(null); setNameDialog({ mode: 'create', moveIds: id ? [id] : [] }); }}>
                {i18n.t('New folder…')}
            </ClMenuItem>
        </ClMenu>

        {/* ── Folder menu (rename / delete) ───────────────────────────── */}
        <ClMenu
            open={menu?.kind === 'folder' && !!menuFolder}
            onClose={() => setMenu(null)}
            anchorRef={menuAnchorRef}
            label={i18n.t('Folder options')}
            focusFirst
            align="end"
            contentWidth={200}
        >
            <ClMenuItem icon={<Pencil size={14} />}
                onSelect={() => { if (!menuFolder) return; setMenu(null); setNameDialog({ mode: 'rename', folderId: menuFolder.id, initial: menuFolder.name }); }}>
                {i18n.t('Rename folder')}
            </ClMenuItem>
            <ClMenuItem danger icon={<Trash2 size={14} />}
                description={i18n.t('Its GIFs go back to Favorites.')}
                onSelect={() => menuFolder && removeFolder(menuFolder.id)}>
                {i18n.t('Delete folder')}
            </ClMenuItem>
        </ClMenu>

        {nameDialog && (
            <FolderNameDialog
                dialog={nameDialog}
                onClose={() => { setNameDialog(null); requestAnimationFrame(() => searchRef.current?.focus()); }}
                onDone={(folderId) => {
                    setNameDialog(null);
                    if (folderId) {
                        // Show the new folder once it is drawn.
                        requestAnimationFrame(() => requestAnimationFrame(() => jumpToSection(folderId)));
                    }
                    requestAnimationFrame(() => searchRef.current?.focus());
                }}
            />
        )}
        </>,
        document.body,
    );
};

// ── New folder / rename dialog ───────────────────────────────────────────────

const FolderNameDialog: React.FC<{
    dialog: NameDialog;
    onClose: () => void;
    /** Called after a successful save; the folder id for a new folder. */
    onDone: (newFolderId: string | null) => void;
}> = ({ dialog, onClose, onDone }) => {
    const [name, setName] = useState(dialog.mode === 'rename' ? dialog.initial : '');
    const [error, setError] = useState('');
    const inputRef = useRef<HTMLInputElement>(null);
    useEffect(() => { requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.select(); }); }, []);
    const creating = dialog.mode === 'create';
    const title = creating ? i18n.t('New folder') : i18n.t('Rename folder');

    const save = () => {
        try {
            if (dialog.mode === 'create') {
                const f = createGifFolder(name, dialog.moveIds);
                onDone(f.id);
            } else {
                renameGifFolder(dialog.folderId, name);
                onDone(null);
            }
        } catch (e) {
            const msg = (e as Error)?.message;
            setError(msg === 'empty' || msg === 'duplicate' || msg === 'full'
                ? folderProblemText(msg)
                : i18n.t('Couldn’t save the folder. Please try again.'));
        }
    };

    return (
        <ClModal open onClose={onClose} width={380} label={title} cardClassName="dlg-card" overlayStyle={{ zIndex: 10000 }}>
            <DialogHeader
                icon={<FolderPlus size={18} />}
                title={title}
                subtitle={creating
                    ? (dialog.moveIds.length ? i18n.t('The GIF goes into the new folder. Folders sync, encrypted, to your other devices.') : i18n.t('Folders sync, encrypted, to your other devices.'))
                    : undefined}
            />
            <DialogBody>
                <form onSubmit={e => { e.preventDefault(); save(); }}>
                    <ClInput
                        ref={inputRef}
                        value={name}
                        onChange={e => { setName(e.target.value); setError(''); }}
                        placeholder={i18n.t('Folder name')}
                        aria-label={i18n.t('Folder name')}
                        maxLength={GIF_FOLDER_NAME_MAX}
                        error={!!error}
                    />
                    {error && <DialogError>{error}</DialogError>}
                </form>
            </DialogBody>
            <DialogFooter>
                <ClButton variant="ghost" size="sm" onClick={onClose}>{i18n.t('Cancel')}</ClButton>
                <ClButton size="sm" onClick={save} disabled={!name.trim()}>{creating ? i18n.t('Create folder') : i18n.t('Save')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};

export default GifPicker;
