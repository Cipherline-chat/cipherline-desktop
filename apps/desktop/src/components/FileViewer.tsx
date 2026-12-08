import React, { useEffect, useMemo, useRef, useState } from 'react';
import { outputSinkRef } from '../utils/audioOutput';
import { Bookmark, Download, FileCode, FileText, FileSpreadsheet } from 'lucide-react';
import { useGifFavorite } from '../hooks/useGifFavorite';
import { sanitizeMime } from '../utils/crypto';
import { ImageLightbox } from './ImageLightbox';
import { GifPlayer } from './GifPlayer';
import { ExplicitGuard } from './explicit/ExplicitMedia';
import type { ExplicitLabel, ParsedVoiceNote } from '@cipherline/shared';
import VoiceNotePlayer from './voice/VoiceNotePlayer';
import { acquireMediaThumb, peekMediaThumb, putMediaThumb, releaseMediaThumb, type MediaThumb } from '../utils/decryptedMediaCache';
import { ClButton } from './cl';
import { hasTransparentPixel, mayHaveAlpha, pickThumbEncoding, thumbPreservesAlpha } from '../utils/imageThumbEncoding';
import {
    AUTO_INFLATE_LIMITS, MANUAL_INFLATE_LIMITS, TEXT_PREVIEW_READ_BYTES,
    csvPreview, formatPreviewBytes, previewGate, type PreviewGate, type SheetPreview,
} from '../utils/documentPreview';
import { parseDocumentPreview } from '../utils/documentPreviewHost';
import { isExecutableFilename, safeDisplayFilename } from '../utils/fileSafety';
import { saveReceivedFile } from './executableDownloadGuard';
import * as i18n from '../i18n';

interface FileViewerProps {
    objectUrl: string | null;
    filename: string;
    mime: string;
    /** The SENDER's explicit-image label from the message content (explicit-label.ts); the viewer never classifies. */
    explicitLabel?: ExplicitLabel | null;
    /** Stable identity for tap-to-show (the message id). */
    explicitKey?: string | null;
    /**
     * A validated voice note (parseVoiceNote on the content, done by the caller): the audio route then draws
     * the voice-note player instead of the plain audio card. Invalid / absent → the ordinary card.
     */
    voice?: ParsedVoiceNote | null;
    /** The message id (one-at-a-time playback, the local "played" mark). */
    voiceKey?: string | null;
    /** Sent by this account. */
    voiceOwn?: boolean;
    /** The next consecutive voice note in this chat (auto-advance). */
    voiceNextKey?: string | null;
    /** Download progress (0-100) while the audio is still coming. */
    voiceProgress?: number;
}

// ── Image thumbnail ──────────────────────────────────────────────────────────
// Chat thumbnails are rendered inside a 320×320 box. 500px gives us ~1.5×
// headroom for high-DPR displays while being a fraction of the size of the
// original (a 4000×3000px phone photo → a ~50–80 KB JPEG instead of multi-MB).
// Full resolution is always available via the lightbox (click to enlarge).
const THUMB_MAX_PX = 500;

function shouldSkipThumb(mime: string) {
    return mime === 'image/gif' || mime === 'image/svg+xml';
}

// ── Type helpers ─────────────────────────────────────────────────────────────
function ext(filename: string) {
    return filename.split('.').pop()?.toLowerCase() ?? '';
}

function isPdfFile(mime: string, f: string) {
    return mime === 'application/pdf' || ext(f) === 'pdf';
}

function isExcelFile(mime: string, f: string) {
    const e = ext(f);
    return ['xlsx', 'xls', 'xlsm', 'xlsb', 'ods'].includes(e) ||
        mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
        mime === 'application/vnd.ms-excel';
}

function isWordFile(mime: string, f: string) {
    const e = ext(f);
    return ['docx', 'doc'].includes(e) ||
        mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
        mime === 'application/msword';
}

function isCsvFile(mime: string, f: string) {
    const e = ext(f);
    return mime === 'text/csv' || mime === 'text/tab-separated-values' || e === 'csv' || e === 'tsv';
}

const TEXT_MIME_SET = new Set([
    'application/json', 'application/javascript', 'application/x-javascript',
    'application/typescript', 'application/x-typescript',
    'application/yaml', 'application/x-yaml', 'application/toml',
    'application/xml', 'application/xhtml+xml', 'application/ld+json',
    'application/graphql',
]);
const TEXT_EXTS = new Set([
    'txt','md','markdown','yaml','yml','toml','json','jsonc',
    'js','ts','jsx','tsx','mjs','cjs',
    'py','rb','go','rs','java','kt','swift','c','cpp','h','cs',
    'sh','bash','zsh','fish','env',
    'html','htm','css','scss','less',
    'xml','svg','graphql','gql',
    'ini','cfg','conf','properties','sql','log',
    'gitignore','editorconfig','prettierrc','eslintrc','babelrc',
]);
const TEXT_DOTFILES = new Set(['dockerfile','makefile','procfile','vagrantfile','gemfile']);

function isTextLike(mime: string, f: string) {
    if (mime.startsWith('text/')) return true;
    if (TEXT_MIME_SET.has(mime)) return true;
    const e = ext(f);
    if (e && TEXT_EXTS.has(e)) return true;
    if (TEXT_DOTFILES.has(f.toLowerCase())) return true;
    return false;
}

