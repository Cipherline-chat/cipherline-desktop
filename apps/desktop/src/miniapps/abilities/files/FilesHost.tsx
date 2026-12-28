/**
 * The host's own surfaces for files (contract §32), mounted once beside the frame layer: the drop zone over apps that take
 * files, the transfers button with its window, and the "share to a channel" window. All drawn outside the app frames.
 */
import { ClCheck } from '../../../components/cl/ClCheck';
import { currentSlot, subscribeSlot } from './slot';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, FileUp, Hash, Search, X } from 'lucide-react';
import { ClButton, ClInput, ClModal } from '../../../components/cl';
import { DialogBody, DialogError, DialogFooter, DialogHeader } from '../../../components/dialog/DialogFrame';
import { useToast } from '../../../contexts/ToastContext';
import { safeDisplayFilename } from '../../../utils/fileSafety';
import { linkableChannels } from '../../../utils/channelRefs';
import { t } from '../../../i18n';
import { useBorrowedKeyboard } from '../../bridge/keyboardHandover';
import { mentionsLinks } from '../../mentions/host';
import { miniappsStore } from '../../store';
import { closeShare, currentShare, handToChat, subscribeShare, type ShareRequest } from './share';
import { dropTargets, subscribeDropTargets, type DropTarget } from './targets';
import {
    cancelAllTransfers, cancelTransfer, keepTransfer, listenForTransfers, removeTransfer, resumeTransfer, subscribeTransfers, transfers,
    type TransferView,
} from './transfers';
import { takeDrop } from './index';
import { nativeFiles } from './native';
import { SaveMany } from './SaveMany';
import { size } from './size';
import './files.css';

export const FilesHost: React.FC = () => {
    useEffect(() => {
        listenForTransfers();
        return () => cancelAllTransfers(); // signed out
    }, []);
    return <>
        <DropZones />
        <Transfers />
        <Share />
        <SaveMany />
    </>;
};

// ── drop zone ──────────────────────────────────────────────────────────────

/** A drag over the window stops telling us about itself when it leaves or is dropped elsewhere. */
const DRAG_QUIET_MS = 500;

const hasFiles = (e: DragEvent): boolean => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');

/** Where the app is on screen, or null when it is hidden or something of Cipherline's lies over it. */
function appRect(installId: string): DOMRect | null {
    const el = document.querySelector(`.mapp-layer .mapp-positioned[data-mapp-view="${CSS.escape(installId)}"]:not(.mapp-positioned--leaving)`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 40 || getComputedStyle(el).visibility === 'hidden') return null;
    const top = document.elementFromPoint?.(r.left + r.width / 2, r.top + r.height / 2);
    return !top || el.contains(top) || !!top.closest('[data-cl-app-drop]') ? r : null;
}

function useDraggingFiles(active: boolean): [boolean, () => void] {
    const [dragging, setDragging] = useState(false);
    const quiet = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const stop = () => { clearTimeout(quiet.current); setDragging(false); };
    useEffect(() => {
        if (!active) return;
        const seen = () => {
            setDragging(true);
            clearTimeout(quiet.current);
            quiet.current = setTimeout(() => setDragging(false), DRAG_QUIET_MS);
        };
        const onDrag = (e: DragEvent) => { if (hasFiles(e)) seen(); };
        // A file dragged straight onto a frame: the frame says so (electron clapp-handler FILE_DRAG_JS). Nothing else is in it.
        const onMessage = (e: MessageEvent) => {
            if ((e.data as { cl?: unknown } | null)?.cl !== 'filedrag') return;
            if ([...document.querySelectorAll('.mapp-layer iframe')].some((f) => (f as HTMLIFrameElement).contentWindow === e.source)) seen();
        };
        const onDrop = () => { clearTimeout(quiet.current); setTimeout(() => setDragging(false), 0); };
        window.addEventListener('dragenter', onDrag, true);
        window.addEventListener('dragover', onDrag, true);
        window.addEventListener('drop', onDrop, true);
        window.addEventListener('message', onMessage);
        return () => {
            clearTimeout(quiet.current);
            window.removeEventListener('dragenter', onDrag, true);
            window.removeEventListener('dragover', onDrag, true);
            window.removeEventListener('drop', onDrop, true);
            window.removeEventListener('message', onMessage);
        };
    }, [active]);
    return [dragging && active, stop];
}

