/**
 * Settings → Voice & Video → Video → "Prioritize calls and screen share
 * while gaming" (a row of the Video card). OFF by default. The setting lives
 * in main (startup-flags.json — see utils/gamingVideoMode.ts for why and for
 * what each layer does); this row reads and writes it through that store, so the in-call offer and this
 * toggle can never disagree.
 *
 * Part of it applies at once (process priority during calls, the camera's
 * frame-rate preference) and part on the next launch (Chromium switches), so
 * the row says which, and offers the restart. Renders nothing outside
 * Electron or against a main process that predates the setting.
 */
import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { ClButton, ClToggle } from '../cl';
import {
    useGamingVideoMode, loadGamingVideoMode, setGamingVideoMode,
    GAMING_VIDEO_LABEL, gamingVideoDescription, gamingVideoRestartCopy,
} from '../../utils/gamingVideoMode';
import { InfoTip } from './InfoTip';
import { t, tDynamic } from '../../i18n';

export const GamingVideoSetting: React.FC = () => {
    const mode = useGamingVideoMode();
    const [saving, setSaving] = useState(false);
    const [restarting, setRestarting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => { void loadGamingVideoMode(true); }, []);

    if (!mode.available) return null;

    const toggle = async (on: boolean) => {
        if (saving) return;
        setSaving(true);
        setError(null);
        try {
            await setGamingVideoMode(on);
        } catch (err) {
            console.warn('[GamingVideoSetting] save failed:', err);
            setError(t('Could not save this setting.'));
        } finally {
            setSaving(false);
        }
    };

    const restart = async () => {
        const api = window.electronAPI;
        if (!api?.relaunchApp) {
            setError(t('Restart isn’t available in this build — quit and reopen Cipherline.'));
            return;
        }
        setRestarting(true);
        setError(null);
        try {
            await api.relaunchApp();
        } catch (err) {
            console.warn('[GamingVideoSetting] relaunch failed:', err);
            setRestarting(false);
            setError(t('Could not restart automatically — quit and reopen Cipherline.'));
        }
    };

    const restartCopy = gamingVideoRestartCopy(mode.enabled, mode.restartPending);

    // A row of the Video card (same shape as every Voice & Video row), with the
    // explanation behind the "i" and the restart notice under it when needed.
    return (
        <>
            <div className="vv-row vv-row--switch">
                <div className="vv-lab">
                    <b>{tDynamic(GAMING_VIDEO_LABEL)}</b>
                    <InfoTip label={tDynamic(GAMING_VIDEO_LABEL)}>{gamingVideoDescription()}</InfoTip>
                </div>
                <div className="vv-ctl">
                    <ClToggle
                        checked={mode.enabled}
                        disabled={saving}
                        onChange={v => { void toggle(v); }}
                        aria-label={tDynamic(GAMING_VIDEO_LABEL)}
                    />
                </div>
            </div>
            {restartCopy && (
                <div className="mb-2 flex items-center gap-2.5 px-3 py-2.5 rounded-xl" role="status" style={{ background: 'rgb(var(--cl-glow-rgb) / .08)', border: '1px solid rgb(var(--cl-glow-rgb) / .2)' }}>
                    <RefreshCw size={14} className="shrink-0" style={{ color: 'var(--cl-glow-text)' }} aria-hidden />
                    <p className="text-xs leading-relaxed" style={{ color: 'var(--cl-glow-text)', flex: 1, margin: 0 }}>
                        {t('{restartCopy} Restarting ends any call you’re in.', { restartCopy })}</p>
                    <ClButton size="sm" variant="primary" loading={restarting} disabled={restarting} onClick={restart}>
                        {t('Restart now')}</ClButton>
                </div>
            )}
            {error && (
                <p className="text-xs" role="alert" style={{ color: 'var(--cl-danger-text)', margin: '0 0 8px' }}>{error}</p>
            )}
        </>
    );
};

export default GamingVideoSetting;
