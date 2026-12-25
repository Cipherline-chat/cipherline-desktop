/**
 * Where a live card's value comes from: the helper's state (§37.1), read and opened the way an open app does it
 * (`abilities/helper/core.ts`: the helper's record must check out, the value must open with this member's channel key).
 * A member who may not read it gets nothing, and the card says "No value yet".
 */
import type { MiniappsPlatformHost } from '../../host';
import type { AbilityDeps } from '../types';
import type { HelperEnv } from '../helper/env';
import { LIVE_EVERY_MS, type LiveValueSource } from './liveValue';

type State = { helper: string; name: string; value: unknown; at_ms: number };
interface Deps {
    token: () => string | null;
    host: () => MiniappsPlatformHost | null;
    /** Tests stand in for the API and the key directory here. */
    env?: () => Promise<HelperEnv>;
}

export function helperLiveSource(d: Deps): LiveValueSource {
    // One reader per app for the signed-in member, and one request however many names its cards show.
    const apps = new Map<string, { token: string; states: () => Promise<State[]>; at: number; last: Promise<State[]> | null }>();

    async function reader(installId: string, token: string, host: MiniappsPlatformHost): Promise<() => Promise<State[]>> {
        const [core, env] = await Promise.all([
            import('../helper/core'),
            d.env ? d.env() : import('../helper/real').then((r) => r.helperEnv()),
        ]);
        // Reading states needs only these; the channel is learned from the API's own list.
        const client = core.createHelperClient({ view: { installId, channelId: '' }, token, host, me: { actions: [] }, manifest: {} } as unknown as AbilityDeps, env);
        return async () => ((await client.handlers['helper.states']!({} as never)) as { states: State[] }).states;
    }

    return {
        async read({ installId, helper, name }) {
            const token = d.token();
            const host = d.host();
            if (!token || !host?.helper) return null;
            let app = apps.get(installId);
            if (!app || app.token !== token) {
                const made = reader(installId, token, host);
                app = { token, states: async () => (await made)(), at: 0, last: null };
                apps.set(installId, app);
            }
            // A little under the card's own pace, so that its next look is not answered with the old one.
            if (!app.last || Date.now() - app.at >= LIVE_EVERY_MS - 500) {
                app.at = Date.now();
                app.last = app.states();
                app.last.catch(() => undefined);
            }
            const found = (await app.last).find((s) => s.name === name && (!helper || s.helper === helper));
            return found && found.value !== null ? { value: found.value, at_ms: found.at_ms } : null;
        },
    };
}