const DropZones: React.FC = () => {
    const targets = useSyncExternalStore(subscribeDropTargets, dropTargets, dropTargets);
    const [dragging, stop] = useDraggingFiles(targets.length > 0);
    const toast = useToast();
    if (!dragging) return null;
    const drop = async (e: React.DragEvent, target: DropTarget) => {
        e.preventDefault();
        e.stopPropagation();
        stop();
        if (nativeFiles()?.fileDrop === false) return;
        try {
            const r = await takeDrop(target.frame);
            target.dropped(r.files);
            if (r.skipped) toast.push({ kind: 'warning', title: t('Not everything was added'), message: t('Folders and very large files can\'t be given to an app.') });
        } catch {
            toast.push({ kind: 'error', title: t('Not added'), message: t('That file could not be opened.') });
        }
    };
    return createPortal(
        <>
            {targets.map((target) => {
                const r = appRect(target.frame.install_id);
                if (!r) return null;
                return (
                    <div
                        key={target.frame.owner} className="mapp-drop" data-cl-app-drop="" style={{ left: r.left, top: r.top, width: r.width, height: r.height }}
                        onDragEnter={(e) => e.preventDefault()}
                        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = nativeFiles()?.fileDrop === false ? 'none' : 'copy'; }}
                        onDrop={(e) => void drop(e, target)}
                    >
                        <div className="mapp-drop-card">
                            <FileUp size={22} aria-hidden="true" />
                            {nativeFiles()?.fileDrop === false
                                ? <div className="mapp-drop-title">{t('Add files with the button in {app}.', { app: target.appName })}</div>
                                : <>
                                    <div className="mapp-drop-title">{t('Drop to give the file to {app}', { app: target.appName })}</div>
                                    <div className="mapp-drop-hint">{t('The app can read what is in it.')}</div>
                                </>}
                        </div>
                    </div>
                );
            })}
        </>,
        document.body,
    );
};

// ── transfers ──────────────────────────────────────────────────────────────

export function failText(x: TransferView): string {
    switch (x.fail) {
        case 'stalled': return t('Nothing moved for too long.');
        case 'status': return t('The website refused it ({status}).', { status: x.status ?? 0 });
        case 'redirect': return t('The website sent it somewhere else.');
        case 'not_approved': return t('The address is not one this app may use.');
        case 'too_large': return t('The file is too large.');
        case 'no_space': return t('Your disk is too full.');
        case 'length': return t('The website sent less than it said it would.');
        case 'encoding': return t('The website sent it in a form that can\'t be saved.');
        case 'changed': return t('The file changed or was moved on your computer.');
        case 'disk': return t('The file could not be written.');
        default: return t('The connection broke.');
    }
}

const percent = (x: TransferView): number | null => (x.total ? Math.min(100, Math.floor((x.done / x.total) * 100)) : null);

function stateText(x: TransferView): string {
    if (x.state === 'done') return t('Finished, {size}', { size: size(x.done) });
    if (x.state === 'canceled') return t('Canceled');
    if (x.state === 'failed') return failText(x);
    if (x.waiting) return t('Waiting for {site}', { site: x.site });
    const p = percent(x);
    return p === null ? t('{size} so far', { size: size(x.done) }) : t('{done} of {total}', { done: size(x.done), total: size(x.total!) });
}

