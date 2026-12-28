/** The `small` ability on this host (contract §42): the copy button, game controllers, live cards, calendar files. */
import { t } from '../../../i18n';
import { copyText } from '../../../utils/clipboard';
import { saveFileFeature } from '../../runtime/saveFile';
import { appKeysAvailable, openAppKeys } from '../../../utils/appKeys';
import type { AbilityDeps, DesktopAbility } from '../types';
import { copyableText } from './copy';
import { watchGamepads } from './gamepad';
import { hasLiveValueSource } from './liveValue';

export { registerLiveValueSource, type LiveValueSource } from './liveValue';

const stops = new Map<object, () => void>();
const stop = (owner: object) => { stops.get(owner)?.(); stops.delete(owner); };
const keyStops = new Map<object, () => void>();
const stopKeys = (owner: object) => { keyStops.get(owner)?.(); keyStops.delete(owner); };
const canKeys = (d: AbilityDeps) => d.surface !== 'settings' && appKeysAvailable();

const canGamepad = (d: AbilityDeps) => d.surface !== 'settings' && !!d.hasKeyboard && typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';

export const smallAbility: DesktopAbility = {
    name: 'small',
    methods: ['ui.copy', 'gamepad.watch', 'keys.set'],
    features: (d) => [
        'ui.copy',
        ...(canKeys(d) ? ['keys'] : []),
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
        'keys.set': async (p) => {
            stopKeys(d.owner);
            if (!canKeys(d)) return { on: false };
            const list = p.keys as Array<{ id: string; label: string }>;
            if (!list.length) return { on: true };
            keyStops.set(d.owner, openAppKeys({
                appId: d.view.appId, name: d.manifest.name, keys: list,
                // A key the member set counts as their press: a sound may follow it.
                onKey: (id, down) => { if (down) d.press?.(); d.emit('keys.state', { id, down }); },
            }));
            return { on: true };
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
    dispose: (owner) => { stop(owner); stopKeys(owner); },
};
