import React, { useState, useEffect } from 'react';
import { Monitor, Rocket, PanelBottomClose, GalleryHorizontal } from 'lucide-react';
import { ClToggle } from '../../cl';
import type { GifSettingsHook } from '../../../hooks/useGifSettings';
import { BACKUP_RESTORED_EVENT } from '../../../services/backupRegistry';
import { MessageStylesSettings } from './MessageStylesSettings';
import { ThemePicker } from './ThemePicker';
import { LanguageCard } from './LanguageCard';
import { setEmbedCompact, useEmbedPrefs } from '../../../utils/embedPrefs';
import {
    INITIAL_START_MINIMIZED, INITIAL_MINIMIZE_TO_TRAY, loginToggleLabel, loginToggleDesc,
    startMinimizedDesc, minimizeToTrayDesc, loginStateAfterSet, type LoginItemView,
} from '../../../utils/startupSettings';
import { t } from '../../../i18n';

/**
 * Surface · Appearance — Descent redesign (phase 4): sd-card sections with
 * icon-tile rows that dim when off. Same three OS toggles + GIF playback.
 */
interface AppearancePaneProps {
    gif: GifSettingsHook;
}

// `gif` is still passed by SettingsScreen; GIF playback now lives in the Accessibility pane.
export const AppearancePane: React.FC<AppearancePaneProps> = () => {

    const platform = window.electronAPI?.platform;
    const embedPrefs = useEmbedPrefs();
    // null = not read yet (toggle disabled meanwhile, so it can't flash or be
    // flipped against an unknown state).
    const [loginState, setLoginState] = useState<LoginItemView | null>(null);
    // Initial values match the main process's defaults (ON unless explicitly
    // disabled), so these toggles don't flash off→on.
    const [startMinimized, setStartMinimizedState] = useState(INITIAL_START_MINIMIZED);
    const [minimizeToTray, setMinimizeToTrayState] = useState(INITIAL_MINIMIZE_TO_TRAY);

    useEffect(() => {
        const api = window.electronAPI;
        if (!api) return;
        const load = () => {
            const legacy = () => api.getStartWithWindows?.()
                .then(v => setLoginState({ supported: true, enabled: v, needsApproval: false }))
                .catch(() => setLoginState({ supported: true, enabled: false, needsApproval: false }));
            if (api.getLoginItemState) {
                api.getLoginItemState().then(s => setLoginState(s)).catch(legacy);
            } else {
                legacy();
            }
            api.getStartMinimized?.().then(v => setStartMinimizedState(v)).catch(() => {});
            api.getMinimizeToTray?.().then(v => setMinimizeToTrayState(v)).catch(() => {});
        };
        load();
        // A backup restore can rewrite the two stored prefs under an open pane.
        window.addEventListener(BACKUP_RESTORED_EVENT, load);
        return () => window.removeEventListener(BACKUP_RESTORED_EVENT, load);
    }, []);

    const handleStartWithWindows = async (enabled: boolean) => {
        const prev = loginState;
        setLoginState(s => ({ supported: s?.supported ?? true, needsApproval: false, enabled }));
        try {
            const result = await window.electronAPI?.setStartWithWindows?.(enabled);
            // Show what the OS actually has now, not what we asked for.
            setLoginState(loginStateAfterSet(enabled, result, prev));
        } catch {
            setLoginState(prev);
        }
    };
    const handleStartMinimized = async (enabled: boolean) => {
        setStartMinimizedState(enabled);
        await window.electronAPI?.setStartMinimized?.(enabled);
    };
    const handleMinimizeToTray = async (enabled: boolean) => {
        setMinimizeToTrayState(enabled);
        await window.electronAPI?.setMinimizeToTray?.(enabled);
    };

    const rows = [
        { icon: <Rocket size={16} />, label: loginToggleLabel(platform), desc: loginToggleDesc(platform, loginState), checked: loginState?.enabled ?? false, onChange: handleStartWithWindows, disabled: !loginState || !loginState.supported },
        { icon: <PanelBottomClose size={16} />, label: t('Start minimized'), desc: startMinimizedDesc(platform), checked: startMinimized, onChange: handleStartMinimized, disabled: false },
        { icon: <Monitor size={16} />, label: t('Minimize to tray'), desc: minimizeToTrayDesc(platform), checked: minimizeToTray, onChange: handleMinimizeToTray, disabled: false },
    ];

    return (
        <>
            {/* Language first (owner 2026-12-07: no tab of its own; same spot on the phones). */}
            <LanguageCard />
            <ThemePicker />
            {window.electronAPI && (
                <div className="sd-card">
                    <h3>{t('Startup & window')}</h3>
                    <p className="sd-sub">{t('How the window behaves at startup and close.')}</p>
                    {rows.map((row, i) => (
                        <div key={row.label} className="sd-row" style={i === 0 ? { borderTop: 'none' } : undefined}>
                            <span className={`sd-tile${row.checked ? '' : ' sd-tile--dim'}`}>{row.icon}</span>
                            <div className="sd-rl">
                                <b>{row.label}</b>
                                <span>{row.desc}</span>
                            </div>
                            <div className="sd-rc">
                                <ClToggle checked={row.checked} onChange={row.onChange} disabled={row.disabled} aria-label={row.label} />
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Link previews (utils/embedPrefs.ts): per device, not backed up. */}
            <div className="sd-card" data-labels="Link previews|Compact embeds">
                <h3>{t('Link previews')}</h3>
                <p className="sd-sub">{t('How videos linked in messages appear. Nothing loads from a video\'s site until you press play.')}</p>
                <div className="sd-row" style={{ borderTop: 'none' }}>
                    <span className={`sd-tile${embedPrefs.compact ? '' : ' sd-tile--dim'}`}><GalleryHorizontal size={16} /></span>
                    <div className="sd-rl">
                        <b>{t('Compact embeds')}</b>
                        <span>{(embedPrefs.compact ? t('Videos show as a small card and open into a player when you press play.') : t('Videos always show at full player size. Turn on to show them as a small card instead.'))}</span>
                    </div>
                    <div className="sd-rc">
                        <ClToggle checked={embedPrefs.compact} onChange={setEmbedCompact} aria-label={t('Compact embeds')} />
                    </div>
                </div>
            </div>

            {/* Motion settings live in Settings → Accessibility → Motion & effects
                (owner 2026-11-21: no pointer card here). */}

            {/* Message styles: how other people's styled messages show, and
                "My styles" (the card editor's saved library). */}
            <MessageStylesSettings />
        </>
    );
};
