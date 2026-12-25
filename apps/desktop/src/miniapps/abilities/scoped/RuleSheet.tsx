/**
 * "Who can do this" (contract §41), drawn by Cipherline: roles and members of this server. The list goes to the server;
 * the app learns an id and how many, never which.
 */
import React, { useState, useSyncExternalStore } from 'react';
import { UserCheck } from 'lucide-react';
import { ClButton, ClModal } from '../../../components/cl';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from '../../../components/dialog/DialogFrame';
import { useServerRoster } from '../../../hooks/useServerRoster';
import { t } from '../../../i18n';
import { pickedOf, WhoPicker } from '../../who/WhoPicker';
import { currentRuleAsk, subscribeRuleAsk, type OpenRuleAsk } from './sheetState';
import { ruleWords } from './words';
import '../../ui/miniapps.css';

export const RuleSheetHost: React.FC<{ token: string | null }> = ({ token }) => {
    const open = useSyncExternalStore(subscribeRuleAsk, currentRuleAsk, currentRuleAsk);
    return open && token ? <Sheet open={open} token={token} /> : null;
};

const Sheet: React.FC<{ open: OpenRuleAsk; token: string }> = ({ open, token }) => {
    const { ask } = open;
    const roster = useServerRoster(ask.serverId);
    const [roleIds, setRoleIds] = useState(ask.roleIds);
    const [userIds, setUserIds] = useState(ask.userIds);
    const { pickedRoles, pickedMembers } = pickedOf(roster, roleIds, userIds);
    const cancel = () => open.answer(null);
    const title = t('Who can do this');
    return (
        <ClModal open onClose={cancel} width={460} label={title} cardClassName="dlg-card">
            <DialogHeader icon={<UserCheck size={18} />} title={title} subtitle={`${ask.app}: ${ask.title}`} />
            <DialogBody className="mapp-inbox-body">
                <div className="mapp-aud-pick" data-testid="mapp-rule">
                    <WhoPicker roster={roster} token={token} label={title} roleIds={roleIds} userIds={userIds} onRoles={setRoleIds} onPeople={setUserIds} />
                    <p className="mapp-aud-summary" aria-live="polite" data-testid="mapp-rule-summary">{ruleWords({ roles: pickedRoles, people: pickedMembers.length })}</p>
                </div>
                <DialogText>{t('The server owner and Administrators can always do this.')}</DialogText>
                <DialogText>{t('This decides who can act. It does not hide anything already in the app.')}</DialogText>
            </DialogBody>
            <DialogFooter>
                <ClButton variant="ghost" size="sm" onClick={cancel}>{t('Cancel')}</ClButton>
                <ClButton size="sm" disabled={!roster} onClick={() => open.answer({ roleIds, userIds: roster ? pickedMembers : userIds })}>{t('Save')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
