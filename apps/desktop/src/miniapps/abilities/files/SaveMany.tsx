/** The one question of `files.saveMany`, then its progress and what became of each file (contract §32.7). Host UI only. */
import React, { useSyncExternalStore } from 'react';
import { FolderDown, TriangleAlert } from 'lucide-react';
import { ClButton, ClModal } from '../../../components/cl';
import { DialogBody, DialogFooter, DialogHeader } from '../../../components/dialog/DialogFrame';
import { isExecutableFilename, safeDisplayFilename } from '../../../utils/fileSafety';
import { t } from '../../../i18n';
import { useBorrowedKeyboard } from '../../bridge/keyboardHandover';
import { closeMany, currentMany, subscribeMany, type ManyItem, type ManyView } from './many';
import { size } from './size';

export const SaveMany: React.FC = () => {
    const v = useSyncExternalStore(subscribeMany, currentMany, currentMany);
    return v ? <ManyDialog v={v} /> : null;
};

function itemText(i: ManyItem): string {
    switch (i.state) {
        case 'saved':
        case 'renamed': return i.finalName && i.finalName !== i.name ? t('Saved as {name}', { name: safeDisplayFilename(i.finalName) }) : i.state === 'renamed' ? t('Saved under this name') : t('Saved');
        case 'failed': return i.reason === 'disk_full' ? t('Not saved: your disk is full') : i.reason === 'no_permission' ? t('Not saved: no permission to write there') : t('Not saved: it could not be written');
        case 'canceled': return t('Canceled');
        default: return size(i.size);
    }
}

const ManyDialog: React.FC<{ v: ManyView }> = ({ v }) => {
    useBorrowedKeyboard();
    const total = v.items.reduce((n, i) => n + i.size, 0);
    const written = v.items.reduce((n, i) => n + (i.state ? i.size : i.written), 0);
    const count = v.items.length;
    const saved = v.items.filter((i) => i.state === 'saved' || i.state === 'renamed').length;
    const risky = v.items.filter((i) => isExecutableFilename(i.name)).length;
    const asking = v.phase === 'ask' || v.phase === 'folder';
    const percent = total ? Math.min(100, Math.floor((written / total) * 100)) : Math.floor((v.items.filter((i) => i.state).length / count) * 100);
    const title = asking
        ? t('{count, plural, one {Save # file?} other {Save # files?}}', { count })
        : v.phase === 'saving' ? t('Saving files') : t('{saved} of {count} saved', { saved, count });
    const subtitle = asking
        ? t('{app} wants to save them to your computer, {size} in all.', { app: v.appName, size: size(total) })
        : t('From {app}', { app: v.appName });
    const close = v.phase === 'ask' ? () => v.answer(false) : v.phase === 'done' ? () => closeMany(v.owner) : () => {};
    return (
        <ClModal open onClose={close} closeOnOverlay={false} width={480} label={title} cardClassName="dlg-card">
            <DialogHeader icon={<FolderDown size={20} aria-hidden="true" />} title={title} subtitle={subtitle} />
            <DialogBody>
                {asking && risky > 0 && (
                    <div className="mapp-many-warn">
                        <TriangleAlert size={15} aria-hidden="true" />
                        <span>{t('{count, plural, one {# of them can run a program on your computer.} other {# of them can run a program on your computer.}} Only save if you trust {app} and were expecting this.', { count: risky, app: v.appName })}</span>
                    </div>
                )}
                {v.phase === 'saving' && (
                    <div className="mapp-xfer-bar" role="progressbar" aria-label={t('Saving files')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
                        <span style={{ width: `${percent}%` }} />
                    </div>
                )}
                <ul className="mapp-many-rows" tabIndex={0} aria-label={t('Files')}>
                    {v.items.map((i, n) => {
                        const name = safeDisplayFilename(i.name);
                        const warn = isExecutableFilename(i.name);
                        return (
                            <li key={n} className="mapp-many-row" data-state={i.state ?? 'waiting'} data-risky={warn || undefined}>
                                <span className="mapp-many-name" title={name}>{name}</span>
                                {warn && <span className="mapp-many-risk"><TriangleAlert size={12} aria-hidden="true" />{t('Can run a program')}</span>}
                                <span className={`mapp-many-state${i.state === 'failed' ? ' mapp-xfer-state--bad' : ''}`}>{itemText(i)}</span>
                            </li>
                        );
                    })}
                </ul>
            </DialogBody>
            <DialogFooter hint={v.phase === 'ask' ? t('You choose the folder next. Nothing is replaced.') : v.phase === 'folder' ? t('Choose a folder in the window that opened.') : v.phase === 'saving' ? t('{percent}% saved', { percent }) : ''}>
                {asking && <>
                    <ClButton size="sm" variant="ghost" disabled={v.phase !== 'ask'} onClick={() => v.answer(false)}>{t('Cancel')}</ClButton>
                    <ClButton size="sm" disabled={v.phase !== 'ask'} onClick={() => v.answer(true)}>{t('Choose folder')}</ClButton>
                </>}
                {v.phase === 'saving' && <ClButton size="sm" variant="ghost" onClick={v.cancel}>{t('Cancel')}</ClButton>}
                {v.phase === 'done' && <ClButton size="sm" onClick={() => closeMany(v.owner)}>{t('Done')}</ClButton>}
            </DialogFooter>
        </ClModal>
    );
};
