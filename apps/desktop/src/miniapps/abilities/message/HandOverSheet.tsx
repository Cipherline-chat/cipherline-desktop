/**
 * "Give this message to <app>" (contract §40.2), drawn by Cipherline: what goes, where it goes when the app is a
 * connected one, and which files go with their contents. Nothing is handed over until the member says so.
 */
import React, { useState, useSyncExternalStore } from 'react';
import { MessageSquareShare } from 'lucide-react';
import { ClButton, ClModal } from '../../../components/cl';
import { ClCheckbox } from '../../../components/cl/ClCheckbox';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from '../../../components/dialog/DialogFrame';
import { t } from '../../../i18n';
import { formatBytes } from '../../../utils/formatBytes';
import { currentAsk, seenByWords, subscribeAsk, type OpenAsk } from './sheetState';
import '../../ui/miniapps.css';

export const HandOverSheetHost: React.FC = () => {
    const open = useSyncExternalStore(subscribeAsk, currentAsk, currentAsk);
    return open ? <Sheet key={`${open.ask.app} ${open.ask.action} ${open.ask.text.length}`} open={open} /> : null;
};

const Sheet: React.FC<{ open: OpenAsk }> = ({ open }) => {
    const { ask } = open;
    const [ticked, setTicked] = useState<number[]>([]);
    const cancel = () => open.answer(null);
    const title = t('Give this message to {app}', { app: ask.app });
    return (
        <ClModal open onClose={cancel} width={460} label={title} cardClassName="dlg-card">
            <DialogHeader icon={<MessageSquareShare size={18} />} title={title} subtitle={ask.action} />
            <DialogBody className="mapp-inbox-body">
                <div className="mapp-hand-quote" data-testid="mapp-hand-quote">
                    <div className="mapp-hand-author">{ask.author}</div>
                    {ask.text && <div className="mapp-hand-text" tabIndex={0}>{ask.text}</div>}
                </div>
                {ask.attachments.map((a, i) => (
                    <div key={i} className="mapp-hand-file">
                        <ClCheckbox
                            checked={ticked.includes(i)}
                            disabled={!a.ready}
                            onChange={(on) => setTicked((l) => (on ? [...l, i] : l.filter((x) => x !== i)))}
                            label={(
                                <span className="mapp-hand-file-text">
                                    <span className="mapp-hand-file-name">{t('Include the contents of {name}', { name: a.name })}</span>
                                    <span className="mapp-inbox-meta">{a.ready ? formatBytes(a.size) : t('Open the file in the chat first.')}</span>
                                </span>
                            )}
                        />
                    </div>
                ))}
                <DialogText>{ask.attachments.length
                    ? t('The app gets this message, who wrote it, when, a link to it, and each file\'s name, size and type.')
                    : t('The app gets this message, who wrote it, when, and a link to it.')}</DialogText>
                <DialogText><span data-testid="mapp-hand-seen">{seenByWords(ask.server)}</span></DialogText>
                {ask.goesTo.length > 0 && (
                    <DialogText><strong data-testid="mapp-hand-goes">{t('It can be sent to {sites}.', { sites: ask.goesTo.join(', ') })}</strong></DialogText>
                )}
            </DialogBody>
            <DialogFooter hint={t('The writer is not told.')}>
                <ClButton variant="ghost" size="sm" onClick={cancel}>{t('Cancel')}</ClButton>
                <ClButton size="sm" onClick={() => open.answer(ticked)}>{t('Give to {app}', { app: ask.app })}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
