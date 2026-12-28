export const Colors = {
    background: '#121212', // deep dark
    surface: '#1E1E1E', // slightly elevated flat
    surfaceHover: '#2A2A2A', // interactive
    primary: '#5C6BC0', // Indigo accent
    primaryHover: '#7986CB',
    secondary: '#FF4081', // Pink accent for contrast
    text: '#FFFFFF',
    textSecondary: '#B3B3B3',
    divider: '#333333',
    error: '#EF5350',
    success: '#66BB6A',
    warning: '#FFA726',
};


// basic type exports for consistency across apps
export type Platform = 'windows' | 'mac' | 'linux' | 'ios' | 'android' | 'web';
export * from './content';
export * from './klipy';
export * from './voice-note';
export * from './explicit-label';
export * from './user';
export * from './plans';
export * from './permissions';
export * from './storage-tiers';
export * from './storage-grace';
export * from './boosts';
export * from './billing';
export * from './gifts';
export * from './call-naming';
export * from './attribution';
export * from './call-media';
export * from './name-rules';
export * from './system-messages';
export * from './display-name';
export * from './channel-layout';
export * from './channel-icons';
export * from './card-style';
export * from './import-history';
export * from './channel-settings';
export * from './age-status';
export * from './stickers';
export * from './link-embeds';
export * from './moderation/rules';
export * from './info-card';
export * from './automations';
export * from './automations-v2';
export * from './app-automations';
export * from './server-automation-config';
export * from './blueprint';
export * from './programFiles';
export * from './audit-categories';
export * from './channel-keys';
export * from './eu-consumer';
export * as Bots from './bots';
export * as StoreReviews from './store-reviews';
export * as BotConsent from './bot-consent';
export * as Miniapps from './miniapps';
