// Words about a room by what the app is: a video is not a "game" (owner, apps tally).
import { t } from '../../i18n';

export const backWords = (appId: string, appName: string): string =>
    appId === 'cl.watchparty' ? t('Back to the video')
        : appId === 'cl.partynight' ? t('Back to the party')
            : appId === 'cl.boardnight' || appId === 'cl.wordnight' ? t('Back to the game')
                : t('Back to {app}', { app: appName });

export const miniLabel = (appId: string, name: string): string =>
    appId === 'cl.watchparty' ? t('{name}, a video you are watching', { name })
        : appId === 'cl.partynight' ? t('{name}, a party you are in', { name })
            : appId === 'cl.boardnight' || appId === 'cl.wordnight' ? t('{game}, a game you are in', { game: name })
                : t('{name}, open in the small window', { name });

export const joinMineWords = (appId: string, app: string): string =>
    appId === 'cl.watchparty' ? t('Watch with me in {app}', { app })
        : appId === 'cl.partynight' ? t('Join my party in {app}', { app })
            : appId === 'cl.boardnight' || appId === 'cl.wordnight' ? t('Join my game in {app}', { app })
                : t('Join me in {app}', { app });