const Row: React.FC<{ x: TransferView }> = ({ x }) => {
    const name = safeDisplayFilename(x.name);
    const running = x.state === 'running';
    const p = percent(x);
    return (
        <li className="mapp-xfer" data-state={x.state} data-testid="transfer-row">
            <div className="mapp-xfer-icon" aria-hidden="true">{x.direction === 'up' ? <ArrowUp size={16} /> : <ArrowDown size={16} />}</div>
            <div className="mapp-xfer-main">
                <div className="mapp-xfer-name" title={name}>{name}</div>
                <div className="mapp-xfer-sub">
                    {x.direction === 'up' ? t('{app}, to {site}', { app: x.appName, site: x.site }) : t('{app}, from {site}', { app: x.appName, site: x.site })}
                </div>
                {running && (
                    <div className={`mapp-xfer-bar${p === null || x.waiting ? ' mapp-xfer-bar--unknown' : ''}`} role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={100} {...(p === null ? {} : { 'aria-valuenow': p })}>
                        <span style={p === null || x.waiting ? undefined : { width: `${p}%` }} />
                    </div>
                )}
                <div className={`mapp-xfer-state${x.state === 'failed' ? ' mapp-xfer-state--bad' : ''}`}>{stateText(x)}</div>
                {running && (
                    <label className="mapp-xfer-keep">
                        <ClCheck checked={x.keep} onChange={(e) => keepTransfer(x.id, e.target.checked)} />
                        {t('Keep going if I close the app')}
                    </label>
                )}
            </div>
            <div className="mapp-xfer-actions">
                {running && <ClButton size="sm" variant="ghost" onClick={() => cancelTransfer(x.id)} ariaLabel={t('Cancel {name}', { name })}>{t('Cancel')}</ClButton>}
                {x.state === 'failed' && x.resumable && <ClButton size="sm" onClick={() => resumeTransfer(x.id)} ariaLabel={t('Continue {name}', { name })}>{t('Continue')}</ClButton>}
                {!running && <ClButton size="sm" variant="ghost" onClick={() => removeTransfer(x.id)} ariaLabel={t('Remove {name} from the list', { name })}>{t('Remove')}</ClButton>}
            </div>
        </li>
    );
};

