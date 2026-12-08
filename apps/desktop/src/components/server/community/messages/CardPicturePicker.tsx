import React, { useRef, useState } from 'react';
import { ImagePlus, ImageOff } from 'lucide-react';
import { ClButton } from '../../../cl';
import { bytesToBase64, reencodeThumb, sniffImageMime } from '../../../../utils/linkEmbeds/thumb';
import { CARD_PICTURE_ACCEPT, PICTURE_COPY, pictureLabel, prepareCardPicture, type DraftPicture, type PictureFailure, type PicturePrepDeps } from '../../../messageCard/cardPicture';
import { t } from '../../../../i18n';

/** Opening the bytes first tells a damaged file ("Couldn't read that file") from a picture that simply will not fit ("too big"). */
const REAL_DEPS: PicturePrepDeps = {
    reencode: async (bytes, maxEdge) => {
        try { (await createImageBitmap(new Blob([bytes as BlobPart]))).close(); } catch { return 'undecodable'; }
        return reencodeThumb(bytes, maxEdge);
    },
    sniff: sniffImageMime,
    toBase64: bytesToBase64,
};

/**
 * The card builder's "Picture" step: Add picture, then Replace / Remove. The chosen file is shrunk and re-encoded on this device straight away
 * (messageCard/cardPicture.ts) and kept in the draft; it is encrypted and uploaded only when the card is posted, pinned or scheduled. The
 * preview beside the builder draws it behind the same explicit-image guard members get. `deps` is injectable for tests.
 */
export const CardPicturePicker: React.FC<{
    /** The local picture waiting to be uploaded, if any. */
    picture: DraftPicture | undefined;
    /** True when the card already carries an uploaded picture reference (from a saved or templated card): shown as attached, replaceable and removable. */
    hasUploaded?: boolean;
    onChange: (next: DraftPicture | null) => void;
    deps?: PicturePrepDeps;
}> = ({ picture, hasUploaded = false, onChange, deps = REAL_DEPS }) => {
    const input = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<Exclude<PictureFailure, 'upload'> | null>(null);
    const has = !!picture || hasUploaded;

    const choose = async (file: File | undefined) => {
        if (input.current) input.current.value = ''; // the same file can be chosen again after an error
        if (!file) return;
        setBusy(true); setErr(null);
        try {
            const r = await prepareCardPicture(file, deps);
            if (r.ok) onChange(r.picture); else setErr(r.reason);
        } finally { setBusy(false); }
    };

    return (
        <section className="mcb-step" aria-labelledby="msg-s-pic" data-testid="msg-picture">
            <div className="mcb-step-head"><h4 className="mcb-step-title" id="msg-s-pic">{t('Picture')}</h4></div>
            <input ref={input} type="file" accept={CARD_PICTURE_ACCEPT} hidden data-testid="msg-picture-input" aria-label={t('Choose a picture for the card')} onChange={e => void choose(e.target.files?.[0])} />
            {!has ? (
                <>
                    <p className="mcm-hint">{t('Optional. PNG, JPEG or WebP. It is shrunk on this device and encrypted like any file you send.')}</p>
                    <div className="mmsg-pic">
                        <ClButton size="sm" variant="ghost" loading={busy} disabled={busy} onClick={() => input.current?.click()}><ImagePlus size={14} aria-hidden="true" /> {' '}{t('Add picture')}</ClButton>
                    </div>
                </>
            ) : (
                <div className="mmsg-pic">
                    <span className="mmsg-pic-name" data-testid="msg-picture-label">
                        <ImagePlus size={14} aria-hidden="true" /> {' '}{t('Picture added')}{picture && <span className="mmsg-pic-meta">{pictureLabel(picture)}</span>}
                    </span>
                    <ClButton size="sm" variant="ghost" loading={busy} disabled={busy} onClick={() => input.current?.click()}>{t('Replace')}</ClButton>
                    <ClButton size="sm" variant="ghost" disabled={busy} onClick={() => { setErr(null); onChange(null); }}>{t('Remove')}</ClButton>
                </div>
            )}
            {busy && <p className="mcb-mini" role="status">{t('Shrinking the picture…')}</p>}
            {err && <p className="mcm-err mmsg-pic-err" role="alert" data-testid="msg-picture-error"><ImageOff size={14} aria-hidden="true" /><span>{PICTURE_COPY[err]}</span></p>}
        </section>
    );
};
