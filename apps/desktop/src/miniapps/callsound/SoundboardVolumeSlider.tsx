/**
 * The "Soundboard volume" slider, used in the call's speaker menu (ControlBar) and Settings → Voice & Video.
 * Reads the setting live, so the menu's snapshot never shows a stale value.
 */
import React from 'react';
import { ClSlider } from '../../components/ClSlider';
import { t } from '../../i18n';
import {
    formatSoundboardVolume, getSoundboardVolume, setSoundboardVolume, subscribeSoundboardVolume, SOUNDBOARD_VOLUME_DEFAULT,
} from './soundboardVolume';

export const SoundboardVolumeSlider: React.FC<{ style?: React.CSSProperties }> = ({ style }) => {
    const value = React.useSyncExternalStore(subscribeSoundboardVolume, getSoundboardVolume, getSoundboardVolume);
    return (
        <ClSlider
            min={0} max={100} step={1} value={value} onChange={setSoundboardVolume} resetValue={SOUNDBOARD_VOLUME_DEFAULT}
            formatLabel={formatSoundboardVolume} ariaLabel={t('Soundboard volume')} ariaValueText={formatSoundboardVolume(value)}
            style={style ?? { flex: 1, minWidth: 0 }}
        />
    );
};
