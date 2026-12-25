/** Rename one of My stickers, from the sticker picker's right-click menu. */
import React, { useState } from 'react';
import { Pencil } from 'lucide-react';
import { ClModal } from '../cl/ClModal';
import { ClButton } from '../ClButton';
import { ClInput } from '../cl/ClInput';
import { DialogHeader, DialogBody, DialogFooter, DialogError } from '../dialog/DialogFrame';
import { personalStickers } from '../../utils/personalEmoji/service';
import { isPersonalEmojiName } from '../../utils/personalEmoji/token';
import { sanitizeEmojiNameInput } from '../../utils/emojiNames';
import * as i18n from '../../i18n';

interface Props {
    id: string;
    name: string;
    onClose: () => void;
    overlayStyle?: React.CSSProperties;
}

export const RenameStickerDialog: React.FC<Props> = ({ id, name, onClose, overlayStyle }) => {
    const [value, setValue] = useState(name);
    const [error, setError] = useState('');
    const valid = isPersonalEmojiName(value);

    const save = () => {
        if (!valid) return;
        const res = personalStickers().rename(id, value);
        if (res.ok) { onClose(); return; }
        setError(res.error === 'duplicate_name' ? i18n.t('You already have a sticker with that name.')
            : res.error === 'not_found' ? i18n.t('That sticker is gone.')
            : i18n.t('That sticker could not be saved.'));
    };

    return (
        <ClModal open onClose={onClose} width={420} label={i18n.t('Rename sticker')} cardClassName="dlg-card" overlayStyle={overlayStyle}>
            <DialogHeader icon={<Pencil size={18} />} title={i18n.t('Rename sticker')} />
            <DialogBody>
                <ClInput
                    autoFocus
                    value={value}
                    maxLength={32}
                    autoComplete="off"
                    spellCheck={false}
                    error={!valid || !!error}
                    aria-label={i18n.t('Sticker name')}
                    onFocus={e => e.currentTarget.select()}
                    onChange={e => { setValue(sanitizeEmojiNameInput(e.target.value)); setError(''); }}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); save(); } }}
                />
                {error && <div className="mt-2"><DialogError>{error}</DialogError></div>}
            </DialogBody>
            <DialogFooter>
                <ClButton variant="ghost" size="sm" onClick={onClose}>{i18n.t('Cancel')}</ClButton>
                <ClButton size="sm" onClick={save} disabled={!valid}>{i18n.t('Save')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