function langLabel(mime: string, f: string) {
    const e = ext(f);
    const map: Record<string, string> = {
        json:'JSON', jsonc:'JSON', yaml:'YAML', yml:'YAML', toml:'TOML',
        js:'JS', mjs:'JS', cjs:'JS', ts:'TS', jsx:'JSX', tsx:'TSX',
        py:'Python', rb:'Ruby', go:'Go', rs:'Rust', java:'Java',
        kt:'Kotlin', swift:'Swift', c:'C', cpp:'C++', h:'C/C++', cs:'C#',
        sh:'Shell', bash:'Shell', zsh:'Shell', fish:'Shell', env:'ENV',
        html:'HTML', htm:'HTML', css:'CSS', scss:'SCSS', less:'Less',
        xml:'XML', svg:'SVG', graphql:'GraphQL', gql:'GraphQL',
        sql:'SQL', md:'Markdown', markdown:'Markdown',
        ini:'INI', cfg:'Config', conf:'Config', log:'Log', txt:'Text',
    };
    if (e && map[e]) return map[e];
    if (['dockerfile','makefile','procfile'].includes(f.toLowerCase())) return i18n.t('Config');
    if (TEXT_MIME_SET.has(mime)) {
        if (mime.includes('json'))       return 'JSON';
        if (mime.includes('yaml'))       return 'YAML';
        if (mime.includes('javascript')) return 'JS';
        if (mime.includes('typescript')) return 'TS';
        if (mime.includes('xml'))        return 'XML';
    }
    return i18n.t('Text');
}

// ── Constants ────────────────────────────────────────────────────────────────
const MAX_TABLE_ROWS = 6;
const MAX_TABLE_COLS = 7;
const PREVIEW_LINES  = 8;
const PREVIEW_CHARS  = 600;

// ── Shared styles ────────────────────────────────────────────────────────────
const cardBase: React.CSSProperties = {
    width: '100%', maxWidth: '340px', background: 'rgb(var(--cl-shade-rgb) / 0.35)',
    border: '1px solid var(--cl-border)',
    borderRadius: '12px', overflow: 'hidden',
    display: 'flex', flexDirection: 'column',
};
const cardHeader: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: '8px',
    padding: '9px 12px',
    borderBottom: '1px solid var(--cl-border)',
    background: 'rgb(var(--cl-bright-rgb) / 0.03)',
};
const cardFooter: React.CSSProperties = {
    display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '4px',
    padding: '7px 10px',
    borderTop: '1px solid rgb(var(--cl-bright-rgb) / 0.05)',
    background: 'rgb(var(--cl-bright-rgb) / 0.02)',
};
const badge = (color: string): React.CSSProperties => ({
    fontSize: '0.68rem', padding: '2px 6px', borderRadius: '4px',
    background: `${color}22`, color, fontWeight: 600,
    letterSpacing: '0.03em', flexShrink: 0,
});

function DownloadLink({ href, filename }: { href: string; filename: string }) {
    const [hov, setHov] = useState(false);
    return (
        <a href={href} download={filename} onClick={e => {
            e.stopPropagation();
            // A program / script needs a confirmation first (executableDownloadGuard).
            if (isExecutableFilename(filename)) { e.preventDefault(); void saveReceivedFile(href, filename); }
        }}
            style={{
                display: 'inline-flex', alignItems: 'center', gap: '5px',
                fontSize: '0.72rem', textDecoration: 'none', padding: '4px 8px',
                borderRadius: '6px', border: 'none', cursor: 'pointer',
                color: hov ? 'rgb(var(--cl-bright-rgb) / 0.9)' : 'rgb(var(--cl-bright-rgb) / 0.5)',
                background: hov ? 'rgb(var(--cl-bright-rgb) / 0.07)' : 'transparent',
                transition: 'color 150ms, background 150ms',
            }}
            onMouseEnter={() => setHov(true)} onMouseLeave={() => setHov(false)}>
            <Download size={12} /> {' '}{i18n.t('Download')}</a>
    );
}

// ── Spreadsheet table (shared by CSV and Excel) ──────────────────────────────
function SheetTable({ rows, totalRows, totalCols }: {
    rows: string[][];
    totalRows: number;
    totalCols: number;
}) {
    const colCount = Math.min(totalCols, MAX_TABLE_COLS);
    const extraCols = totalCols > MAX_TABLE_COLS;
    const extraRows = totalRows > MAX_TABLE_ROWS;

    return (
        <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.72rem', tableLayout: 'fixed' }}>
                <colgroup>
                    {Array.from({ length: colCount }).map((_, i) => (
                        <col key={i} style={{ width: `${100 / colCount}%` }} />
                    ))}
                    {extraCols && <col style={{ width: '20px' }} />}
                </colgroup>
                <tbody>
                    {rows.map((row, ri) => (
                        <tr key={ri} style={{
                            background: ri === 0
                                ? 'rgb(var(--cl-bright-rgb) / 0.05)'
                                : ri % 2 === 0 ? 'rgb(var(--cl-bright-rgb) / 0.015)' : 'transparent',
                        }}>
                            {Array.from({ length: colCount }).map((_, ci) => {
                                const Tag = ri === 0 ? 'th' : 'td';
                                return (
                                    <Tag key={ci} style={{
                                        padding: '4px 8px',
                                        borderBottom: '1px solid rgb(var(--cl-bright-rgb) / 0.04)',
                                        fontWeight: ri === 0 ? 600 : 400,
                                        opacity: ri === 0 ? 0.85 : 0.65,
                                        overflow: 'hidden', textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap', textAlign: 'left',
                                    }}>
                                        {row[ci] ?? ''}
                                    </Tag>
                                );
                            })}
                            {extraCols && (
                                <td style={{ padding: '4px 2px', opacity: 0.3, fontSize: '0.65rem', textAlign: 'center' }}>…</td>
                            )}
                        </tr>
                    ))}
                    {extraRows && (
                        <tr>
                            <td colSpan={colCount + (extraCols ? 1 : 0)}
                                style={{ padding: '4px 8px', opacity: 0.3, fontSize: '0.68rem', fontStyle: 'italic' }}>
                                … {totalRows - MAX_TABLE_ROWS} {' '}{i18n.t('{count, plural, one {more row} other {more rows}}', { count: totalRows - MAX_TABLE_ROWS })}
                            </td>
                        </tr>
                    )}
                </tbody>
            </table>
        </div>
    );
}

