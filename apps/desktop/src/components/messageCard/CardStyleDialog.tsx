/**
 * "Style this message" / "Edit style": the card editor in a roomy dialog.
 *
 * Opened from the composer's formatting bar (the style applies to the
 * message being written, and resets after it is sent) and from a sent
 * message's "Edit style" action (the style is sent as an edit of that
 * message). Nothing here is ever applied by default.
 */
import React, { useState } from 'react';
import type { CardStyle } from '@cipherline/shared';
import { Eraser, Paintbrush } from 'lucide-react';
import { ClModal } from '../cl';
import { DialogBody, DialogFooter, DialogHeader } from '../dialog/DialogFrame';
import { ClButton } from '../ClButton';
import { CardStyleEditor, type CardStyleLibraryApi } from './CardStyleEditor';
import { t } from '../../i18n';

export interface CardStyleDialogProps {
    open: boolean;
    /** The style the message has now (null = plain). */
    initial: CardStyle | null;
    title: string;
    /** "Use for this message" / "Save style". */
    applyLabel: string;
    previewText: string;
    previewName: string;
    previewFont?: string;
    library?: CardStyleLibraryApi;
    onApply: (style: CardStyle | null) => void;
    onClose: () => void;
}

export const CardStyleDialog: React.FC<CardStyleDialogProps> = ({ open, initial, title, applyLabel, previewText, previewName, previewFont, library, onApply, onClose }) => {
    // Mounted per opening (callers render it only while open), so each
    // opening starts from the message's current style.
    const [draft, setDraft] = useState<CardStyle | null>(initial);
    return (
        <ClModal open={open} onClose={onClose} width={1040} label={title} cardClassName="dlg-card cse-card">
            <DialogHeader icon={<Paintbrush size={18} />} title={title}
                subtitle={t('A card for posts that should stand apart: rules, announcements, events. It travels encrypted with this message only.')} />
            <DialogBody className="cse-dialog-body">
                <CardStyleEditor
                    value={draft}
                    onChange={setDraft}
                    previewText={previewText}
                    previewName={previewName}
                    previewFont={previewFont}
                    library={library}
                />
            </DialogBody>
            <DialogFooter hint={initial ? (
                <button type="button" className="dlg-foot-link cse-remove" onClick={() => onApply(null)}><Eraser size={14} aria-hidden="true" /> {t('Remove style')}</button>
            ) : undefined}>
                <ClButton variant="ghost" size="sm" onClick={onClose}>{t('Cancel')}</ClButton>
                <ClButton size="sm" onClick={() => onApply(draft)} disabled={!draft && !initial}>{applyLabel}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};

export default CardStyleDialog;
