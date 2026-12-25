/**
 * The two windows the helper ability asks Cipherline to show over an app: the yes before a risky call, and
 * "Connect a helper". Cipherline draws both, so an app can neither fake the values nor press the button.
 */
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Cable, TriangleAlert } from 'lucide-react';
import { t } from '../../../i18n';
import { ClButton, ClModal } from '../../../components/cl';
import { DialogBody, DialogFooter, DialogHeader, DialogText } from '../../../components/dialog/DialogFrame';
import { currentManage, currentRisky, subscribeHelperAsks, type OpenManage, type OpenRisky } from '../../abilities/helper/asks';
import { loadInstall } from '../../runtime/installData';
import { usePermissionData } from '../../../components/server/channelPerms/usePermissionData';
import { HelperSection } from './HelperSection';
import '../miniapps.css';
import './helper.css';

/** The values of a call, one line each, as they will be sent. */
export const valueRows = (args: unknown): Array<[string, string]> => {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return args === undefined || args === null ? [] : [['', JSON.stringify(args)]];
    return Object.entries(args).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]);
};

export const RiskyDialog: React.FC<{ ask: OpenRisky }> = ({ ask }) => {
    const title = t('Do this?');
    const rows = valueRows(ask.args);
    return (
        <ClModal open onClose={() => ask.answer(false)} width={480} label={title} cardClassName="dlg-card">
            <DialogHeader icon={<TriangleAlert size={18} aria-hidden="true" />} title={title} subtitle={t('Asked by {app}', { app: ask.appName })} />
            <DialogBody>
                <DialogText>{t('{helper} will do this: {what}', { helper: ask.helperName, what: ask.label })}</DialogText>
                {ask.note && <DialogText>{ask.note}</DialogText>}
                {rows.length > 0 && (
                    <dl className="mapp-helper-values">
                        {rows.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{v}</dd></React.Fragment>)}
                    </dl>
                )}
            </DialogBody>
            <DialogFooter hint={null}>
                {/* Cancel has the focus, so a stray Enter says no. */}
                <ClButton variant="ghost" size="sm" autoFocus onClick={() => ask.answer(false)}>{t('Cancel')}</ClButton>
                <ClButton size="sm" onClick={() => ask.answer(true)}>{t('Do it')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};

const ManageDialog: React.FC<{ open: OpenManage; token: string }> = ({ open, token }) => {
    const [app, setApp] = useState<{ name: string; calls: Array<{ name: string; label: string }> } | 'error' | null>(null);
    useEffect(() => {
        loadInstall(token, open.installId).then((d) => {
            const manifest = d.release.manifest as typeof d.release.manifest & { helper?: { calls: Array<{ name: string; label: string }> } };
            setApp({ name: manifest.name, calls: manifest.helper?.calls ?? [] });
        }, () => setApp('error'));
    }, [token, open.installId]);
    const close = () => open.done(true);
    const title = t('Helpers');
    return (
        <ClModal open onClose={close} width={560} label={title} cardClassName="dlg-card">
            <DialogHeader icon={<Cable size={18} aria-hidden="true" />} title={title} subtitle={app && app !== 'error' ? app.name : undefined} />
            <DialogBody>
                {app === 'error' && <DialogText>{t('The helpers could not be loaded.')}</DialogText>}
                {app && app !== 'error' && <NamedSection serverId={open.serverId} token={token} installId={open.installId} appName={app.name} calls={app.calls} />}
            </DialogBody>
            <DialogFooter hint={null}>
                <ClButton size="sm" variant="ghost" onClick={close}>{t('Close')}</ClButton>
            </DialogFooter>
        </ClModal>
    );
};

const NamedSection: React.FC<{ serverId: string; token: string; installId: string; appName: string; calls: Array<{ name: string; label: string }> }> = ({ serverId, ...props }) => {
    const data = usePermissionData({ serverId, token: props.token, inheritFromCategoryId: null, own: null, myPermissions: 0n });
    return <HelperSection {...props} nameOf={(id) => data.members.find((m) => m.user_id === id)?.name} />;
};

export const HelperAsksHost: React.FC<{ token: string | null }> = ({ token }) => {
    const risky = useSyncExternalStore(subscribeHelperAsks, currentRisky, currentRisky);
    const managing = useSyncExternalStore(subscribeHelperAsks, currentManage, currentManage);
    return (
        <>
            {managing && token && <ManageDialog key={managing.installId} open={managing} token={token} />}
            {risky && <RiskyDialog ask={risky} />}
        </>
    );
};
