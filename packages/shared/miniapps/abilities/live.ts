/** §34 Live connections: `wss://` to the approved hosts of a connected app. No method and no capability, only the word. */
import type { AbilityContract } from './types';

export const LiveLimits = { LIVE_SOCKETS_MAX: 6 } as const;
export const LiveErrors = [] as const;

export const liveContract: AbilityContract = {
    name: 'live',
    capabilities: [],
    methods: {},
    events: {},
    press: [],
    person: [],
    features: ['net.live'],
};
