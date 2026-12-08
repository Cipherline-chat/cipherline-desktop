import React, { useEffect, useRef, useState } from 'react';
import { SmilePlus, Pencil, Trash2, ChevronLeft, ChevronRight, Sticker as StickerIcon } from 'lucide-react';
import { AddStickerDialog } from '../../stickers/AddStickerDialog';
import { usePersonalStickerLibrary } from '../../../hooks/usePersonalStickers';
import { ClButton, ClConfirm, ClInput } from '../../cl';
import { PersonalEmojiImage } from '../../PersonalEmoji';
import { AddEmojiDialog } from './AddEmojiDialog';
import { MyEmojiBulkDialog } from '../../emoji/MyEmojiBulkDialog';
import { SettingsDisclosure } from '../SettingsDisclosure';
import '../../../styles/settings-ui.css';
import { usePersonalEmojiLibrary } from '../../../hooks/usePersonalEmojis';
import { useEscape } from '../../../hooks/useEscape';
import { personalEmojis, personalStickers } from '../../../utils/personalEmoji/service';
import { PERSONAL_EMOJI_LIBRARY_MAX, isPersonalEmojiName } from '../../../utils/personalEmoji/token';
import { sanitizeEmojiNameInput } from '../../../utils/emojiNames';
import { emojiFileProblem } from '../../../utils/personalEmoji/pickFile';
import type { LibraryError } from '../../../utils/personalEmoji/library';
import * as i18n from '../../../i18n';

/**
 * Settings > Activity & Style > Style > My Emojis (this file was the whole
 * Personalize pane until it merged with Connections, 2026-10-28; the pane is
 * ActivityStylePane now). My Emojis shows its first two rows and folds the
 * rest under "Show all".
 *
 * My Emojis: up to 100, free for everyone, usable in every chat and as
 * reactions. Add from any picture (shrunk on this computer), rename, reorder
 * (drag, or the arrow buttons / Alt+Left and Alt+Right), delete.
 */

const ERROR_TEXT: Record<LibraryError, string> = {
    get full() { return i18n.t('You can have {PERSONAL_EMOJI_LIBRARY_MAX} emojis. Remove one first.', { PERSONAL_EMOJI_LIBRARY_MAX }); },
    get duplicate_name() { return i18n.t('You already have an emoji with that name.'); },
    get invalid_name() { return i18n.t('Names are 2 to 32 characters: lowercase letters, numbers and underscores.'); },
    get not_found() { return i18n.t('That emoji is gone.'); },
};

/** My stickers (2026-11-22) is the same card over the sticker library: same
 *  keyboard model, reorder, rename, remove; bigger tiles, sticker wording. */
const STICKER_ERROR_TEXT: Record<LibraryError, string> = {
    get full() { return i18n.t('You can have {PERSONAL_EMOJI_LIBRARY_MAX} stickers. Remove one first.', { PERSONAL_EMOJI_LIBRARY_MAX }); },
    get duplicate_name() { return i18n.t('You already have a sticker with that name.'); },
    invalid_name: ERROR_TEXT.invalid_name,
    get not_found() { return i18n.t('That sticker is gone.'); },
};

export const MyStickersCard: React.FC = () => <MyEmojisCard kind="sticker" />;

