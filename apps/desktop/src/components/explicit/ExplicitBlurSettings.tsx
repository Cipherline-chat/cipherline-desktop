/**
 * Settings → Privacy & safety → "Explicit images" (blur or block, where, how sensitive).
 * Privacy rule: see utils/explicitBlur/classifier.ts. The copy says it plainly:
 * a comfort filter on this device, nothing leaves it.
 */
import React from 'react';
import { EyeOff, SlidersHorizontal, ShieldOff } from 'lucide-react';
import { ClSelect } from '../cl';
import type { ClSelectOption } from '../cl';
import type { BlurAction, BlurMode } from '../../utils/explicitBlur/settings';
import type { BlurLevel } from '../../utils/explicitBlur/classifier';
import { useExplicitBlurSettingsControls } from './useExplicitBlurSettings';
import { t } from '../../i18n';

export const BLUR_MODE_OPTIONS: ClSelectOption<BlurMode>[] = [
    { value: 'off', get label() { return t('Off'); } },
    { value: 'servers', get label() { return t('In servers only'); } },
    { value: 'everywhere', get label() { return t('Everywhere'); } },
];

export const BLUR_ACTION_OPTIONS: ClSelectOption<BlurAction>[] = [
    { value: 'blur', get label() { return t('Blur (tap to show)'); } },
    { value: 'block', get label() { return t('Block (hide)'); } },
];

export const BLUR_LEVEL_OPTIONS: ClSelectOption<BlurLevel>[] = [
    { value: 'standard', get label() { return t('Standard'); } },
    { value: 'strict', get label() { return t('Strict (also suggestive)'); } },
];

const ExplicitBlurSettings: React.FC = () => {
    const { settings, update } = useExplicitBlurSettingsControls();
    const on = settings.mode !== 'off';
    return (
        <div className="sd-card" data-setting="blur-explicit-images">
            <h3>{t('Explicit images')}</h3>
            <p className="sd-sub">
                {t('Blurs or hides pictures, stickers and GIFs that the person who sent them labelled as explicit. The check happens once, on the sender’s device, when they send it, and the label travels inside the encrypted message: your device never scans anything, and nothing about a picture is sent to anyone. It is a comfort filter, not a moderation tool, and it will sometimes get it wrong. Pictures from an older app carry no label and are shown normally.')}</p>
            <div className="sd-row" style={{ borderTop: 'none' }}>
                <span className={`sd-tile${on ? '' : ' sd-tile--dim'}`}><EyeOff size={16} /></span>
                <div className="sd-rl">
                    <b>{t('Where to check')}</b>
                    <span>
                        {t('In servers only covers images in server channels and server pictures. Everywhere adds direct messages and group chats.')}</span>
                </div>
                <div className="sd-rc">
                    <ClSelect<BlurMode>
                        value={settings.mode}
                        onChange={(mode) => update({ mode })}
                        options={BLUR_MODE_OPTIONS}
                        ariaLabel={t('Where to check for explicit images')}
                        style={{ width: 200 }}
                    />
                </div>
            </div>
            <div className="sd-row" data-setting="blur-action">
                <span className={`sd-tile${on ? '' : ' sd-tile--dim'}`}><ShieldOff size={16} /></span>
                <div className="sd-rl">
                    <b>{t('When an image looks explicit')}</b>
                    <span>
                        {t('Blur hides it behind a Show button. Block hides it completely, with a small “Explicit image hidden” note and no way to show it. A server can ask for Block too; the stricter choice wins.')}</span>
                </div>
                <div className="sd-rc">
                    <ClSelect<BlurAction>
                        value={settings.action}
                        onChange={(action) => update({ action })}
                        options={BLUR_ACTION_OPTIONS}
                        ariaLabel={t('What to do with explicit images')}
                        style={{ width: 200 }}
                        disabled={!on}
                    />
                </div>
            </div>
            <div className="sd-row" data-setting="blur-level">
                <span className={`sd-tile${on ? '' : ' sd-tile--dim'}`}><SlidersHorizontal size={16} /></span>
                <div className="sd-rl">
                    <b>{t('Sensitivity')}</b>
                    <span>{t('Standard acts on pictures labelled explicit. Strict also acts on those labelled suggestive, and will catch more ordinary photos.')}</span>
                </div>
                <div className="sd-rc">
                    <ClSelect<BlurLevel>
                        value={settings.level}
                        onChange={(level) => update({ level })}
                        options={BLUR_LEVEL_OPTIONS}
                        ariaLabel={t('Blur sensitivity')}
                        style={{ width: 200 }}
                        disabled={!on}
                    />
                </div>
            </div>
        </div>
    );
};

export default ExplicitBlurSettings;
