/**
 * "Join a call" for an app that plays into calls (`call.join`, contract §9.3). Cipherline's own list of the server's calls, outside the
 * frame: joining turns a microphone on, so an app can only ask for the list. It is not told what was picked.
 */
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Volume2, X } from 'lucide-react';
import { ClButton, ClModal } from '../../components/cl';
import { DialogBody, DialogHeader } from '../../components/dialog/DialogFrame';
import { useBorrowedKeyboard } from '../bridge/keyboardHandover';
import { mentionsLinks } from '../mentions/host';
import { closeCallChoice, currentCallChoice, subscribeCallChoice } from '../runtime/callChoice';
import { t } from '../../i18n';
import './miniapps.css';

export const JoinCallDialogHost: React.FC = () => {
    const cur = useSyncExternalStore(subscribeCallChoice, currentCallChoice, currentCallChoice);
    return cur ? <JoinCallDialog serverId={cur} /> : null;
};

const REFRESH_MS = 1_500;

const JoinCallDialog: React.FC<{ serverId: string }> = ({ serverId }) => {
    useBorrowedKeyboard();
    const read = () => [...(mentionsLinks()?.calls?.(serverId) ?? [])].sort((a, b) => Number(b.live) - Number(a.live));
    const [calls, setCalls] = useState(read);
    useEffect(() => { const i = setInterval(() => setCalls(read()), REFRESH_MS); return () => clearInterval(i); }); // people come and go while it is open
    return (
        <ClModal open onClose={closeCallChoice} width={420} label={t('Join a call')} cardClassName="dlg-card">
            <DialogHeader
                icon={<Volume2 size={20} aria-hidden="true" />} title={t('Join a call')}
                subtitle={t('Everybody in the call can hear you.')}
                trailing={<button type="button" className="mapp-icon-btn" onClick={closeCallChoice} aria-label={t('Close')}><X size={16} aria-hidden="true" /></button>}
            />
            <DialogBody>
                {!calls.length && <div className="dlg-empty">{t('There is no call here you can join.')}</div>}
                <ul className="mapp-invite-rows mapp-calls">
                    {calls.map(c => (
                        <li key={c.key}>
                            <div className="dlg-row mapp-invite-row">
                                <div className="dlg-row-av mapp-invite-av" aria-hidden="true"><Volume2 size={17} /></div>
                                <div className="mapp-invite-who">
                                    <div className="mapp-invite-name" title={c.name}>{c.name}</div>
                                    <div className="mapp-invite-sub">{c.live ? t('{count, plural, one {# person} other {# people}} in it now', { count: c.people.length }) : t('Nobody in it yet')}</div>
                                </div>
                                <ClButton size="sm" variant={c.live ? undefined : 'ghost'} onClick={() => { closeCallChoice(); c.go(); }} ariaLabel={c.live ? t('Join {name}', { name: c.name }) : t('Start a call in {name}', { name: c.name })}>
                                    {c.live ? t('Join') : t('Start')}
                                </ClButton>
                            </div>
                        </li>
                    ))}
                </ul>
            </DialogBody>
        </ClModal>
    );
};
