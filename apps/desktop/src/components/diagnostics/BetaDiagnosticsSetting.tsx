import React, { useSyncExternalStore } from 'react';
import { ClToggle } from '../cl';
import { betaReporter } from '../../utils/betaDiagnostics/reporter';
import { setBetaDiagEnabled, useBetaDiagEnabled } from '../../utils/betaDiagnostics/settings';
import './betaDiagnostics.css';
import { t } from '../../i18n';

const subscribeState = (cb: () => void) => betaReporter.subscribe(cb);
const readServerEnabled = () => betaReporter.getState().serverEnabled;

/**
 * Settings → Advanced → Help & feedback → "Share early access diagnostics".
 *
 * Rendered ONLY while the server has beta diagnostics switched on (GET
 * /v1/client-status `beta_diagnostics`) — outside the beta there is nothing to
 * share and no toggle to show. Opt-in (default OFF); per account on this device; never
 * restored from a backup (backupRegistry.ts).
 */
export const BetaDiagnosticsSetting: React.FC<{ userId: string | null; serverEnabled?: boolean }> = ({ userId, serverEnabled }) => {
    const live = useSyncExternalStore(subscribeState, readServerEnabled, () => false);
    const on = useBetaDiagEnabled(userId);
    if (!(serverEnabled ?? live)) return null;
    return (
        <div className="sd-row mt-3" style={{ borderTop: 'none' }}>
            <div className="sd-rl">
                <b id="bd-setting-label">{t('Share early access diagnostics')}</b>
                <span className="bd-setting-sub">
                    {t('During early access, automatically send failure reports (scrubbed codes and counts), your hardware profile and call-quality numbers. Never message content, names or who you talk to. Deleted after 30 days.')}</span>
            </div>
            <div className="sd-rc">
                <ClToggle
                    checked={on}
                    onChange={v => setBetaDiagEnabled(userId, v)}
                    disabled={!userId}
                    aria-label={t('Share early access diagnostics')}
                />
            </div>
        </div>
    );
};

export default BetaDiagnosticsSetting;
