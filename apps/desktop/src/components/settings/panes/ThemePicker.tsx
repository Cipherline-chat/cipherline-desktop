import React, { useRef } from 'react';
import { Check } from 'lucide-react';
import { useAuth } from '../../../contexts/AuthContext';
import { chooseBuiltinTheme } from '../../../theme/activeThemeMirror';
import { useThemePreference, useThemePreview } from '../../../theme/engine';
import {
    DARK_THEME, LIGHT_THEME, THEMES, THEME_PREFERENCES, THEME_PREFERENCE_LABELS, type Theme, type ThemePreference,
} from '../../../theme/themes';
import '../../../styles/theme-picker.css';
import { CustomThemes } from './CustomThemes';
import * as i18n from '../../../i18n';

/**
 * Settings → Appearance → Theme: Dark, Light, Midnight, High contrast dark,
 * High contrast light, Sync with system. Each choice is
 * a small picture of the app in that theme (painted from the theme DATA, so a
 * tile always shows the real colours whatever theme is active). Picking one
 * applies and keeps it at once (activeThemeMirror.chooseBuiltinTheme: no
 * restart, and main repaints the window background and the Windows caption
 * buttons). Only a theme somebody else sent is previewed first (owner,
 * 2026-12-24); picking any tile here ends such a preview.
 *
 * Buttons with aria-pressed (the theme on screen). Arrow keys move focus only,
 * Enter / Space / click picks, Tab leaves.
 */

const LABEL = THEME_PREFERENCE_LABELS;
const DESC: Record<ThemePreference, string> = {
    get dark() { return i18n.t('Glow in the deep.'); },
    get light() { return i18n.t('Cream and white, like cipherline.chat.'); },
    get midnight() { return i18n.t('True black. Easy on OLED screens at night.'); },
    get 'hc-dark'() { return i18n.t('White on black, strong edges and focus rings.'); },
    get 'hc-light'() { return i18n.t('Black on white, strong edges and focus rings.'); },
    get system() { return i18n.t('Follows your computer’s light or dark mode, and its high contrast setting.'); },
};

/** The palette of one theme as the preview's CSS variables. */
function previewVars(t: Theme): React.CSSProperties {
    const p = t.palette;
    return {
        '--tp-abyss': p.abyss, '--tp-deep': p.deep, '--tp-surface': p.surface, '--tp-raise': p.raise,
        '--tp-border': p.border, '--tp-text': p.text, '--tp-muted': p.muted, '--tp-faint': p.faint,
        '--tp-lume': p.lume, '--tp-lume-text': p['lume-text'], '--tp-flash': p.flash,
    } as React.CSSProperties;
}

/** A tiny app: rail, list, chat with two bubbles and a composer. */
const Mini: React.FC<{ theme: Theme; className?: string }> = ({ theme, className }) => (
    <span className={`tp-mini${theme.contrast === 'high' ? ' tp-mini--hc' : ''}${className ? ` ${className}` : ''}`} style={previewVars(theme)} aria-hidden="true">
        <span className="tp-rail"><i className="tp-dot tp-dot--on" /><i className="tp-dot" /><i className="tp-dot" /></span>
        <span className="tp-list"><i className="tp-line tp-line--on" /><i className="tp-line" /><i className="tp-line tp-line--short" /></span>
        <span className="tp-chat">
            <i className="tp-msg"><b /><em /></i>
            <i className="tp-msg"><b className="tp-name--lume" /><em className="tp-em--short" /></i>
            <i className="tp-compose" />
        </span>
    </span>
);

export const ThemePicker: React.FC = () => {
    const { userId, user } = useAuth();
    const uid = userId ?? user?.user_id ?? null;
    const pref = useThemePreference();
    const preview = useThemePreview();
    const refs = useRef<Array<HTMLButtonElement | null>>([]);
    // The tile whose theme is on screen: the previewed one, else the one in use (null: a custom theme).
    const shown: string | null = preview ? preview.builtin : pref;
    const tabStop = Math.max(0, THEME_PREFERENCES.findIndex((p) => p === shown));

    const pick = (p: ThemePreference) => { void chooseBuiltinTheme(uid, p); };
    const onKeyDown = (e: React.KeyboardEvent, i: number) => {
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const n = THEME_PREFERENCES.length;
        refs.current[(i + step + n) % n]?.focus();
    };

    return (
        <div className="sd-card" data-labels="Theme|Light mode|Dark mode|Midnight|High contrast|Sync with system|Custom theme|Create theme">
            <h3>{i18n.t('Theme')}</h3>
            <p className="sd-sub">{i18n.t('How Cipherline looks on this device. Profile cards, celebrations and the call stage stay dark in every theme.')}</p>
            <div className="tp-grid" role="group" aria-label={i18n.t('Theme')} data-theme-picker>
                {THEME_PREFERENCES.map((p, i) => {
                    const on = pref === p;
                    return (
                        <button
                            key={p}
                            ref={(el) => { refs.current[i] = el; }}
                            type="button"
                            aria-pressed={shown === p}
                            // One Tab stop: the tile on screen (a custom theme on screen: the first tile).
                            tabIndex={i === tabStop ? 0 : -1}
                            className={`tp-opt${on ? ' tp-opt--on' : ''}`}
                            data-theme-option={p}
                            onClick={() => pick(p)}
                            onKeyDown={(e) => onKeyDown(e, i)}
                        >
                            <span className="tp-pic">
                                {p === 'system' ? (
                                    <>
                                        <Mini theme={LIGHT_THEME} />
                                        <Mini theme={DARK_THEME} className="tp-mini--half" />
                                    </>
                                ) : <Mini theme={THEMES[p]} />}
                                {on && <span className="tp-check"><Check size={13} strokeWidth={3} /></span>}
                            </span>
                            <span className="tp-label">{LABEL[p]}</span>
                            <span className="tp-desc">{DESC[p]}</span>
                        </button>
                    );
                })}
            </div>
            <CustomThemes />
        </div>
    );
};

export default ThemePicker;
