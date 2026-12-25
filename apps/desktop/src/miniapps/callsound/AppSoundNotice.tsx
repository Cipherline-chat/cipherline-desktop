/** In the call controls while an app's sound plays into the call: whose it is, and Stop (contract §9.3). */
import React, { useSyncExternalStore } from 'react';
import { Volume2 } from 'lucide-react';
import { ClButton } from '../../components/cl';
import { t } from '../../i18n';
import { callSoundHost } from './index';
import '../abilities/proximity/proximity.css';

export const AppSoundNotice: React.FC = () => {
    const app = useSyncExternalStore(callSoundHost.onPlaying, callSoundHost.playingApp);
    if (app === null) return null;
    return (
        <div className="mapp-prox" role="group" aria-label={t('App sound')}>
            <Volume2 size={14} aria-hidden="true" className="mapp-prox-icon" />
            <span className="mapp-prox-text mapp-prox-wrap" role="status">{t('{app} is playing a sound', { app })}</span>
            <ClButton size="sm" variant="ghost" onClick={() => callSoundHost.stopByMember()}
                ariaLabel={t('Stop the sound')}>{t('Stop')}</ClButton>
        </div>
    );
};
