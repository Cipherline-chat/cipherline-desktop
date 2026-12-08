/**
 * Starting points for the custom theme editor (Settings → Appearance → Theme →
 * Create theme). Plain data, like themes.ts (exempt from the colour-literal
 * ratchet for the same reason). Like every custom theme, a preset's colours
 * are used exactly as written.
 */
import { CUSTOM_THEME_VERSION, customThemeFromBase, type CustomThemeDef } from './customTheme';
import { t } from '../i18n';

export interface CustomThemePreset {
    key: string;
    def: CustomThemeDef;
    blurb: string;
}

const preset = (key: string, blurb: string, def: Omit<CustomThemeDef, 'v'>): CustomThemePreset => ({ key, blurb, def: { v: CUSTOM_THEME_VERSION, ...def } });

export const CUSTOM_THEME_PRESETS: readonly CustomThemePreset[] = [
    { key: 'dark', get blurb() { return t('Start from Dark'); }, def: customThemeFromBase('dark', t('My dark theme')) },
    { key: 'light', get blurb() { return t('Start from Light'); }, def: customThemeFromBase('light', t('My light theme')) },
    preset('ocean', t('Deep blue, sea-glass accent'), {
        get name() { return t('Ocean'); }, base: 'dark', glow: true,
        colors: {
            bg: '#06141f', panel: '#0b2030', surface: '#12304a', text: '#eaf6ff', muted: '#9dbad0',
            accent: '#38bdf8', onAccent: '#04223a', danger: '#ff6b81', border: '#1d4260',
        },
    }),
    preset('forest', t('Moss and pine, fern accent'), {
        get name() { return t('Forest'); }, base: 'dark', glow: false,
        colors: {
            bg: '#0c140f', panel: '#132019', surface: '#1b2d23', text: '#eef5ec', muted: '#a9bfae',
            accent: '#7fd18b', onAccent: '#0b2412', danger: '#ff7a6b', border: '#29402f',
        },
    }),
    preset('rose', t('Blush paper, rose ink'), {
        get name() { return t('Rose'); }, base: 'light', glow: false,
        colors: {
            bg: '#fff5f6', panel: '#ffffff', surface: '#fbe9ec', text: '#3a1d27', muted: '#6e4a56',
            accent: '#c93a62', onAccent: '#ffffff', danger: '#c0263a', border: '#f0d3da',
        },
    }),
    preset('mono', t('Graphite, no colour but white'), {
        get name() { return t('Mono'); }, base: 'dark', glow: false,
        colors: {
            bg: '#0e0e10', panel: '#161618', surface: '#202023', text: '#f2f2f3', muted: '#a8a8ad',
            accent: '#e8e8ea', onAccent: '#111113', danger: '#ff6b6b', border: '#2c2c30',
        },
    }),
];
