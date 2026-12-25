/** The `small` ability on this host (contract §42): the copy button, game controllers, live cards, calendar files. */
import { t } from '../../../i18n';
import { copyText } from '../../../utils/clipboard';
import { saveFileFeature } from '../../runtime/saveFile';
import type { AbilityDeps, DesktopAbility } from '../types';
import { copyableText } from './copy';
import { watchGamepads } from './gamepad';
import { hasLiveValueSource } from './liveValue';

export { registerLiveValueSource, type LiveValueSource } from './liveValue';

const stops = new Map<object, () => void>();
const stop = (owner: object) => { stops.get(owner)?.(); stops.delete(owner); };

const canGamepad = (d: AbilityDeps) => d.surface !== 'settings' && !!d.hasKeyboard && typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';

export const smallAbility: DesktopAbility = {
    name: 'small',
    methods: ['ui.copy', 'gamepad.watch'],
    features: (d) => [
        'ui.copy',
        ...(canGamepad(d) ? ['gamepad'] : []),
        ...(d.manifest.capabilities.includes('helper') && d.manifest.capabilities.includes('chat.post_card') && hasLiveValueSource() ? ['card.live'] : []),
        ...(saveFileFeature().length ? ['ui.saveFile.calendar'] : []),
    ],
    handlers: (d) => ({
        'ui.copy': async (p) => {
            const copied = await copyText(copyableText(p.text as string));
            if (copied) d.ui.toast(t('Copied'));
            return { copied };
        },
        'gamepad.watch': async (p) => {
            stop(d.owner);
            if (p.on !== true || !canGamepad(d)) return { on: false };
            stops.set(d.owner, watchGamepads({
                read: () => navigator.getGamepads(),
                hasKeyboard: () => d.hasKeyboard?.() === true,
                send: (pads) => d.emit('gamepad.state', { pads }),
            }));
            return { on: true };
        },
    }),
    dispose: stop,
};
