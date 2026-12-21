import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ImagePlus, X, AlertTriangle } from 'lucide-react';
import {
    REPORT_IMAGE_ACCEPT, REPORT_IMAGE_LIMITS, checkPick, releasePicked, shrinkImage,
    type PickedImage, type PickProblem,
} from '../../utils/reportImages';
import * as i18n from '../../i18n';

/**
 * "Add pictures" row for Report a problem and Make a suggestion. Pictures are only ever the ones the
 * user picks here; nothing is attached on its own. State lives in the parent (so it can upload them
 * after the report is stored); this component only edits that list.
 */
export interface ReportImagePickerProps {
    images: PickedImage[];
    onChange: (next: PickedImage[]) => void;
    disabled?: boolean;
    idPrefix: string;
}

const problemCopy = (p: PickProblem): string => {
    if (p === 'type') return i18n.t('Only PNG, JPEG, WebP or GIF pictures can be added.');
    if (p === 'size') return i18n.t('That picture is too large. Try a smaller screenshot.');
    if (p === 'limit') return i18n.t('You can add up to {maxPerParent} pictures.', { maxPerParent: REPORT_IMAGE_LIMITS.maxPerParent });
    return i18n.t('That picture couldn’t be read.');
};

let seq = 0;

export const ReportImagePicker: React.FC<ReportImagePickerProps> = ({ images, onChange, disabled, idPrefix }) => {
    const inputRef = useRef<HTMLInputElement>(null);
    const [problem, setProblem] = useState<PickProblem | null>(null);
    const [busy, setBusy] = useState(false);
    const latest = useRef(images);
    latest.current = images;

    const add = useCallback(async (files: File[]) => {
        setProblem(null);
        if (files.length === 0) return;
        setBusy(true);
        let list = latest.current;
        let firstProblem: PickProblem | null = null;
        for (const f of files) {
            const p = checkPick(f, list.length);
            if (p) { firstProblem = firstProblem ?? p; continue; }
            try {
                const blob = await shrinkImage(f);
                list = [...list, { id: `${idPrefix}-${++seq}`, blob, url: URL.createObjectURL(blob), name: f.name }];
            } catch {
                firstProblem = firstProblem ?? 'unreadable';
            }
        }
        onChange(list);
        setProblem(firstProblem);
        setBusy(false);
    }, [idPrefix, onChange]);

    const remove = (id: string) => {
        const gone = images.find(i => i.id === id);
        if (gone) releasePicked([gone]);
        setProblem(null);
        onChange(images.filter(i => i.id !== id));
    };

    // Free the thumbnails when the dialog goes away.
    useEffect(() => () => releasePicked(latest.current), []);

    const full = images.length >= REPORT_IMAGE_LIMITS.maxPerParent;

    return (
        <div className="rp-field ri-picker">
            <span className="rp-label" id={`${idPrefix}-ri-label`}>
                {i18n.t('Screenshots')} <small>{i18n.t('Optional')}</small>
            </span>
            {images.length > 0 && (
                <ul className="ri-thumbs" aria-labelledby={`${idPrefix}-ri-label`}>
                    {images.map((im, n) => (
                        <li key={im.id} className="ri-thumb">
                            <img src={im.url} alt={i18n.t('Picture {n} you added', { n: n + 1 })} />
                            <button type="button" className="ri-x" onClick={() => remove(im.id)} disabled={disabled}
                                aria-label={i18n.t('Remove picture {n}', { n: n + 1 })}>
                                <X size={13} aria-hidden />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            <div className="ri-actions">
                <button type="button" className="ri-add" onClick={() => inputRef.current?.click()} disabled={disabled || busy || full}>
                    <ImagePlus size={15} aria-hidden /> {busy ? i18n.t('Adding…') : i18n.t('Add pictures')}
                </button>
                <span className="rp-help">{i18n.t('{count} of {max}', { count: images.length, max: REPORT_IMAGE_LIMITS.maxPerParent })}</span>
            </div>
            <input
                ref={inputRef}
                type="file"
                accept={REPORT_IMAGE_ACCEPT}
                multiple
                hidden
                data-testid="ri-input"
                onChange={e => { const fs = Array.from(e.target.files ?? []); e.target.value = ''; void add(fs); }}
            />
            {problem && (
                <div className="rp-err" role="alert"><AlertTriangle size={13} aria-hidden /> {problemCopy(problem)}</div>
            )}
            <div className="rp-help">
                {i18n.t('Only the pictures you add here are sent, and our team sees them as they are. Hide anything private first.')}
            </div>
        </div>
    );
};

export default ReportImagePicker;
