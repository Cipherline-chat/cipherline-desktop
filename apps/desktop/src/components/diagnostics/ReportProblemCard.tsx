import React, { useState } from 'react';
import { LifeBuoy, ChevronRight } from 'lucide-react';
import { ClToggle } from '../cl';
import { useAuth } from '../../contexts/AuthContext';
import { openReportProblem } from '../../utils/diagnostics/reportRequest';
import { setAutoSendEnabled, useAutoSendEnabled, AUTO_SEND_DAILY_CAP } from '../../utils/diagnostics/autoSend';
import { BetaDiagnosticsSetting } from './BetaDiagnosticsSetting';
import { SuggestionModal } from '../suggestions/SuggestionModal';
import './reportProblem.css';
import { t } from '../../i18n';

/**
 * Settings → Advanced → "Help & feedback": the Report-a-problem and
 * Make-a-suggestion entry points and the "Automatically send crash reports" opt-in (default OFF, per account
 * on this device, never restored from a backup — see autoSend.ts).
 */
/** Signed-in user id, or null outside an AuthProvider (AdvancedSettings is
 *  mounted standalone in its tests). useAuth is called unconditionally — the
 *  try only catches its "no provider" throw — so hook order never changes. */
function useSignedIn(): { userId: string | null; token: string | null; username: string | null } {
    try {
        const a = useAuth();
        return { userId: a.userId, token: a.token, username: a.user?.username ?? null };
    } catch { return { userId: null, token: null, username: null }; }
}

export const ReportProblemCard: React.FC = () => {
    const { userId, token, username } = useSignedIn();
    const auto = useAutoSendEnabled(userId);
    const [suggesting, setSuggesting] = useState(false);
    return (
        <div className="sd-card">
            <div className="flex items-center gap-3">
                <span className="sd-tile"><LifeBuoy size={16} /></span>
                <div>
                    <h3 className="rp-card-title">{t('Help & feedback')}</h3>
                    <p className="rp-card-sub">
                        {t('Something not working, or an idea to make Cipherline better? Tell us here.')}
                    </p>
                </div>
            </div>

            <button type="button" className="rp-report-btn" onClick={() => openReportProblem({ trigger: 'manual' })}>
                <span className="rp-report-text">
                    <b>{t('Report a problem')}</b>
                    <span>{t('Crashes, screen share or call quality, freezes, notifications — anything.')}</span>
                </span>
                <ChevronRight size={18} className="rp-go" aria-hidden />
            </button>

            <button type="button" className="rp-report-btn rp-report-btn--quiet" onClick={() => setSuggesting(true)} disabled={!token}>
                <span className="rp-report-text">
                    <b>{t('Make a suggestion')}</b>
                    <span>{t('An idea for a feature, an improvement, or how something looks.')}</span>
                </span>
                <ChevronRight size={18} className="rp-go" aria-hidden />
            </button>
            {suggesting && <SuggestionModal token={token} username={username} onClose={() => setSuggesting(false)} />}

            <div className="sd-row mt-3" style={{ borderTop: 'none' }}>
                <div className="sd-rl">
                    <b id="rp-auto-label">{t('Automatically send crash reports')}</b>
                    <span>
                        {t('When Cipherline closes unexpectedly, send the crash report without asking — the same privacy-scrubbed report you’d otherwise review first. At most {AUTO_SEND_DAILY_CAP} a day, and never the same crash twice in a week. Off: we ask you each time.', { AUTO_SEND_DAILY_CAP })}</span>
                </div>
                <div className="sd-rc">
                    <ClToggle
                        checked={auto}
                        onChange={v => setAutoSendEnabled(userId, v)}
                        disabled={!userId}
                        aria-label={t('Automatically send crash reports')}
                    />
                </div>
            </div>

            {/* Closed beta only: shown while the server has beta diagnostics on. */}
            <BetaDiagnosticsSetting userId={userId} />
        </div>
    );
};

export default ReportProblemCard;
