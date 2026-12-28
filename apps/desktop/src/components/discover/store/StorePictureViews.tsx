import React, { useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { ClModal } from '../../cl';
import { useModalExit } from '../../../hooks/useModalExit';
import { t } from '../../../i18n';
import { useStorePicture, type StorePicture, type StoreScreenshot } from './storePictures';

/** A store picture in a fixed-shape box: a quiet placeholder while it loads, nothing at all if it cannot be shown. */
export const StoreImage: React.FC<{ picture: StorePicture; alt: string; className?: string }> = ({ picture, alt, className }) => {
    const { url, failed } = useStorePicture(picture);
    if (failed) return null;
    return (
        <span className={['dst-pic', className ?? ''].join(' ')}>
            {url && <img src={url} alt={alt} width={picture.width} height={picture.height} draggable={false} />}
        </span>
    );
};

const shotAlt = (app: string, s: StoreScreenshot, n: number) => s.caption || t('{app} screenshot {n}', { app, n });

/** The screenshots of an app: a row to scroll, and each one opens large (arrow keys move between them, Esc closes). */
export const Screenshots: React.FC<{ app: string; shots: StoreScreenshot[] }> = ({ app, shots }) => {
    const [open, setOpen] = useState<number | null>(null);
    if (!shots.length) return null;
    return (
        <section className="dst-shots" aria-labelledby="dst-shots-h">
            <h3 id="dst-shots-h" className="dst-h3">{t('Screenshots')}</h3>
            <ul className="dst-shot-row">
                {shots.map((s, i) => (
                    <li key={s.sha256 + i} style={{ aspectRatio: `${s.width} / ${s.height}` }}>
                        <button type="button" className="dst-shot" onClick={() => setOpen(i)} aria-label={t('View larger: {name}', { name: shotAlt(app, s, i + 1) })}>
                            <StoreImage picture={s} alt={shotAlt(app, s, i + 1)} />
                        </button>
                    </li>
                ))}
            </ul>
            {open !== null && <ShotViewer app={app} shots={shots} start={open} onClose={() => setOpen(null)} />}
        </section>
    );
};

const ShotViewer: React.FC<{ app: string; shots: StoreScreenshot[]; start: number; onClose: () => void }> = ({ app, shots, start, onClose }) => {
    const { closing, handleClose } = useModalExit(onClose, 220);
    const [at, setAt] = useState(start);
    const move = (by: number) => setAt((i) => (i + by + shots.length) % shots.length);
    const s = shots[at];
    return (
        <ClModal open={!closing} onClose={handleClose} width={960} label={t('{app} screenshots', { app })}>
            <div className="dst-viewer" onKeyDown={(e) => { if (e.key === 'ArrowLeft') move(-1); else if (e.key === 'ArrowRight') move(1); }}>
                <div className="dst-viewer-bar">
                    <span aria-live="polite">{t('{n} of {total}', { n: at + 1, total: shots.length })}</span>
                    <button type="button" className="dst-viewer-btn" onClick={handleClose} aria-label={t('Close')}><X size={18} /></button>
                </div>
                <div className="dst-viewer-stage">
                    <StoreImage key={s.sha256 + at} picture={s} alt={shotAlt(app, s, at + 1)} />
                </div>
                {s.caption && <p className="dst-viewer-caption">{s.caption}</p>}
                {shots.length > 1 && (
                    <div className="dst-viewer-nav">
                        <button type="button" className="dst-viewer-btn" onClick={() => move(-1)} aria-label={t('Previous screenshot')}><ChevronLeft size={20} /></button>
                        <button type="button" className="dst-viewer-btn" onClick={() => move(1)} aria-label={t('Next screenshot')} autoFocus><ChevronRight size={20} /></button>
                    </div>
                )}
            </div>
        </ClModal>
    );
};
