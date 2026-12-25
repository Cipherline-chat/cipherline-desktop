/**
 * "Who can see this form" (contract §26), drawn by Cipherline: everyone who can use the app, or only the roles and
 * members picked here. The chips and the search are the ones of "Who can do what"; who is on the list goes to the
 * server with the sealed form and never to the app.
 */
import React, { useState } from 'react';
import { Users } from 'lucide-react';
import { ClButton, ClModal } from '../../components/cl';
import { ClRadioGroup } from '../../components/cl/ClRadioGroup';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from '../../components/dialog/DialogFrame';
import { useServerRoster } from '../../hooks/useServerRoster';
import { t } from '../../i18n';
import { pickedOf, WhoPicker } from '../who/WhoPicker';
import { audienceWords } from './audienceWords';
import { finishSheet, type InboxSheet, type OpenSheet } from './sheetState';

export const AudienceSheet: React.FC<{ open: OpenSheet; sheet: Extract<InboxSheet, { kind: 'audience' }> }> = ({ open, sheet }) => {
    const roster = useServerRoster(sheet.serverId);
    const [only, setOnly] = useState(sheet.restricted);
    const [roleIds, setRoleIds] = useState(sheet.roleIds);
    const [userIds, setUserIds] = useState(sheet.userIds);

    const { pickedRoles, pickedMembers } = pickedOf(roster, roleIds, userIds);

    const cancel = () => finishSheet(open, { ok: false });
    const label = t('Who can see this form');
    const words = audienceWords({ roles: pickedRoles.map((r) => ({ name: r.name })), people: pickedMembers.length });

    return (
        <ClModal open onClose={cancel} width={460} label={label} cardClassName="dlg-card">
            <DialogHeader icon={<Users size={18} />} title={label} />
            <DialogBody className="mapp-inbox-body">
                <ClRadioGroup<'all' | 'some'>
                    value={only ? 'some' : 'all'}
                    onChange={(v) => setOnly(v === 'some')}
                    options={[
                        { value: 'all', label: t('Everyone who can use {app}', { app: sheet.app }) },
                        { value: 'some', label: t('Only these people') },
                    ]}
                />
                {only && (
                    <div className="mapp-aud-pick" data-testid="mapp-audience">
                        <WhoPicker roster={roster} token={sheet.token} label={label} roleIds={roleIds} userIds={userIds} onRoles={setRoleIds} onPeople={setUserIds} />
                        <p className="mapp-aud-summary" aria-live="polite" data-testid="mapp-audience-summary">{words}</p>
                    </div>
                )}
                <DialogText>{only
                    ? t('Nobody else sees this form. People who can edit forms always see it.')
                    : t('Anyone who can use {app} here sees it.', { app: sheet.app })}</DialogText>
                {only && !sheet.restricted && <DialogText>{t('People who have already seen it may remember it or have kept a copy.')}</DialogText>}
            </DialogBody>
            <DialogFooter>
                <ClButton variant="ghost" size="sm" onClick={cancel}>{t('Cancel')}</ClButton>
                <ClButton size="sm" disabled={only && !roster} onClick={() => finishSheet(open, only ? { ok: true, restricted: true, roleIds, userIds } : { ok: true, restricted: false })}>{t('Save')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};
