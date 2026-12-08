import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { ClSelect } from '../../cl';
import { apiUrl } from '../../../utils/apiPath';
import { RowCard } from '../safety/parts';
import { SettingRow } from '../kit/ModKit';
import { LANDING_NONE, landingBody, landingErrorWords, landingFromSafety, landingOptions, type LandingChannelOption } from './landingChannelModel';
import { t } from '../../../i18n';

/**
 * Server settings > Welcome & roles > "Where new members land" (UX round 2026-12-02, mark 10). One choice: the text channel members open after
 * joining and after the join questions' Done. Saves at once (one setting, nothing to confirm); a failed save puts the old value back and says why.
 * The value rides `PUT servers/:sid/safety { mod: { landing } }` (managers only; the server checks the channel).
 */
export const LandingChannelCard: React.FC<{ serverId: string; token: string | null; channels: readonly LandingChannelOption[]; canEdit: boolean }> = ({ serverId, token, channels, canEdit }) => {
    const [saved, setSaved] = useState<string | null | undefined>(undefined); // undefined = loading
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);

    const load = useCallback(async () => {
        if (!token) return;
        setLoadFailed(false);
        try {
            const r = await axios.get(apiUrl`/servers/${serverId}/safety`, { headers });
            setSaved(landingFromSafety(r.data));
        } catch { setLoadFailed(true); }
    }, [serverId, token, headers]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once per server
    useEffect(() => { void load(); }, [load]);

    const change = async (value: string) => {
        if (!token || busy) return;
        const before = saved ?? null;
        setBusy(true); setError(null);
        setSaved(value === LANDING_NONE ? null : value); // optimistic
        try {
            await axios.put(apiUrl`/servers/${serverId}/safety`, landingBody(value), { headers });
        } catch (e) {
            setSaved(before);
            setError(landingErrorWords(e));
        } finally { setBusy(false); }
    };

    if (!canEdit) return null;
    const current = saved ?? null;
    return (
        <RowCard title={t('Where new members land')} testId="mcm-landing">
            {loadFailed ? (
                <p className="mcm-err" role="alert">{t('This didn’t load.')}{' '}<button type="button" className="mk-link is-strong" onClick={() => void load()}>{t('Retry')}</button></p>
            ) : (
                <SettingRow label={t('Channel after joining')} hint={t('New members open this channel when they join, and again when they finish the join questions. Members who can’t see it open where they normally would.')}>
                    <ClSelect<string>
                        options={landingOptions(channels, current)}
                        value={current ?? LANDING_NONE}
                        onChange={(v) => void change(v)}
                        disabled={busy || saved === undefined}
                        ariaLabel={t('Channel new members land in')}
                        placeholder={saved === undefined ? t('Loading…') : undefined}
                    />
                </SettingRow>
            )}
            {error && <p className="mcm-err" role="alert" data-testid="mcm-landing-error">{error}</p>}
        </RowCard>
    );
};
