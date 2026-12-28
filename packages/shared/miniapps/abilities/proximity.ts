/** §39 Proximity: how loud I hear the people in my call, on my device only. The app hears nothing. */
import { APP_USER_ID_RE } from '../ids';
import { s } from '../schema';
import type { AbilityContract } from './types';

export const ProximityLimits = { PROXIMITY_PEOPLE_MAX: 200, PROXIMITY_SETS_PER_SECOND: 10, PROXIMITY_SILENT_MS: 5_000 } as const;
export const ProximityErrors = ['MINIAPP_NOT_IN_CALL'] as const;

const person = s.str({ re: APP_USER_ID_RE });
const map = (min: number) => s.rec(s.num({ min, max: 1 }), { max: ProximityLimits.PROXIMITY_PEOPLE_MAX, keyRe: APP_USER_ID_RE });
/**
 * `ids`: the people in my call who are members of this app's server. `others`: how many more there are, as a number only.
 * `unchecked`: the server could not be asked who agreed, so `ids` is empty for that reason.
 * `on`: the member switched proximity on for this app in this call. A one-to-one call reads as `in_call: false`.
 */
const people = s.obj({ in_call: s.bool, on: s.bool, ids: s.arr(person, { max: ProximityLimits.PROXIMITY_PEOPLE_MAX }), others: s.int(0, 100_000), unchecked: s.bool }, ['unchecked']);

export const proximityContract: AbilityContract = {
    name: 'proximity',
    capabilities: ['call.proximity'],
    methods: {
        'call.people': { needs: 'call.proximity', params: s.empty, result: people },
        /** Cipherline asks the member to switch proximity on. */
        'call.proximity.start': { needs: 'call.proximity', params: s.empty, result: s.obj({ on: s.bool }) },
        'call.proximity.stop': { needs: 'call.proximity', params: s.empty, result: s.empty },
        /**
         * `v`: 0 to 1 of the volume I set for that person. `pan`: -1 left to 1 right. Each call is the whole picture: a person
         * it does not name is at the volume I set. Ignored (`applied` false) while off.
         */
        'call.proximity.set': { needs: 'call.proximity', params: s.obj({ v: map(0), pan: map(-1) }, ['pan']), result: s.obj({ applied: s.bool }) },
    },
    events: { 'call.people': people },
    press: ['call.proximity.start'],
    person: ['call.proximity.start'],
    features: ['call.proximity'],
};
