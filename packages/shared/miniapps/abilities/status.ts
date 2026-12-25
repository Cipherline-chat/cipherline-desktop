/** §38 Status: "Racing at Spa, P3" with Join. An app never reads anybody's status. */
import { OPAQUE_ID_RE } from '../ids';
import { s } from '../schema';
import { LINK_URL_RE, LinksLimits } from './links';
import type { AbilityContract } from './types';

export const StatusLimits = { STATUS_TEXT_MAX: 64, STATUS_PER_MINUTE: 6, STATUS_SILENT_MS: 60_000, STATUS_PARTY_MAX: 1000 } as const;
export const StatusErrors = [] as const;

const line = s.str({ min: 1, max: StatusLimits.STATUS_TEXT_MAX, re: /^[^\r\n\t]*$/ });

export const statusContract: AbilityContract = {
    name: 'status',
    capabilities: ['status'],
    methods: {
        /**
         * `shown` false: `needs_yes` (ask again right after a press, so Cipherline can ask the member), `declined`, `hidden`
         * (the member's own privacy switches) or `other_app` (another open app set its status later). `join` is a room of
         * this app that the member is in, or a game link (§33), one of the two.
         */
        'status.set': {
            needs: 'status',
            params: s.obj({
                text: line, detail: line, since_ms: s.int(0),
                party: s.obj({ size: s.int(1, StatusLimits.STATUS_PARTY_MAX), max: s.int(1, StatusLimits.STATUS_PARTY_MAX) }),
                join: s.any(s.obj({ room: s.str({ re: OPAQUE_ID_RE }) }), s.obj({ link: s.str({ min: 8, max: LinksLimits.LINK_URL_MAX, re: LINK_URL_RE }) })),
            }, ['detail', 'since_ms', 'party', 'join']),
            result: s.obj({ shown: s.bool, why: s.str({ oneOf: ['needs_yes', 'declined', 'hidden', 'other_app'] }) }, ['why']),
        },
        'status.clear': { needs: 'status', params: s.empty, result: s.empty },
    },
    events: {},
    press: [],
    person: ['status.set'],
    features: ['status'],
};
