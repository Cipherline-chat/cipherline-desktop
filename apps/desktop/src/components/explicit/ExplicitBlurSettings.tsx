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

export const BLUR_MODE_OPTIONS: ClSelectOption<BlurMode>[] = [
    { value: 'off', label: 'Off' },
    { value: 'servers', label: 'In servers only' },
    { value: 'everywhere', label: 'Everywhere' },
];

export const BLUR_ACTION_OPTIONS: ClSelectOption<BlurAction>[] = [
    { value: 'blur', label: 'Blur (tap to show)' },
    { value: 'block', label: 'Block (hide)' },
];

export const BLUR_LEVEL_OPTIONS: ClSelectOption<BlurLevel>[] = [
    { value: 'standard', label: 'Standard' },
    { value: 'strict', label: 'Strict (also suggestive)' },
];

const ExplicitBlurSettings: React.FC = () => {
    const { settings, update } = useExplicitBlurSettingsControls();
    const on = settings.mode !== 'off';
    return (
        <div className="sd-card" data-setting="blur-explicit-images">
            <h3>Explicit images</h3>
            <p className="sd-sub">
                Blurs or hides pictures, stickers and GIFs that the person who sent them labelled as explicit. The check happens once, on the
                sender&rsquo;s device, when they send it, and the label travels inside the encrypted message: your device never scans anything, and
                nothing about a picture is sent to anyone. It is a comfort filter, not a moderation tool, and it will sometimes get it wrong.
                Pictures from an older app carry no label and are shown normally.
            </p>
            <div className="sd-row" style={{ borderTop: 'none' }}>
                <span className={`sd-tile${on ? '' : ' sd-tile--dim'}`}><EyeOff size={16} /></span>
                <div className="sd-rl">
                    <b>Where to check</b>
                    <span>
                        In servers only covers images in server channels and server pictures. Everywhere adds direct
                        messages and group chats.
                    </span>
                </div>
                <div className="sd-rc">
                    <ClSelect<BlurMode>
                        value={settings.mode}
                        onChange={(mode) => update({ mode })}
                        options={BLUR_MODE_OPTIONS}
                        ariaLabel="Where to check for explicit images"
                        style={{ width: 200 }}
                    />
                </div>
            </div>
            <div className="sd-row" data-setting="blur-action">
                <span className={`sd-tile${on ? '' : ' sd-tile--dim'}`}><ShieldOff size={16} /></span>
                <div className="sd-rl">
                    <b>When an image looks explicit</b>
                    <span>
                        Blur hides it behind a Show button. Block hides it completely, with a small
                        &ldquo;Explicit image hidden&rdquo; note and no way to show it. A server can ask for Block too;
                        the stricter choice wins.
                    </span>
                </div>
                <div className="sd-rc">
                    <ClSelect<BlurAction>
                        value={settings.action}
                        onChange={(action) => update({ action })}
                        options={BLUR_ACTION_OPTIONS}
                        ariaLabel="What to do with explicit images"
                        style={{ width: 200 }}
                        disabled={!on}
                    />
                </div>
            </div>
            <div className="sd-row" data-setting="blur-level">
                <span className={`sd-tile${on ? '' : ' sd-tile--dim'}`}><SlidersHorizontal size={16} /></span>
                <div className="sd-rl">
                    <b>Sensitivity</b>
                    <span>Standard acts on pictures labelled explicit. Strict also acts on those labelled suggestive, and will catch more ordinary photos.</span>
                </div>
                <div className="sd-rc">
                    <ClSelect<BlurLevel>
                        value={settings.level}
                        onChange={(level) => update({ level })}
                        options={BLUR_LEVEL_OPTIONS}
                        ariaLabel="Blur sensitivity"
                        style={{ width: 200 }}
                        disabled={!on}
                    />
                </div>
            </div>
        </div>
    );
};

export default ExplicitBlurSettings;
