/** §35 Proof of who is asking. */
import { s } from '../schema';
import type { AbilityContract } from './types';

export const IdentityLimits = { IDENTITY_TTL_SECONDS: 300, IDENTITY_PER_MINUTE: 10, IDENTITY_JWT_MAX: 4096 } as const;
export const IdentityErrors = [] as const;

export const identityContract: AbilityContract = {
    name: 'identity',
    capabilities: ['identity'],
    methods: {
        /** `for`: one of the app's own approved hosts. `jwt`: a compact Ed25519 JWS (not named `token`: no such field crosses the bridge). */
        'identity.token': {
            needs: 'identity',
            params: s.obj({ for: s.str({ min: 4, max: 253, re: /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/ }) }),
            result: s.obj({ jwt: s.str({ min: 16, max: IdentityLimits.IDENTITY_JWT_MAX }), expires_ms: s.int(0) }),
        },
    },
    events: {},
    press: [],
    person: [],
    features: ['identity.token'],
    checkManifest: ({ manifest, caps, errs }) => {
        if (caps.includes('identity') && manifest.kind !== 'connected') errs.push('capabilities: "identity" is for apps of kind "connected"');
    },
};
