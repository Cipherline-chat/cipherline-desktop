/** "You are in a game": asked by the host about a table in ANOTHER game app (oneTable.ts). The game kit asks about its own. */
import React, { useEffect, useSyncExternalStore } from 'react';
import { Gamepad2 } from 'lucide-react';
import { ClButton, ClModal } from '../../components/cl';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from '../../components/dialog/DialogFrame';
import { t } from '../../i18n';
import { currentOneTable, dropOneTableAsk, subscribeOneTable } from './oneTable';
import '../ui/miniapps.css';
import { roomWord } from '../mini/rules';

export const OneTableDialog: React.FC<{ token: string | null }> = ({ token }) => {
    const ask = useSyncExternalStore(subscribeOneTable, currentOneTable, currentOneTable);
    useEffect(() => () => dropOneTableAsk(), [token]);
    if (!ask) return null;
    const { held, how, answer } = ask;
    const party = roomWord(held.appId) === 'party';
    const title = !held.playing ? (party ? t('You have a party waiting') : t('You have a table waiting')) : party ? t('You are in a party') : t('You are in a game');
    return (
        <ClModal open onClose={() => answer('cancel')} cardClassName="dlg-card dlg-card--confirm mapp-onetable" label={title}>
            <DialogHeader tone="default" icon={<Gamepad2 size={18} strokeWidth={2.2} />} title={title} />
            <DialogBody>
                <DialogText>{held.serverName ? t('“{table}” in {app} on {server}. You can have one at a time.', { table: held.title, app: held.appName, server: held.serverName })
                        : t('“{table}” in {app}. You can have one at a time.', { table: held.title, app: held.appName })}</DialogText>
                <DialogText>
                    {held.playing ? (party ? t('If you leave, you are out of that party and it goes on without you.') : t('If you leave, you are out of that game and it goes on without you.'))
                        : held.others ? (party ? t('If you leave, the party stays open for the others.') : t('If you leave, the table stays open for the others.')) : t('Nobody else is there yet.')}
                </DialogText>
            </DialogBody>
            <DialogFooter>
                <ClButton variant="ghost" size="sm" onClick={() => answer('cancel')}>{t('Cancel')}</ClButton>
                <ClButton variant="danger" size="sm" onClick={() => answer('leave')}>{how === 'create' ? t('Leave and open') : t('Leave and join')}</ClButton>
                <ClButton size="sm" onClick={() => answer('back')}>{held.playing ? (party ? t('Back to my party') : t('Back to my game')) : party ? t('Go to my party') : t('Go to my table')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
