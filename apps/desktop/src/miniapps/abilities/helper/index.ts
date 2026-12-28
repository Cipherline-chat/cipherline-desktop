/** The `helper` ability on this host (contract §31, §37.1). The work is in `core.ts`, its surroundings in `real.ts`. */
import { MiniappError } from '../../contract';
import type { AbilityDeps, DesktopAbility } from '../types';
import { dropHelperAsks } from './asks';
import type { createHelperClient } from './core';

export { setPickedFileReader } from './picked';

const METHODS = ['helper.list', 'helper.manage', 'helper.call', 'helper.states', 'helper.log', 'helper.sendFile', 'helper.saveFile', 'helper.readFile'];
type Client = ReturnType<typeof createHelperClient>;
const clients = new WeakMap<object, Promise<Client>>();

/** One per frame, made when the app first asks: an app that never does loads nothing. */
function clientFor(deps: AbilityDeps): Promise<Client> {
    let c = clients.get(deps.owner);
    if (!c) {
        c = Promise.all([import('./core'), import('./real')]).then(([core, real]) => core.createHelperClient(deps, real.helperEnv()));
        clients.set(deps.owner, c);
    }
    return c;
}

export const helperAbility: DesktopAbility = {
    name: 'helper',
    methods: METHODS,
    features: (d) => (d.host?.helper && d.manifest.capabilities.includes('helper') ? ['helper', 'helper.files'] : []),
    handlers: (deps) => Object.fromEntries(METHODS.map((m) => [m, async (p: Record<string, unknown>) => {
        if (!deps.host?.helper) throw new MiniappError('MINIAPP_UNSUPPORTED', 'not available on this device', 'not_here');
        return (await clientFor(deps)).handlers[m]!(p as never);
    }])),
    // A push for a frame that never asked for anything is not looked at: it could not tell the app what it means yet.
    onPush: async (push, deps) => (await (await clientFor(deps)).onPush(push).catch(() => [])),
    dispose(owner) {
        void clients.get(owner)?.then((c) => c.dispose()).catch(() => undefined);
        clients.delete(owner);
        dropHelperAsks();
    },
};
