/**
 * The `live` ability on this host (contract §34): no method, only the word `net.live`, for a connected app with sites.
 * The connection itself is the frame's own `WebSocket`; the page policy and the request guard (electron/miniapps)
 * let `wss://` through to the approved hosts and nothing else.
 */
import { nativeFiles } from '../files/native';
import type { DesktopAbility } from '../types';

export const liveAbility: DesktopAbility = {
    name: 'live',
    methods: [],
    features(deps) {
        const m = deps.manifest;
        // Without the desktop app there is no request guard of ours, so nothing is promised.
        return nativeFiles() && m.kind === 'connected' && m.domains?.length ? ['net.live'] : [];
    },
    handlers: () => ({}),
    dispose: () => {},
};