// ── Component ────────────────────────────────────────────────────────────────
const FileViewer: React.FC<FileViewerProps> = ({ objectUrl, filename: rawFilename, mime: rawMime, explicitLabel = null, explicitKey = null, voice = null, voiceKey = null, voiceOwn = false, voiceNextKey = null, voiceProgress }) => {
    // Both come from the sender's message. The content boundary refuses a
    // non-string, but a row stored before it existed must not throw here.
    // Bidi / control characters are stripped: "a\u202Etxt.exe" must not
    // display (or save) as "aexe.txt" (utils/fileSafety.ts).
    const filename = safeDisplayFilename(rawFilename);
    const mime = typeof rawMime === 'string' ? rawMime : '';
    const [textContent, setTextContent] = useState<string | null>(null);
    const [showLightbox, setShowLightbox] = useState(false);
    const [gifBlob, setGifBlob]           = useState<Blob | null>(null);

    // Excel: per sheet, the first rows + counts (parsed off-thread, utils/documentPreview.ts)
    const [excelSheets, setExcelSheets] = useState<SheetPreview[] | null>(null);
    const [activeSheet, setActiveSheet] = useState(0);

    // Word: extracted plain-text paragraphs
    const [wordText, setWordText] = useState<string | null>(null);

    // Preview parse failure — rendered instead of the permanent "Loading preview…" spinner (P2-REND-14)
    const [previewError, setPreviewError] = useState<string | null>(null);

    // The file is chosen by another user: large spreadsheets / Word files are
    // not parsed until asked ("Preview anyway"), and a PDF is only handed to
    // the PDF viewer on a click. See utils/documentPreview.ts.
    const [gate, setGate] = useState<PreviewGate | null>(null);
    const [forcedPreview, setForcedPreview] = useState(false);
    const [pdfOpen, setPdfOpen] = useState(false);
    // CSV / text: only the head of the file is read; `truncated` = there is more.
    const [textTruncated, setTextTruncated] = useState(false);

    // Root element ref — used to dispatch cipherline:content-loaded so ChatPane
    // can snap to bottom the moment any content type finishes rendering.
    const rootRef = useRef<HTMLDivElement | null>(null);
    const notifyLoaded = () => {
        rootRef.current?.dispatchEvent(new CustomEvent('cipherline:content-loaded', { bubbles: true }));
    };

    // Media detection MUST use the same clamped type decryptBlob stamped onto
    // the Blob. Branching on the raw sender-supplied `mime` meant an
    // attachment whose type isn't on the safe list (a .mov video, a .bmp
    // image) rendered a <video>/<img> pointing at an application/octet-stream
    // blob — a player that could never play and an image that could never
    // load, silently, with no error surfaced anywhere. When the type doesn't
    // survive sanitisation we now fall through to the download card, which is
    // honest about what the user can actually do with the file.
    const effectiveMime = sanitizeMime(mime);

    // Set when <video>/<audio> reports it can't decode this file, which demotes
    // it to the download card. Keyed off objectUrl so switching to a different
    // attachment re-arms the player instead of inheriting the previous one's
    // failure.
    const [mediaError, setMediaError] = useState(false);
    useEffect(() => { setMediaError(false); }, [objectUrl]);
    const isImage = effectiveMime.startsWith('image/');
    // The decrypted GIF bytes, only for GIFs: they identify the file against
    // the favorites library (shows "favorited", prevents a duplicate save).
    const wantsGifBlob = effectiveMime === 'image/gif' && !!objectUrl;
    useEffect(() => {
        if (!wantsGifBlob) { setGifBlob(null); return; }
        let cancelled = false;
        fetch(objectUrl).then(r => r.blob()).then(b => { if (!cancelled) setGifBlob(b); }).catch(() => {});
        return () => { cancelled = true; };
    }, [wantsGifBlob, objectUrl]);
    const { saved: gifSaved, busy: gifSaving, toggle: toggleGifFavorite } = useGifFavorite(gifBlob, filename);
    const isVideo = effectiveMime.startsWith('video/');
    const isAudio = effectiveMime.startsWith('audio/');
    const isPdf   = isPdfFile(mime, filename);
    const isExcel = !isPdf && isExcelFile(mime, filename);
    const isWord  = !isPdf && !isExcel && isWordFile(mime, filename);
    const isCsv   = !isPdf && !isExcel && !isWord && isCsvFile(mime, filename);
    const isText  = !isPdf && !isExcel && !isWord && !isCsv && isTextLike(mime, filename);

    // Image thumbnail. Cached per full-size URL (utils/decryptedMediaCache)
    // so a remount — every chat switch — shows it on the first paint instead
    // of decoding the full image and re-encoding a JPEG again.
    const wantsThumb = !!objectUrl && isImage && !shouldSkipThumb(mime);
    const [thumb, setThumb] = useState<MediaThumb | null>(() => (wantsThumb ? peekMediaThumb(objectUrl!) : null));
    const thumbUrl = thumb?.url ?? null;

    useEffect(() => {
        if (!objectUrl || !isImage || shouldSkipThumb(mime)) return;
        let cancelled = false;
        let held = false;
        const take = (t: MediaThumb) => {
            if (cancelled) { releaseMediaThumb(objectUrl); return; }
            held = true;
            setThumb(t);
        };
        const hit = acquireMediaThumb(objectUrl);
        if (hit) take(hit);
        else {
            (async () => {
                const img = new window.Image();
                img.src = objectUrl;
                // decode() decodes off the main thread; drawing a merely
                // loaded <img> decoded the whole photo synchronously here.
                try { await img.decode(); } catch { return; }
                if (cancelled) return;
                const nw = img.naturalWidth || 1, nh = img.naturalHeight || 1;
                const ratio = Math.min(1, THUMB_MAX_PX / Math.max(nw, nh));
                const w = Math.max(1, Math.round(nw * ratio));
                const h = Math.max(1, Math.round(nh * ratio));
                const canvas = document.createElement('canvas');
                canvas.width = w; canvas.height = h;
                const ctx = canvas.getContext('2d');
                if (!ctx || cancelled) return;
                ctx.drawImage(img, 0, 0, w, h);
                // JPEG has no alpha: encoding a transparent PNG/WebP as one
                // turns every transparent pixel BLACK. Only formats that can
                // carry alpha are scanned (a photo costs nothing); one that
                // really uses it gets an alpha-capable encoding instead. If the
                // scan itself fails, assume alpha — a bigger thumbnail beats a
                // black box.
                let hasAlpha = false;
                if (mayHaveAlpha(sanitizeMime(mime))) {
                    try { hasAlpha = hasTransparentPixel(ctx.getImageData(0, 0, w, h).data); }
                    catch { hasAlpha = true; }
                }
                const enc = pickThumbEncoding(hasAlpha);
                canvas.toBlob(blob => {
                    if (!blob) return;
                    // A transparent source must never come out as a JPEG (a
                    // browser that can't encode WebP falls back to PNG, which
                    // keeps alpha). If it somehow did, show the original.
                    if (hasAlpha && !thumbPreservesAlpha(blob.type)) return;
                    const made = putMediaThumb(objectUrl, URL.createObjectURL(blob), blob.size, w, h);
                    take(made);
                }, enc.type, enc.quality);
            })();
        }
        return () => {
            cancelled = true;
            if (held) releaseMediaThumb(objectUrl);
        };
    }, [objectUrl, isImage, mime]);
    // Reserve the inline image's box from the thumbnail's known size (same
    // 320 px caps as the style below), so it doesn't jump while decoding.
    const thumbBox = thumb?.width && thumb?.height
        ? (() => { const k = Math.min(1, 320 / thumb.width!, 320 / thumb.height!); return { width: Math.round(thumb.width! * k), height: Math.round(thumb.height! * k) }; })()
        : null;

    // Text / CSV content — cancellation guard prevents stale setState (P2-REND-14).
    // Only the head is read: the card shows a few lines / rows.
    useEffect(() => {
        if (!objectUrl || (!isText && !isCsv)) return;
        let cancelled = false;
        fetch(objectUrl).then(r => r.blob()).then(async blob => {
            const text = await blob.slice(0, TEXT_PREVIEW_READ_BYTES).text();
            if (!cancelled) { setTextTruncated(blob.size > TEXT_PREVIEW_READ_BYTES); setTextContent(text); notifyLoaded(); }
        }).catch(err => {
            console.error('FileViewer: text load failed', err);
            if (!cancelled) setPreviewError(i18n.t('Preview failed to load.'));
        });
        return () => { cancelled = true; };
    }, [objectUrl, isText, isCsv]);

    // Excel (ExcelJS, MIT) and Word (mammoth) previews: size-gated, then
    // parsed in a Worker with an inflate cap and a timeout
    // (utils/documentPreview.ts, utils/documentPreviewHost.ts).
    const docKind: 'excel' | 'word' | null = isExcel ? 'excel' : isWord ? 'word' : null;
    useEffect(() => {
        if (!objectUrl || !docKind) return;
        let cancelled = false;
        (async () => {
            const blob = await fetch(objectUrl).then(r => r.blob());
            if (cancelled) return;
            const g = previewGate(blob.size, forcedPreview);
            if (g.state !== 'auto') { setGate(g); return; }
            setGate(null);
            setPreviewError(null);
            const buf = await blob.arrayBuffer();
            if (cancelled) return;
            const r = await parseDocumentPreview(docKind, buf, forcedPreview ? MANUAL_INFLATE_LIMITS : AUTO_INFLATE_LIMITS);
            if (cancelled) return;
            if (r.ok && r.kind === 'excel') {
                setExcelSheets(r.sheets);
                setActiveSheet(0);
                notifyLoaded();
            } else if (r.ok && r.kind === 'word') {
                setWordText(r.text);
                notifyLoaded();
            } else if (!r.ok && r.reason === 'limits' && !forcedPreview) {
                // Small file, large contents: same choice as a large file.
                setGate({ state: 'ask', bytes: blob.size });
            } else if (!r.ok) {
                console.warn(`FileViewer: ${docKind} preview not shown (${r.reason})`);
                setPreviewError(r.reason === 'limits' ? i18n.t('Too large to preview.')
                    : r.reason === 'timeout' ? i18n.t('Preview took too long.')
                    : r.reason === 'unavailable' ? i18n.t('Preview unavailable.')
                    : i18n.t('Preview failed to load.'));
            }
        })().catch(err => {
            console.error(`FileViewer: ${docKind} preview failed`, err);
            if (!cancelled) setPreviewError(i18n.t('Preview failed to load.'));
        });
        return () => { cancelled = true; };
    }, [objectUrl, docKind, forcedPreview]);

    // CSV preview, parsed once per loaded text (not on every render).
    const csvDelimiter = ext(filename) === 'tsv' || mime === 'text/tab-separated-values' ? '\t' : ',';
    const csv = useMemo(
        () => (isCsv && textContent !== null ? csvPreview(textContent, csvDelimiter, textTruncated) : null),
        [isCsv, textContent, csvDelimiter, textTruncated],
    );

    // "Too large to preview automatically" — shown instead of a parse.
    const gateNotice = (g: PreviewGate) => (
        <div style={{ padding: '12px', fontSize: '0.75rem', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <span style={{ opacity: 0.55 }}>
                {(g.state === 'too_large' ? i18n.t('Too large to preview ({bytes}).', { bytes: formatPreviewBytes(g.bytes) }) : i18n.t('Large file — not previewed automatically.'))}
            </span>
            {g.state === 'ask' && (
                <ClButton variant="ghost" size="sm" onClick={(e: React.MouseEvent) => { e.stopPropagation(); setForcedPreview(true); }}>
                    {i18n.t('Preview anyway')}</ClButton>
            )}
        </div>
    );

    // ── Voice note ───────────────────────────────────────────────────────────
    // Before the generic loading card: a voice note draws its bubble (the
    // waveform is in the content) while the audio is still decrypting. A file
    // the browser cannot decode drops to the download card like any audio.
    if (voice && isAudio && !mediaError) {
        return (
            <div ref={rootRef} style={{ width: '100%', maxWidth: 360 }}>
                <VoiceNotePlayer
                    src={objectUrl}
                    voice={voice}
                    playerKey={voiceKey ?? explicitKey ?? filename}
                    own={voiceOwn}
                    nextKey={voiceNextKey}
                    loadingProgress={voiceProgress}
                    onLoaded={notifyLoaded}
                    onMediaError={() => setMediaError(true)}
                />
            </div>
        );
    }

    // ── Loading ──────────────────────────────────────────────────────────────
    if (!objectUrl) {
        return (
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px', background: 'rgb(var(--cl-bright-rgb) / 0.05)', borderRadius: '12px' }}>
                <div style={{ width: '16px', height: '16px', border: '2px solid var(--cl-border)', borderTopColor: 'var(--cl-lume)', borderRadius: '50%', animation: 'spin 1s linear infinite', flexShrink: 0 }} />
                <span style={{ fontSize: '0.9rem', opacity: 0.7 }}>{i18n.t('Decrypting {filename}…', { filename })}</span>
                <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
            </div>
        );
    }

    // ── Image ────────────────────────────────────────────────────────────────
    if (isImage) {
        const isGif    = effectiveMime === 'image/gif';
        const inlineSrc = shouldSkipThumb(mime) ? objectUrl : (thumbUrl ?? objectUrl);

        const handleSaveGif = (e: React.MouseEvent) => {
            e.stopPropagation();
            void toggleGifFavorite();
        };

        return (
            <>
                <div style={{ display: 'inline-block', maxWidth: '320px', position: 'relative' }}
                     className="gif-msg-wrapper"
                     onClick={(e) => { e.stopPropagation(); setShowLightbox(true); }}>
                    {/* Explicit-image filter (utils/explicitBlur): acts on the SENDER's label only, blur or block by the viewer's setting. */}
                    <ExplicitGuard label={explicitLabel} cacheKey={explicitKey ?? filename} surface="media" noun="image" style={{ borderRadius: '12px' }}>
                    {isGif ? (
                        /* Animated GIF — use GifPlayer so playback respects
                           window-focus and the autoPlayGifs preference. */
                        <GifPlayer
                            src={inlineSrc ?? ''}
                            imgStyle={{ display: 'block', width: 'auto', height: 'auto', maxWidth: '320px', maxHeight: '320px', borderRadius: '12px', cursor: 'zoom-in' }}
                            onLoad={notifyLoaded}
                        />
                    ) : (
                        <img src={inlineSrc} alt={filename}
                            decoding="async"
                            style={{ display: 'block', width: 'auto', height: 'auto', maxWidth: '320px', maxHeight: '320px', borderRadius: '12px', cursor: 'zoom-in', ...(thumbBox ?? {}) }}
                            onLoad={e => e.currentTarget.dispatchEvent(new CustomEvent('cipherline:content-loaded', { bubbles: true }))} />
                    )}
                    </ExplicitGuard>
                    {/* Save-to-GIF-library button — GIFs only. Plain <button>,
                        not ClButton — ClButton's `style` prop lands on the
                        outer wrapper span, not the inner .cap that actually
                        renders, so shrinking below the kit's default 46px
                        silently failed. Sizing/position now live in
                        .gif-msg-save-btn (index.css); hover-reveal is set
                        there too, the per-button hover accent color stays
                        below since it's local to this component. */}
                    {isGif && (
                        <button
                            type="button"
                            onClick={handleSaveGif}
                            disabled={gifSaving || !gifBlob}
                            title={gifSaved ? i18n.t('Remove from favorites') : i18n.t('Favorite GIF')}
                            aria-label={gifSaved ? i18n.t('Remove from favorites') : i18n.t('Favorite GIF')}
                            className={`gif-msg-save-btn${gifSaved ? ' saved' : ''}`}
                        >
                            <Bookmark size={13} style={{ fill: gifSaved ? 'currentColor' : 'none' }} />
                        </button>
                    )}
                </div>
                {/* Hover accent — index.css handles reveal-on-hover; only the
                    accent color is local to this component. Was an off-brand
                    indigo (rgba(79,70,229,...)) that doesn't appear anywhere
                    else in the app's palette — every other hover accent is
                    lume teal, this one had just drifted. */}
                {isGif && (
                    <style>{`
                        .gif-msg-save-btn:hover { background: rgba(37,224,200,0.9) !important; }
                    `}</style>
                )}
                {showLightbox && objectUrl && (
                    <ImageLightbox
                        src={objectUrl}
                        filename={filename}
                        onClose={() => setShowLightbox(false)}
                    />
                )}
            </>
        );
    }

    // ── Video ────────────────────────────────────────────────────────────────
    // Always attempt the player for a video type, and only drop to the file
    // card if the browser actually reports it can't decode this one (mediaError
    // below). Deciding up-front from the MIME alone gets it wrong in both
    // directions — a container Chromium supports gets needlessly demoted, and
    // one it doesn't renders controls that doing nothing. Let the decoder
    // answer, then believe it.
    if (isVideo && !mediaError) {
        return (
            <video
                ref={outputSinkRef}
                src={objectUrl}
                controls
                preload="metadata"
                playsInline
                style={{ width: '100%', maxWidth: '400px', maxHeight: '320px', borderRadius: '12px', display: 'block', background: '#000' }}
                onLoadedMetadata={notifyLoaded}
                onError={() => setMediaError(true)}
            />
        );
    }

    // ── Audio ────────────────────────────────────────────────────────────────
    if (isAudio && !mediaError) {
        return (
            <audio
                ref={outputSinkRef}
                src={objectUrl}
                controls
                preload="metadata"
                style={{ width: '100%', maxWidth: '300px', marginTop: '4px' }}
                onLoadedMetadata={notifyLoaded}
                onError={() => setMediaError(true)}
            />
        );
    }

    // ── PDF — inline embed, no modal ─────────────────────────────────────────
    if (isPdf) {
        return (
            <div ref={rootRef} style={{ ...cardBase, width: '100%', maxWidth: '420px' }}>
                <div style={cardHeader}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
                        <rect x="3" y="1" width="14" height="18" rx="2" stroke="#e74c3c" strokeWidth="1.5" />
                        <path d="M17 1l4 4h-4V1z" fill="#e74c3c" />
                        <text x="5.5" y="14.5" fontSize="5.5" fontWeight="700" fill="#e74c3c" fontFamily="sans-serif">PDF</text>
                    </svg>
                    <span style={{ fontSize: '0.8rem', fontWeight: 500, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.85 }}>
                        {filename}
                    </span>
                    <span style={badge('#e74c3c')}>PDF</span>
                </div>

                {/* Inline PDF preview.
                    #toolbar=0 / navpanes=0 hide Chromium's chrome.
                    The native PDF scrollbar is rendered by the plugin — CSS
                    scrollbar-width has no effect on it. Instead we make the
                    <embed> 17 px wider than its container (the standard
                    scrollbar width) so the scrollbar is pushed off-screen,
                    then clip it with overflow:hidden on the position:relative
                    parent. This works reliably now that the parent card has a
                    definite pixel width (from the flex-1 content column fix). */}
                {/* Click to preview: the PDF comes from another user, so it is
                    only handed to the PDF viewer when asked. */}
                {pdfOpen ? (
                    <div style={{ position: 'relative', height: '340px', overflow: 'hidden' }}>
                        <embed
                            src={`${objectUrl}#toolbar=0&navpanes=0&scrollbar=0&view=FitH`}
                            type="application/pdf"
                            style={{
                                position: 'absolute', top: 0, left: 0,
                                width: 'calc(100% + 17px)',
                                height: '100%',
                                border: 'none',
                            }}
                            onLoad={notifyLoaded}
                        />
                    </div>
                ) : (
                    <div style={{ padding: '12px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <ClButton variant="ghost" size="sm" onClick={(e: React.MouseEvent) => { e.stopPropagation(); setPdfOpen(true); }}>
                            {i18n.t('Preview PDF')}</ClButton>
                    </div>
                )}

                <div style={cardFooter}>
                    <DownloadLink href={objectUrl} filename={filename} />
                </div>
            </div>
        );
    }

    // ── Excel ────────────────────────────────────────────────────────────────
    if (isExcel) {
        const sheet   = excelSheets?.[activeSheet];
        const preview = sheet?.rows ?? [];
        const rowCount = sheet?.totalRows ?? 0;
        const totalCols = sheet?.totalCols ?? 0;

        return (
            <div ref={rootRef} style={cardBase}>
                <div style={cardHeader}>
                    <FileSpreadsheet size={14} style={{ opacity: 0.7, flexShrink: 0, color: '#1d6f42' }} />
                    <span style={{ fontSize: '0.8rem', fontWeight: 500, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.85 }}>
                        {filename}
                    </span>
                    <span style={badge('#1d6f42')}>{i18n.t('Excel')}</span>
                </div>

                {/* Sheet tabs (only if multiple sheets) */}
                {excelSheets && excelSheets.length > 1 && (
                    <div style={{ display: 'flex', gap: '2px', padding: '6px 8px 0', overflowX: 'auto', flexShrink: 0 }}>
                        {excelSheets.map((s, i) => (
                            <ClButton key={i} variant="ghost" size="sm" active={i === activeSheet} onClick={() => setActiveSheet(i)} style={{
                                padding: '3px 10px', fontSize: '0.7rem', borderRadius: '5px 5px 0 0',
                                whiteSpace: 'nowrap',
                                background: i === activeSheet ? 'rgba(29,111,66,0.25)' : 'rgb(var(--cl-bright-rgb) / 0.05)',
                                color: i === activeSheet ? '#1d6f42' : 'rgb(var(--cl-bright-rgb) / 0.5)',
                                fontWeight: i === activeSheet ? 600 : 400,
                            }}>
                                {s.name}
                            </ClButton>
                        ))}
                    </div>
                )}

                {excelSheets === null && gate ? gateNotice(gate) : excelSheets === null ? (
                    <div style={{ padding: '14px 12px', fontSize: '0.78rem', opacity: 0.5, color: previewError ? 'var(--cl-flash)' : undefined }}>
                        {previewError ?? i18n.t('Loading…')}
                    </div>
                ) : rowCount === 0 ? (
                    <div style={{ padding: '14px 12px', fontSize: '0.78rem', opacity: 0.3, fontStyle: 'italic' }}>{i18n.t('(empty sheet)')}</div>
                ) : (
                    <SheetTable rows={preview.slice(0, MAX_TABLE_ROWS)} totalRows={rowCount} totalCols={totalCols} />
                )}

                {excelSheets && rowCount > 0 && (
                    <div style={{ padding: '4px 12px 0', fontSize: '0.67rem', opacity: 0.3 }}>
                        {(totalCols !== 1 ? i18n.t('{rowCount, plural, one {# row · {totalCols} cols} other {# rows · {totalCols} cols}}', { totalCols, rowCount }) : i18n.t('{rowCount, plural, one {# row · {totalCols} col} other {# rows · {totalCols} col}}', { totalCols, rowCount }))}
                        {excelSheets.length > 1 && ' ' + i18n.t('· {count} sheets', { count: excelSheets.length })}
                    </div>
                )}

                <div style={cardFooter}>
                    <DownloadLink href={objectUrl} filename={filename} />
                </div>
            </div>
        );
    }

    // ── Word ─────────────────────────────────────────────────────────────────
    if (isWord) {
        const allParas = (wordText ?? '').split(/\n+/).filter(p => p.trim());
        const preview  = allParas.slice(0, PREVIEW_LINES).join('\n').slice(0, PREVIEW_CHARS);
        const isTrunc  = allParas.length > PREVIEW_LINES || (wordText ?? '').length > PREVIEW_CHARS;

        return (
            <div ref={rootRef} style={cardBase}>
                <div style={cardHeader}>
                    <FileText size={14} style={{ opacity: 0.7, flexShrink: 0, color: '#2b5eb8' }} />
                    <span style={{ fontSize: '0.8rem', fontWeight: 500, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.85 }}>
                        {filename}
                    </span>
                    <span style={badge('#2b5eb8')}>{i18n.t('Word')}</span>
                </div>

                <div style={{
                    padding: '10px 12px', fontSize: '0.75rem', lineHeight: '1.6',
                    color: 'rgb(var(--cl-bright-rgb) / 0.75)', whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word', overflowY: 'hidden',
                    minHeight: wordText === null ? '72px' : undefined,
                    display: 'flex', flexDirection: 'column',
                    alignItems: wordText === null ? 'center' : undefined,
                    justifyContent: wordText === null ? 'center' : undefined,
                }}>
                    {wordText === null && gate
                        ? gateNotice(gate)
                        : wordText === null
                        ? <span style={{ opacity: 0.5, color: previewError ? 'var(--cl-flash)' : undefined }}>{previewError ?? i18n.t('Loading preview…')}</span>
                        : preview || <span style={{ opacity: 0.3, fontStyle: 'italic' }}>{i18n.t('(empty document)')}</span>
                    }
                    {wordText !== null && isTrunc && (
                        <span style={{ opacity: 0.3, marginTop: '4px' }}>…</span>
                    )}
                </div>

                <div style={cardFooter}>
                    <DownloadLink href={objectUrl} filename={filename} />
                </div>
            </div>
        );
    }

    // ── CSV / TSV ────────────────────────────────────────────────────────────
    if (isCsv) {
        const label     = ext(filename) === 'tsv' ? 'TSV' : 'CSV';
        const rowCount  = csv?.totalRows ?? 0;
        const totalCols = csv?.totalCols ?? 0;
        const more      = csv?.truncated ? '+' : '';

        return (
            <div ref={rootRef} style={cardBase}>
                <div style={cardHeader}>
                    <FileSpreadsheet size={14} style={{ opacity: 0.6, flexShrink: 0 }} />
                    <span style={{ fontSize: '0.8rem', fontWeight: 500, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.85 }}>
                        {filename}
                    </span>
                    <span style={badge('#27ae60')}>{label}</span>
                </div>

                {textContent === null ? (
                    <div style={{ padding: '14px 12px', fontSize: '0.78rem', opacity: 0.5, color: previewError ? 'var(--cl-flash)' : undefined }}>
                        {previewError ?? i18n.t('Loading preview…')}
                    </div>
                ) : rowCount === 0 ? (
                    <div style={{ padding: '14px 12px', fontSize: '0.78rem', opacity: 0.3, fontStyle: 'italic' }}>{i18n.t('(empty file)')}</div>
                ) : (
                    <SheetTable rows={(csv?.rows ?? []).slice(0, MAX_TABLE_ROWS)} totalRows={rowCount} totalCols={totalCols} />
                )}

                {textContent !== null && rowCount > 0 && (
                    <div style={{ padding: '4px 12px 0', fontSize: '0.67rem', opacity: 0.3 }}>
                        {(rowCount !== 1 || more ? i18n.t('{totalCols, plural, one {{rowCount}{more} rows · # col} other {{rowCount}{more} rows · # cols}}', { rowCount, more, totalCols }) : i18n.t('{totalCols, plural, one {{rowCount}{more} row · # col} other {{rowCount}{more} row · # cols}}', { rowCount, more, totalCols }))}
                    </div>
                )}

                <div style={cardFooter}>
                    <DownloadLink href={objectUrl} filename={filename} />
                </div>
            </div>
        );
    }

    // ── Text / Code ──────────────────────────────────────────────────────────
    if (isText) {
        const label    = langLabel(mime, filename);
        const rawLines = (textContent ?? '').split('\n');
        const preview  = rawLines.slice(0, PREVIEW_LINES).join('\n').slice(0, PREVIEW_CHARS);
        const isTrunc  = textTruncated || rawLines.length > PREVIEW_LINES || (textContent ?? '').length > PREVIEW_CHARS;

        return (
            <div ref={rootRef} style={cardBase}>
                <div style={cardHeader}>
                    <FileCode size={14} style={{ opacity: 0.6, flexShrink: 0 }} />
                    <span style={{ fontSize: '0.8rem', fontWeight: 500, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.85 }}>
                        {filename}
                    </span>
                    <span style={badge('#25E0C8')}>{label}</span>
                </div>

                <div style={{
                    padding: '10px 12px',
                    fontFamily: '"JetBrains Mono","Fira Code","Cascadia Code",ui-monospace,monospace',
                    fontSize: '0.75rem', lineHeight: '1.6',
                    whiteSpace: 'pre-wrap', wordBreak: 'break-all',
                    overflowY: 'hidden', color: 'rgb(var(--cl-bright-rgb) / 0.75)',
                    minHeight: textContent === null ? '72px' : undefined,
                    display: 'flex', flexDirection: 'column',
                    alignItems: textContent === null ? 'center' : undefined,
                    justifyContent: textContent === null ? 'center' : undefined,
                }}>
                    {textContent === null
                        ? <span style={{ opacity: 0.5, fontFamily: 'sans-serif', color: previewError ? 'var(--cl-flash)' : undefined }}>{previewError ?? i18n.t('Loading preview…')}</span>
                        : preview || <span style={{ opacity: 0.3, fontStyle: 'italic' }}>{i18n.t('(empty file)')}</span>
                    }
                    {textContent !== null && isTrunc && (
                        <span style={{ opacity: 0.3, marginTop: '4px' }}>…</span>
                    )}
                </div>

                <div style={cardFooter}>
                    <DownloadLink href={objectUrl} filename={filename} />
                </div>
            </div>
        );
    }

    // ── Generic ──────────────────────────────────────────────────────────────
    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 14px', background: 'rgb(var(--cl-bright-rgb) / 0.04)', borderRadius: '12px', width: '100%', maxWidth: '400px' }}>
            <FileText size={20} style={{ opacity: 0.4, flexShrink: 0 }} />
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                <span style={{ fontWeight: 500, fontSize: '0.95rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{filename}</span>
                {/* When we got here because playback failed, say so — otherwise
                    a video silently rendering as a file row looks like a bug. */}
                <span style={{ fontSize: '0.75rem', opacity: 0.5 }}>
                    {mediaError ? i18n.t('Can\'t play this format here — download to watch') : mime}
                </span>
            </div>
            <a href={objectUrl} download={filename}
                onClick={e => { if (isExecutableFilename(filename)) { e.preventDefault(); void saveReceivedFile(objectUrl, filename); } }}
                style={{ color: 'var(--cl-text)', opacity: 0.6, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '32px', height: '32px', borderRadius: '8px', background: 'rgb(var(--cl-bright-rgb) / 0.06)', textDecoration: 'none' }}
                onMouseOver={e => { e.currentTarget.style.opacity = '1'; e.currentTarget.style.background = 'rgb(var(--cl-bright-rgb) / 0.12)'; }}
                onMouseOut={e => { e.currentTarget.style.opacity = '0.6'; e.currentTarget.style.background = 'rgb(var(--cl-bright-rgb) / 0.06)'; }}>
                <Download size={16} />
            </a>
        </div>
    );
};

export default FileViewer;
