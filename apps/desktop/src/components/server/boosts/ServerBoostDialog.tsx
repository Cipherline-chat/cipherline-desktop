/**
 * "Boost this server": what the server has now, what the next level adds, and this member's own spare boosts to add
 * (they renew there until cancelled), with buying more one click away. The API decides every rule; this shows its answer.
 */
import React, { useState } from 'react';
import { Rocket } from 'lucide-react';
import {
    apiErrorMessage, formatBytes,
    BOOST_LOCKED_APP_REMOVE_DAYS, BOOST_STORAGE_GRACE_DAYS,
} from '@cipherline/shared';
import { ClButton, ClModal } from '../../cl';
import { DialogHeader, DialogBody, DialogFooter, DialogText, DialogCallout } from '../../dialog/DialogFrame';
import { addBoost, useServerBoosts } from '../../../hooks/useServerBoosts';
import { BuyBoostsDialog } from './BuyBoostsDialog';
import { BoostTimeline } from './BoostTimeline';
import { MyBoostsHere } from './MyBoostsHere';
import { BoostCelebration, type BoostMoment } from './BoostCelebration';
import { t } from '../../../i18n';

export const ServerBoostDialog: React.FC<{
    serverId: string;
    serverName: string;
    token: string;
    onClose: () => void;
}> = ({ serverId, serverName, token, onClose }) => {
    const { data, failed, reload } = useServerBoosts(serverId, token);
    const [busy, setBusy] = useState(false);
    /** A boost stays on the server it is added to, so the button asks once more before spending it. */
    const [sure, setSure] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [buying, setBuying] = useState(false);
    const [party, setParty] = useState<BoostMoment | null>(null);

    const add = async () => {
        if (busy) return;
        if (!sure) { setSure(true); return; }
        setBusy(true); setError(null);
        try {
            const after = await addBoost(serverId, token);
            setParty({ kind: 'boost', serverName, from: data?.boost_count ?? 0, to: after.boost_count });
            reload();
        } catch (e) {
            setError(apiErrorMessage(e, t('That did not work. Try again.')));
        } finally {
            setBusy(false); setSure(false);
        }
    };

    const count = data?.boost_count ?? 0;

    return (
        <ClModal open onClose={onClose} cardClassName="dlg-card dlg-card--confirm" label={t('Boost {serverName}', { serverName })}>
            <DialogHeader
                icon={<Rocket size={18} strokeWidth={2.2} />}
                title={t('Boost {serverName}', { serverName })}
                subtitle={data ? t('{count, plural, one {# boost} other {# boosts}}', { count }) : undefined}
            />
            <DialogBody>
                {!data ? (
                    <DialogText>{failed ? t('Could not load. Check your connection and try again.') : t('Loading…')}</DialogText>
                ) : !data.enabled ? (
                    <DialogText>{t('Boosts are switched off right now. Please try again later.')}</DialogText>
                ) : (
                    <div className="flex flex-col gap-3">
                        <div className="flex flex-wrap gap-x-5 gap-y-1 text-[12.5px] text-cl-text">
                            <span>{data.app_limit === null
                                ? t('{used} apps, no limit', { used: data.apps_used })
                                : t('Apps: {used} of {limit}', { used: data.apps_used, limit: data.app_limit })}</span>
                            <span>{t('Storage limit: {size}', { size: formatBytes(data.storage_limit_bytes) })}</span>
                        </div>
                        <BoostTimeline count={count} />
                        <DialogText>
                            {t('You have {count, plural, one {# spare boost} other {# spare boosts}}, and {mine} on this server.', { count: data.my_available, mine: data.my_count })}
                        </DialogText>
                        <MyBoostsHere serverId={serverId} token={token} data={data} onChanged={reload} />
                        {count > 0 && (
                            <DialogCallout>
                                {t('If boosts run out, apps over the limit stop working and are removed after {apps} days. Saved items over the storage limit are deleted after {storage} days, oldest first. Pinned messages are kept.', { apps: BOOST_LOCKED_APP_REMOVE_DAYS, storage: BOOST_STORAGE_GRACE_DAYS })}
                            </DialogCallout>
                        )}
                        {sure && <DialogText>{t('It renews on this server every month. If you cancel it, it stays until the month ends.')}</DialogText>}
                        {error && <div className="dlg-error" role="alert" style={{ margin: 0 }}>{error}</div>}
                    </div>
                )}
            </DialogBody>
            <DialogFooter>
                {!data && failed ? (
                    <ClButton size="sm" onClick={reload}>{t('Try again')}</ClButton>
                ) : data && !data.enabled ? (
                    <ClButton variant="ghost" size="sm" onClick={onClose}>{t('Close')}</ClButton>
                ) : (
                    <>
                        {/* No spare boost: getting one is the main button, not a dead "Add a boost". */}
                        <ClButton variant={data && data.my_available < 1 ? undefined : 'ghost'} size="sm" disabled={busy} onClick={() => setBuying(true)}>{t('Get boosts')}</ClButton>
                        {(!data || data.my_available > 0) && (
                            <ClButton size="sm" disabled={busy || !data} loading={busy} onClick={() => void add()}>
                                {sure ? t('Yes, add it') : t('Add a boost')}
                            </ClButton>
                        )}
                    </>
                )}
            </DialogFooter>
            {buying && <BuyBoostsDialog token={token} onClose={() => setBuying(false)} onBought={reload} />}
            {party && <BoostCelebration moment={party} onClose={() => setParty(null)} />}
        </ClModal>
    );
};

export default ServerBoostDialog;
