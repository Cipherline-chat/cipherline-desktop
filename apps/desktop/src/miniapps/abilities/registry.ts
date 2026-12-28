/** The one place the abilities are joined to a frame's bridge: handlers, announced words, server pushes and the off switch. */
import { Miniapps } from '@cipherline/shared';
import { t } from '../../i18n';
import type { Handler } from '../bridge/router';
import { MiniappError, type HostEventName } from '../contract';
import { accountAbility } from './account';
import { filesAbility } from './files';
import { helperAbility } from './helper';
import { identityAbility } from './identity';
import { linksAbility } from './links';
import { liveAbility } from './live';
import { messageAbility } from './message';
import { abilitiesOff, isAbilityOff, onAbilitiesOff } from './off';
import { proximityAbility } from './proximity';
import { scopedAbility } from './scoped';
import { smallAbility } from './small';
import { statusAbility } from './status';
import type { AbilityDeps, AbilityPush, DesktopAbility } from './types';

export const DESKTOP_ABILITIES: readonly DesktopAbility[] = [
    filesAbility, linksAbility, liveAbility, identityAbility, accountAbility, helperAbility, statusAbility, proximityAbility,
    messageAbility, scopedAbility, smallAbility,
];

export interface FrameAbilities {
    handlers: Record<string, Handler>;
    /** What to add to `AppContext.features` right now. */
    features(): string[];
    onPush(p: AbilityPush): Promise<Array<[HostEventName, unknown]>>;
    dispose(): void;
}

export function createAbilities(deps: AbilityDeps, list: readonly DesktopAbility[] = DESKTOP_ABILITIES): FrameAbilities {
    const handlers: Record<string, Handler> = {};
    // §31.6: what this member may not use in this app reads exactly like a switch that is off, for this frame only.
    const blocked = Miniapps.parseAbilitiesOff(deps.me.abilities_blocked);
    const unavailable = (): readonly Miniapps.AbilityName[] => [...abilitiesOff(), ...blocked];
    const isUnavailable = (n: Miniapps.AbilityName): boolean => isAbilityOff(n) || blocked.includes(n);
    let told = false;
    const depsOf = (a: DesktopAbility): AbilityDeps => ({ ...deps, emit: (ev, p) => { if (!isUnavailable(a.name)) deps.emit(ev, p); } });
    for (const a of list) {
        for (const [m, h] of Object.entries(a.handlers(depsOf(a)))) {
            handlers[m] = (p) => {
                if (isAbilityOff(a.name)) throw new MiniappError('MINIAPP_UNSUPPORTED', Miniapps.BridgeWords.switchedOff(m), 'switched_off');
                if (blocked.includes(a.name)) {
                    // The app hears only "not for you". Why is the member's own business, so Cipherline says it to them, once.
                    if (!told && deps.me.trust?.tier === 'unreviewed' && deps.me.trust.viewer_adult !== true) {
                        told = true;
                        deps.ui.toast(t('Cipherline has not reviewed this app, so part of it is only for members who are 18 or older.'));
                    }
                    throw new MiniappError('MINIAPP_UNSUPPORTED', Miniapps.BridgeWords.notForYou(m), 'not_for_you');
                }
                return h(p);
            };
        }
    }
    let was = abilitiesOff();
    const stop = onAbilitiesOff(() => {
        const now = abilitiesOff();
        for (const a of list) if (now.includes(a.name) && !was.includes(a.name)) a.dispose(deps.owner);
        was = now;
    });
    return {
        handlers,
        features: () => Miniapps.featuresWithout(list.flatMap((a) => a.features(depsOf(a))), unavailable()),
        onPush: async (p) => {
            if (p.install_id !== deps.view.installId || isUnavailable(p.ability)) return [];
            const a = list.find((x) => x.name === p.ability);
            return a?.onPush ? a.onPush(p, depsOf(a)) : [];
        },
        dispose: () => { stop(); for (const a of list) a.dispose(deps.owner); },
    };
}
