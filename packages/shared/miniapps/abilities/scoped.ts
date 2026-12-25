/** §41 Rules per item: "only Coaches add to this calendar". The app learns a rule's id and how many, never who. */
import { OPAQUE_ID_RE } from '../ids';
import { s } from '../schema';
import { isPlainObject, refuseUnknownFields, type AbilityContract } from './types';

export const ScopedLimits = { RULES_PER_INSTALL: 50, RULE_ROLES_MAX: 100, RULE_MEMBERS_MAX: 500, RULES_PER_RECORD: 50 } as const;
export const ScopedErrors = ['MINIAPP_RULE_LIMIT'] as const;

export interface RulesDecl {
    /** The declared action a member needs to make, change or delete a rule. */
    manage_action: string;
}

const rule = s.str({ re: OPAQUE_ID_RE });
export const RuleSummarySchema = s.obj({ roles: s.int(0, ScopedLimits.RULE_ROLES_MAX), people: s.int(0, ScopedLimits.RULE_MEMBERS_MAX) });
const ruleAnswer = s.obj({ rule_id: rule, summary: RuleSummarySchema });
/** The rules the author of a stored record met, stamped by the API beside the record (§41). */
export const RecordRulesSchema = s.arr(rule, { max: ScopedLimits.RULES_PER_RECORD });

export const scopedContract: AbilityContract = {
    name: 'scoped',
    capabilities: ['access.scoped'],
    methods: {
        /** Cipherline's "who" window. `id` absent: a new rule. null: closed without saving. `title` says what the rule is for. */
        'access.pick': {
            needs: 'access.scoped',
            params: s.obj({ id: rule, title: s.str({ min: 1, max: 64 }) }, ['id']),
            result: s.any(s.nul, ruleAnswer),
        },
        /** Which of these rules the member who has the app open meets now. */
        'access.mine': {
            needs: 'access.scoped',
            params: s.obj({ ids: s.arr(rule, { max: ScopedLimits.RULES_PER_INSTALL }) }),
            result: s.obj({ ids: s.arr(rule, { max: ScopedLimits.RULES_PER_INSTALL }) }),
        },
        /** Every rule of this install: how many roles and people, never which. */
        'access.rules': { needs: 'access.scoped', params: s.empty, result: s.obj({ rules: s.arr(ruleAnswer, { max: ScopedLimits.RULES_PER_INSTALL }) }) },
        'access.remove': { needs: 'access.scoped', params: s.obj({ id: rule }), result: s.empty },
    },
    events: { 'access.changed': s.empty },
    press: ['access.pick', 'access.remove'],
    person: ['access.pick'],
    features: ['access.scoped'],
    manifestFields: ['rules'],
    checkManifest: ({ manifest, caps, actionIds, errs }) => {
        const has = caps.includes('access.scoped');
        const block = manifest.rules;
        if (block === undefined) { if (has) errs.push('capabilities: "access.scoped" requires a rules declaration'); return; }
        if (!has) errs.push('rules: requires the "access.scoped" capability');
        if (!isPlainObject(block)) { errs.push('rules: expected object'); return; }
        refuseUnknownFields(block, ['manage_action'], 'rules', errs);
        if (typeof block.manage_action !== 'string' || !actionIds.has(block.manage_action)) errs.push('rules.manage_action: must name a declared action');
    },
};
