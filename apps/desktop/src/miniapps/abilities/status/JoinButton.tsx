/**
 * §38 Join on somebody's app status. Drawn only when this member can use the app and the join opens here; otherwise nothing,
 * with no hint that there was one.
 */
import React, { useEffect, useState } from 'react';
import { ClButton } from '../../../components/cl';
import { t } from '../../../i18n';
import { installRunsHere } from '../../platforms';
import { openJoin, pressJoin, type OpenedJoin } from './join';

export const StatusJoinButton: React.FC<{ token: string | null; userId: string; appId: string; app: string; blob: string; className?: string }> = ({ token, userId, appId, app, blob, className }) => {
    const [found, setFound] = useState<{ blob: string; join: OpenedJoin } | null>(null);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let live = true;
        if (token) void openJoin(token, userId, appId, blob).then((join) => { if (live) setFound(join ? { blob, join } : null); });
        return () => { live = false; };
    }, [token, userId, appId, blob]);
    if (!token || found?.blob !== blob || !installRunsHere(found.join.installId)) return null;
    const press = () => {
        setBusy(true);
        setFailed(false);
        void pressJoin(token, found.join, { appId, app }).then((ok) => setFailed(!ok)).catch(() => setFailed(true)).finally(() => setBusy(false));
    };
    return (
        <span className={className}>
            <ClButton size="sm" loading={busy} onClick={(e: React.MouseEvent) => { e.stopPropagation(); press(); }}
                ariaLabel={t('Join in {app}', { app })}>{t('Join')}</ClButton>
            {failed && <span role="status"> {t('That did not open.')}</span>}
        </span>
    );
};