const TransfersDialog: React.FC<{ items: readonly TransferView[]; close: () => void }> = ({ items, close }) => {
    useBorrowedKeyboard();
    const finished = items.filter((x) => x.state !== 'running');
    return (
        <ClModal open onClose={close} width={480} label={t('Transfers')} cardClassName="dlg-card">
            <DialogHeader
                icon={<ArrowDown size={20} aria-hidden="true" />} title={t('Transfers')}
                subtitle={t('Files going between your computer and an app\'s websites.')}
                trailing={<button type="button" className="mapp-icon-btn" onClick={close} aria-label={t('Close')}><X size={16} aria-hidden="true" /></button>}
            />
            <DialogBody>
                {!items.length && <div className="dlg-empty">{t('Nothing is being sent or saved.')}</div>}
                <ul className="mapp-xfers">{[...items].reverse().map((x) => <Row key={x.id} x={x} />)}</ul>
            </DialogBody>
            <DialogFooter hint={t('Nothing here passes through Cipherline.')}>
                <ClButton size="sm" variant="ghost" disabled={!finished.length} onClick={() => finished.forEach((x) => removeTransfer(x.id))}>{t('Clear finished')}</ClButton>
                <ClButton size="sm" onClick={close}>{t('Done')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};

/** How long "Transfers finished" stays before it leaves by itself. A failure stays until the member deals with it. */
export const TRANSFER_NOTICE_MS = 6000;

export const Transfers: React.FC = () => {
    const items = useSyncExternalStore(subscribeTransfers, transfers, transfers);
    const slot = useSyncExternalStore(subscribeSlot, currentSlot, currentSlot);
    const [open, setOpen] = useState(false);
    // All of them ended well: which ones, so that a transfer that ends later shows the notice again.
    const ended = items.every((x) => x.state === 'done' || x.state === 'canceled') ? items.map((x) => x.id).join() : '';
    const [left, setLeft] = useState('');
    useEffect(() => {
        if (!ended) return;
        const timer = setTimeout(() => setLeft(ended), TRANSFER_NOTICE_MS);
        return () => clearTimeout(timer);
    }, [ended]);
    const quiet = !!ended && left === ended;
    if (!items.length) return null;
    const running = items.filter((x) => x.state === 'running');
    const failed = items.filter((x) => x.state === 'failed').length;
    const only = running.length === 1 ? percent(running[0]) : null;
    const label = running.length
        ? (only !== null ? t('1 transfer, {percent}%', { percent: only }) : t('{count, plural, one {# transfer} other {# transfers}}', { count: running.length }))
        : failed ? t('Transfer failed') : t('Transfers finished');
    return (
        <>
            {createPortal(
            /* Quiet = not to be seen, but still there for the pointer and the keyboard. */
            <button type="button" className={`mapp-xfer-chip${failed && !running.length ? ' mapp-xfer-chip--bad' : ''}${slot ? ' mapp-xfer-chip--bar' : ''}${quiet ? ' mapp-xfer-chip--quiet' : ''}`} onClick={() => setOpen(true)} title={label}>
                <ArrowDown size={15} aria-hidden="true" />
                <span>{label}</span>
            </button>,
                slot ?? document.body,
            )}
            {open && createPortal(<TransfersDialog items={items} close={() => setOpen(false)} />, document.body)}
        </>
    );
};

// ── share to a channel ─────────────────────────────────────────────────────

const Share: React.FC = () => {
    const r = useSyncExternalStore(subscribeShare, currentShare, currentShare);
    return r ? <ShareDialog r={r} /> : null;
};

const ShareDialog: React.FC<{ r: ShareRequest }> = ({ r }) => {
    useBorrowedKeyboard();
    const [query, setQuery] = useState('');
    const [busy, setBusy] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const links = mentionsLinks();
    const channels = linkableChannels(links?.channels(r.serverId), r.serverId)
        .filter((c) => c.kind === 'text').sort((a, b) => a.position - b.position)
        .filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()));
    const name = safeDisplayFilename(r.name);
    const pick = async (channelId: string) => {
        setError(null);
        setBusy(0);
        try {
            const file = await r.load((p) => setBusy(Math.floor(p * 100)));
            if (currentShare() !== r) return; // closed while reading
            if (!links?.openChannel(r.serverId, channelId)) throw new Error('gone');
            // the app covers the chat: put it beside the app, as a click on the channel does, so the file is seen
            miniappsStore.showCompanion(r.serverId);
            handToChat(channelId, [file]);
            closeShare();
        } catch {
            setBusy(null);
            setError(t('That did not work. The file may have been moved.'));
        }
    };
    return (
        <ClModal open onClose={closeShare} width={440} label={t('Share a file')} cardClassName="dlg-card">
            <DialogHeader
                icon={<FileUp size={20} aria-hidden="true" />} title={t('Share a file')}
                subtitle={t('{name} goes into the message box. You send it from there.', { name })}
                trailing={<button type="button" className="mapp-icon-btn" onClick={closeShare} aria-label={t('Close')}><X size={16} aria-hidden="true" /></button>}
            />
            <DialogBody>
                <div className="mapp-share-search">
                    <Search size={14} aria-hidden="true" />
                    <ClInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Search channels')} aria-label={t('Search channels')} />
                </div>
                <ul className="mapp-share-rows">
                    {channels.map((c) => (
                        <li key={c.channel_id}>
                            <button type="button" className="mapp-share-row" disabled={busy !== null} onClick={() => void pick(c.channel_id)}>
                                <Hash size={16} aria-hidden="true" /><span>{c.name}</span>
                            </button>
                        </li>
                    ))}
                </ul>
                {!channels.length && <div className="dlg-empty">{t('No channel matches.')}</div>}
            </DialogBody>
            {error && <DialogError>{error}</DialogError>}
            <DialogFooter hint={busy === null ? t('{app} is not told where you share it.', { app: r.appName }) : t('Reading the file, {percent}%', { percent: busy })}>
                <ClButton size="sm" variant="ghost" onClick={closeShare}>{t('Cancel')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