export const MyEmojisCard: React.FC<{ kind?: 'emoji' | 'sticker' }> = ({ kind = 'emoji' }) => {
    const sticker = kind === 'sticker';
    const { entries: emojiEntries } = usePersonalEmojiLibrary();
    const stickerEntries = usePersonalStickerLibrary();
    const entries = sticker ? stickerEntries : emojiEntries;
    const lib = sticker ? personalStickers() : personalEmojis();
    const errorText = sticker ? STICKER_ERROR_TEXT : ERROR_TEXT;
    const noun = sticker ? i18n.t('sticker') : i18n.t('emoji');
    const label = (n: string) => (sticker ? n : `:${n}:`);
    const tile = sticker ? 112 : 76;
    const img = sticker ? 88 : 44;
    const fileRef = useRef<HTMLInputElement>(null);
    const gridRef = useRef<HTMLDivElement>(null);

    const [pending, setPending] = useState<File | null>(null);
    const [bulkFiles, setBulkFiles] = useState<File[] | null>(null);
    const [pickError, setPickError] = useState('');
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [activeId, setActiveId] = useState<string | null>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState('');
    const [actionError, setActionError] = useState('');
    const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
    const [dragId, setDragId] = useState<string | null>(null);
    const [dropIdx, setDropIdx] = useState<number | null>(null);
    const [dropActive, setDropActive] = useState(false);
    const [announce, setAnnounce] = useState('');
    const [expanded, setExpanded] = useState(false);
    const [cols, setCols] = useState(8);

    // Escape cancels an open rename before it can close the whole Settings screen.
    useEscape(() => { setRenaming(null); setActionError(''); }, renaming !== null);

    const full = entries.length >= PERSONAL_EMOJI_LIBRARY_MAX;
    const selected = entries.find(e => e.id === selectedId) ?? null;

    // Two rows by default: the column count follows the grid's width (76px tiles, 8px gaps).
    const hasEntries = entries.length > 0;
    useEffect(() => {
        const el = gridRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return;
        const ro = new ResizeObserver(() => setCols(Math.max(1, Math.floor((el.clientWidth + 8) / (tile + 8)))));
        ro.observe(el);
        return () => ro.disconnect();
    }, [hasEntries, tile]);
    const limit = cols * 2;
    const visible = expanded ? entries : entries.slice(0, limit);
    const tabbableId = (visible.find(e => e.id === activeId) ?? visible[0])?.id;

    // One picture keeps the single dialog (shape, live preview); two or more open the review list.
    const chooseFiles = (list: FileList | File[] | null | undefined) => {
        setPickError('');
        const files = Array.from(list ?? []);
        if (files.length === 0 || full) return;
        if (files.length > 1) { setBulkFiles(files); return; }
        const problem = emojiFileProblem(files[0]);
        if (problem) { setPickError(problem); return; }
        setPending(files[0]);
    };

    const startRename = (id: string) => {
        const e = entries.find(x => x.id === id);
        if (!e) return;
        setRenaming(id); setRenameValue(e.name); setActionError('');
    };
    const commitRename = () => {
        if (!renaming) return;
        const res = lib.rename(renaming, renameValue);
        if (res.ok) { setRenaming(null); setActionError(''); setAnnounce(i18n.t('Renamed to {renameValue}', { renameValue })); }
        else setActionError(errorText[res.error]);
    };

    const move = (id: string, delta: number) => {
        const idx = entries.findIndex(e => e.id === id);
        if (idx < 0) return;
        const to = idx + delta;
        if (to < 0 || to >= entries.length) return;
        lib.move(id, to);
        setAnnounce(i18n.t('Moved to position {value} of {count}', { value: to + 1, count: entries.length }));
        requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`[data-emoji-id="${id}"]`)?.focus());
    };

    const doDelete = (id: string) => {
        const idx = entries.findIndex(e => e.id === id);
        const name = entries[idx]?.name;
        lib.remove(id);
        setConfirmDelete(null); setSelectedId(null);
        const next = entries[idx + 1] ?? entries[idx - 1];
        setActiveId(next?.id ?? null);
        setAnnounce(i18n.t('Removed {value}', { value: name ?? noun }));
        requestAnimationFrame(() => (next ? gridRef.current?.querySelector<HTMLElement>(`[data-emoji-id="${next.id}"]`) : fileRef.current)?.focus());
    };

    /** Columns currently laid out, for Up/Down arrow movement. */
    const columns = () => {
        const tiles = gridRef.current?.querySelectorAll<HTMLElement>('[data-emoji-id]');
        if (!tiles || tiles.length < 2) return 1;
        const top = tiles[0].offsetTop;
        let n = 0;
        for (const t of tiles) { if (t.offsetTop !== top) break; n++; }
        return Math.max(1, n);
    };

    const onTileKeyDown = (e: React.KeyboardEvent, id: string, idx: number) => {
        const focusIdx = (i: number) => {
            const at = Math.max(0, Math.min(entries.length - 1, i));
            const target = entries[at];
            if (!target) return;
            setActiveId(target.id);
            const focusIt = () => gridRef.current?.querySelector<HTMLElement>(`[data-emoji-id="${target.id}"]`)?.focus();
            // Arrowing past the visible rows opens the rest, so keyboard users never hit a wall.
            if (at >= visible.length) { setExpanded(true); requestAnimationFrame(focusIt); } else focusIt();
        };
        if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); move(id, e.key === 'ArrowLeft' ? -1 : 1); return; }
        switch (e.key) {
            case 'ArrowRight': e.preventDefault(); focusIdx(idx + 1); break;
            case 'ArrowLeft': e.preventDefault(); focusIdx(idx - 1); break;
            case 'ArrowDown': e.preventDefault(); focusIdx(idx + columns()); break;
            case 'ArrowUp': e.preventDefault(); focusIdx(idx - columns()); break;
            case 'Home': e.preventDefault(); focusIdx(0); break;
            case 'End': e.preventDefault(); focusIdx(entries.length - 1); break;
            case 'F2': e.preventDefault(); setSelectedId(id); startRename(id); break;
            case 'Delete': case 'Backspace': e.preventDefault(); setConfirmDelete(id); break;
            default: break;
        }
    };

    return (
        <SettingsDisclosure
            id={sticker ? 'personalize.stickers' : 'personalize.emojis'} variant="card" defaultOpen title={sticker ? i18n.t('My stickers') : i18n.t('My Emojis')}
            summary={entries.length === 0 ? (sticker ? i18n.t('Your own stickers, free for everyone') : i18n.t('Your own emojis, free for everyone')) : i18n.t('{count} of {PERSONAL_EMOJI_LIBRARY_MAX}', { count: entries.length, PERSONAL_EMOJI_LIBRARY_MAX })}
            labels={sticker ? ['My stickers', 'Add sticker'] : ['My Emojis', 'Add emoji']}
            action={(
                <ClButton size="sm" disabled={full} onClick={() => fileRef.current?.click()} tooltip={full ? (sticker ? i18n.t('Full. Remove a sticker to add another.') : i18n.t('Full. Remove an emoji to add another.')) : undefined}>
                    {sticker
                        ? <StickerIcon size={14} className="mr-1.5" aria-hidden="true" />
                        : <SmilePlus size={14} className="mr-1.5" aria-hidden="true" />}
                    {(sticker ? i18n.t('Add sticker') : i18n.t('Add emoji'))}
                </ClButton>
            )}
        >
        <div
            className={`rounded-xl ${dropActive ? 'outline outline-1 outline-dashed outline-cl-lume' : ''}`}
            onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropActive(true); } }}
            onDragLeave={() => setDropActive(false)}
            onDrop={e => { e.preventDefault(); setDropActive(false); chooseFiles(e.dataTransfer.files); }}
        >
            <p className="su-hint" style={{ margin: '0 0 8px' }}>
                {(sticker ? (full ? i18n.t('Send them from the sticker button in any chat. Shrunk to 320 px here, sent inside end-to-end encrypted messages. GIFs and WebPs animate. Full: remove one to add another.') : i18n.t('Send them from the sticker button in any chat. Shrunk to 320 px here, sent inside end-to-end encrypted messages. GIFs and WebPs animate. Pick or drop as many pictures as you like.')) : (full ? i18n.t('Use them in any chat and as reactions. Shrunk to 128 px here, sent inside end-to-end encrypted messages. GIFs and WebPs animate. Full: remove one to add another.') : i18n.t('Use them in any chat and as reactions. Shrunk to 128 px here, sent inside end-to-end encrypted messages. GIFs and WebPs animate. Pick or drop as many pictures as you like.')))}
            </p>
            <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp"
                multiple
                className="hidden"
                onChange={e => { chooseFiles(e.target.files); e.target.value = ''; }}
            />
            {pickError && <div className="text-xs text-cl-flash-text mt-2" role="alert">{pickError}</div>}

            {entries.length === 0 ? (
                <div className="mt-4 text-center text-[13px] text-cl-faint py-6">
                    {(sticker ? i18n.t('No stickers yet. Add a picture and it is ready to send anywhere.') : i18n.t('No emojis yet. Add a picture and it is ready to use everywhere.'))}
                </div>
            ) : (
                <>
                    <div
                        ref={gridRef}
                        role="listbox"
                        aria-label={sticker ? i18n.t('My stickers') : i18n.t('My Emojis')}
                        aria-orientation="horizontal"
                        className="grid gap-2"
                        style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${tile}px, 1fr))` }}
                    >
                        {visible.map((e, i) => {
                            const isSel = e.id === selectedId;
                            return (
                                <div
                                    key={e.id}
                                    className="relative"
                                    onDragOver={ev => { if (dragId) { ev.preventDefault(); setDropIdx(i); } }}
                                    onDrop={ev => { ev.preventDefault(); if (dragId && dragId !== e.id) lib.move(dragId, i); setDragId(null); setDropIdx(null); }}
                                >
                                    {dropIdx === i && dragId && dragId !== e.id && (
                                        <span className="absolute -left-1 top-1 bottom-1 w-0.5 rounded bg-cl-lume" aria-hidden="true" />
                                    )}
                                    <button
                                        type="button"
                                        role="option"
                                        aria-selected={isSel}
                                        aria-label={(e.animated ? i18n.t('{label}, animated, position {value} of {count}', { label: label(e.name), value: i + 1, count: entries.length }) : i18n.t('{label}, position {value} of {count}', { label: label(e.name), value: i + 1, count: entries.length }))}
                                        data-emoji-id={e.id}
                                        tabIndex={e.id === tabbableId ? 0 : -1}
                                        draggable
                                        onDragStart={ev => { setDragId(e.id); ev.dataTransfer.effectAllowed = 'move'; }}
                                        onDragEnd={() => { setDragId(null); setDropIdx(null); }}
                                        onFocus={() => setActiveId(e.id)}
                                        onClick={() => { setSelectedId(isSel ? null : e.id); setRenaming(null); setActionError(''); }}
                                        onKeyDown={ev => onTileKeyDown(ev, e.id, i)}
                                        className={`w-full flex flex-col items-center gap-1 rounded-xl px-1 py-2 border transition-colors ${isSel ? 'border-cl-lume bg-cl-lume/10' : 'border-transparent hover:bg-white/5'} ${dragId === e.id ? 'opacity-40' : ''}`}
                                    >
                                        <PersonalEmojiImage id={e.id} name={e.name} saveable={false} style={{ width: img, height: img }} />
                                        <span className="text-[11px] text-cl-faint truncate w-full text-center">{label(e.name)}</span>
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                    {entries.length > limit && (
                        <div className="su-more">
                            <ClButton variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(x => !x)}>
                                {(expanded ? i18n.t('Show fewer') : i18n.t('Show all {count}', { count: entries.length }))}
                            </ClButton>
                        </div>
                    )}
                    <div className="text-[11px] text-cl-faint mt-2">
                        {i18n.t('Select one to rename, move or remove it. Drag to reorder, or use Alt + the arrow keys.')}</div>
                </>
            )}

            {selected && (
                <div className="mt-3 rounded-xl bg-cl-raise/40 px-3 py-2.5 flex flex-wrap items-center gap-2" role="group" aria-label={i18n.t('Actions for {selectedName}', { selectedName: selected.name })}>
                    {renaming === selected.id ? (
                        <>
                            {!sticker && <span className="text-cl-faint">:</span>}
                            <ClInput
                                autoFocus
                                value={renameValue}
                                maxLength={32}
                                spellCheck={false}
                                style={{ width: 200 }}
                                error={!isPersonalEmojiName(renameValue)}
                                aria-label={sticker ? i18n.t('Sticker name') : i18n.t('Emoji name')}
                                onChange={ev => { setRenameValue(sanitizeEmojiNameInput(ev.target.value)); setActionError(''); }}
                                onKeyDown={ev => {
                                    if (ev.key === 'Enter') { ev.preventDefault(); commitRename(); }
                                }}
                            />
                            {!sticker && <span className="text-cl-faint">:</span>}
                            <ClButton size="sm" onClick={commitRename} disabled={!isPersonalEmojiName(renameValue)}>{i18n.t('Save')}</ClButton>
                            <ClButton size="sm" variant="ghost" onClick={() => { setRenaming(null); setActionError(''); }}>{i18n.t('Cancel')}</ClButton>
                        </>
                    ) : (
                        <>
                            <span className="text-[13px] mr-auto truncate">{(selected.animated ? i18n.t('{label} (animated)', { label: label(selected.name) }) : i18n.t('{label}', { label: label(selected.name) }))}</span>
                            <ClButton size="sm" variant="ghost" onClick={() => startRename(selected.id)}><Pencil size={14} className="mr-1.5" aria-hidden="true" />{i18n.t('Rename')}</ClButton>
                            <ClButton size="sm" variant="ghost" disabled={entries[0]?.id === selected.id} onClick={() => move(selected.id, -1)}><ChevronLeft size={14} className="mr-1" aria-hidden="true" />{i18n.t('Earlier')}</ClButton>
                            <ClButton size="sm" variant="ghost" disabled={entries[entries.length - 1]?.id === selected.id} onClick={() => move(selected.id, 1)}>{i18n.t('Later')}<ChevronRight size={14} className="ml-1" aria-hidden="true" /></ClButton>
                            <ClButton size="sm" variant="danger" onClick={() => setConfirmDelete(selected.id)}><Trash2 size={14} className="mr-1.5" aria-hidden="true" />{i18n.t('Remove')}</ClButton>
                        </>
                    )}
                </div>
            )}
            {actionError && <div className="text-xs text-cl-flash-text mt-2" role="alert">{actionError}</div>}

            <div className="sr-only" role="status" aria-live="polite">{announce}</div>

            {bulkFiles && (
                <MyEmojiBulkDialog
                    files={bulkFiles}
                    kind={kind}
                    onClose={({ added }) => { setBulkFiles(null); if (added > 0) setAnnounce(sticker ? i18n.t('{added, plural, one {Added # sticker} other {Added # stickers}}', { added }) : i18n.t('{added, plural, one {Added # emoji} other {Added # emojis}}', { added })); }}
                />
            )}
            {pending && !sticker && <AddEmojiDialog file={pending} onClose={() => setPending(null)} onAdded={e => { setSelectedId(e.id); setActiveId(e.id); setAnnounce(i18n.t('Added {eName}', { eName: e.name })); }} />}
            {pending && sticker && <AddStickerDialog file={pending} onClose={() => setPending(null)} onAdded={e => { setSelectedId(e.id); setActiveId(e.id); setAnnounce(i18n.t('Added {eName}', { eName: e.name })); }} />}

            <ClConfirm
                open={!!confirmDelete}
                onClose={() => setConfirmDelete(null)}
                onConfirm={() => confirmDelete && doDelete(confirmDelete)}
                danger
                title={sticker ? i18n.t('Remove this sticker?') : i18n.t('Remove this emoji?')}
                message={i18n.t('It disappears from your picker and your other devices. Messages that already used it keep showing it for the people who got them.')}
                confirmLabel={i18n.t('Remove')}
            />
        </div>
        </SettingsDisclosure>
    );
};

