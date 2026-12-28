/** An ability that is not built yet: announces nothing and answers "not available". */
import { Miniapps } from '@cipherline/shared';
import { MiniappError } from '../contract';
import type { DesktopAbility } from './types';

export function stubAbility(name: Miniapps.AbilityName): DesktopAbility {
    const methods = Object.keys(Miniapps.ABILITIES[name].methods);
    const refuse = () => { throw new MiniappError('MINIAPP_UNSUPPORTED', 'not available', 'old_version'); };
    return {
        name,
        methods,
        features: () => [],
        handlers: () => Object.fromEntries(methods.map((m) => [m, refuse])),
        dispose: () => {},
    };
}
