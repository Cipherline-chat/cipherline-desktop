/** §37 Helpers: a program an admin runs next to what it controls. */
import { ACTION_ID_RE, APP_USER_ID_RE, CLIENT_EVENT_ID_RE, OPAQUE_ID_RE } from '../ids';
import { s } from '../schema';
import { isPlainObject, refuseUnknownFields, type AbilityContract } from './types';

export const HelperLimits = {
    HELPERS_PER_INSTALL: 3,
    HELPER_PAIR_MINUTES: 10,
    /** Six plug-ins have well over 64 calls between them. */
    HELPER_CALLS_DECLARED: 128,
    HELPER_CALL_BYTES: 64 * 1024,
    HELPER_CALL_TIMEOUT_MS: 15_000,
    HELPER_EVENT_BYTES: 16 * 1024,
    HELPER_EVENTS_PER_SECOND: 10,
    /** All state values of one helper together, sealed. */
    HELPER_STATE_BYTES: 256 * 1024,
    HELPER_STATE_NAMES: 64,
    /** The most `helper.readFile` hands to an app. Larger files can still be saved. */
    HELPER_READ_BYTES: 8 * 1024 * 1024,
    HELPER_FILE_HOLD_MINUTES: 60,
    HELPER_LOG_PAGE: 50,
} as const;
/** Cipherline's own plug-ins: an app Cipherline has not reviewed may not call them (§37.1). */
export const HELPER_FIRST_PARTY_PLUGINS = ['assetto-corsa', 'minecraft', 'files', 'monitor', 'printer', 'home-assistant'] as const;
export const HelperErrors = ['MINIAPP_HELPER_NONE', 'MINIAPP_HELPER_OFFLINE', 'MINIAPP_HELPER_TIMEOUT', 'MINIAPP_HELPER_REFUSED'] as const;

/** Names of calls, events and state values. */
export const HELPER_NAME_RE = /^[a-z][a-z0-9_.-]{0,47}$/;

export interface HelperCallDecl {
    name: string;
    /** 1-48 characters: what the list of things done says, so what happened ("Stopped the server"). */
    label: string;
    /** 1-48 characters: what Cipherline's question says is about to happen ("Stop the server"). Without it the question shows `label`. */
    ask?: string;
    /** The declared action a member needs. The API checks it before relaying. */
    action: string;
    /** Cipherline asks again before each one. */
    risky?: boolean;
}
export interface HelperDecl { calls: HelperCallDecl[] }

const id = s.str({ re: OPAQUE_ID_RE });
const name = s.str({ re: HELPER_NAME_RE });
const json = s.json(HelperLimits.HELPER_CALL_BYTES);
const ms = s.int(0);
const who = s.any(s.nul, s.str({ re: APP_USER_ID_RE }));

export const helperContract: AbilityContract = {
    name: 'helper',
    capabilities: ['helper'],
    methods: {
        'helper.list': {
            needs: 'helper',
            params: s.empty,
            result: s.obj({
                helpers: s.arr(s.obj({ id, name: s.str({ max: 64 }), online: s.bool, last_seen_ms: s.any(s.nul, ms) }), { max: HelperLimits.HELPERS_PER_INSTALL }),
                may_manage: s.bool,
            }),
        },
        /** Cipherline's own "Connect a helper" window (managers). `changed`: a helper was connected or disconnected. */
        'helper.manage': { needs: 'helper', params: s.empty, result: s.obj({ changed: s.bool }) },
        /** `helper` may be left out while there is only one. A helper's own "no" is `ok: false`; the codes are for the road there. */
        'helper.call': {
            needs: 'helper',
            /** `rules`: §41 rule ids the helper should know the member meets (the API checks them; up to 10). */
            params: s.obj({ helper: id, name, args: json, idem: s.str({ re: CLIENT_EVENT_ID_RE }), rules: s.arr(s.str({ re: /^[A-Za-z0-9_-]{1,64}$/ }), { max: 10 }) }, ['helper', 'args', 'idem', 'rules']),
            /** When `ok` is false, `error` says why in words and `code` is one of the helper's codes. */
            result: s.obj({ ok: s.bool, result: json, error: s.str({ max: 200 }), code: s.str({ max: 32 }) }, ['result', 'error', 'code']),
        },
        'helper.states': {
            needs: 'helper',
            params: s.obj({ helper: id }, ['helper']),
            result: s.obj({ states: s.arr(s.obj({ helper: id, name, value: json, at_ms: ms }), { max: HelperLimits.HELPERS_PER_INSTALL * HelperLimits.HELPER_STATE_NAMES }) }),
            resultBytes: HelperLimits.HELPERS_PER_INSTALL * HelperLimits.HELPER_STATE_BYTES + 16 * 1024,
        },
        'helper.log': {
            needs: 'helper',
            params: s.obj({ before: s.str({ min: 1, max: 128 }) }, ['before']),
            result: s.obj({
                entries: s.arr(s.obj({ id, at_ms: ms, by: who, helper: id, name, label: s.str({ max: 48 }), ok: s.bool, unsigned: s.bool }, ['unsigned']), { max: HelperLimits.HELPER_LOG_PAGE }),
                next: s.any(s.nul, s.str({ min: 1, max: 128 })),
            }),
        },
        /** A picked file (`files.pick`) to the helper, as the argument of a declared call. */
        'helper.sendFile': {
            needs: 'helper',
            params: s.obj({ helper: id, name, h: id, args: json }, ['helper', 'args']),
            /** As `helper.call`: the call's own `result`, and `job` when the helper goes on working (`helper.job` follows). */
            result: s.obj({ ok: s.bool, transfer: id, error: s.str({ max: 200 }), code: s.str({ max: 32 }), result: json, job: id }, ['transfer', 'error', 'code', 'result', 'job']),
        },
        /**
         * A file the helper offered, as bytes for the app to show (a picture, a preview). Up to 8 MB, only for the member
         * it was made for, who needs the action of the call that offered it. One read or one save, then it is gone.
         */
        'helper.readFile': {
            needs: 'helper',
            params: s.obj({ helper: id, file_id: id }, ['helper']),
            result: s.obj({ name: s.str({ max: 255 }), mime: s.str({ max: 127 }), bytes: s.bytes(HelperLimits.HELPER_READ_BYTES) }),
            binaryBytes: HelperLimits.HELPER_READ_BYTES,
        },
        /** A file the helper offered (its id is in a call's answer): the save dialog. */
        'helper.saveFile': {
            needs: 'helper',
            params: s.obj({ helper: id, file_id: id, name: s.str({ min: 1, max: 255 }) }, ['helper']),
            result: s.obj({ saved: s.bool }),
        },
    },
    events: {
        'helper.event': s.obj({ helper: id, name, data: s.json(HelperLimits.HELPER_EVENT_BYTES) }),
        /** `value` null: the value is gone. */
        'helper.state': s.obj({ helper: id, name, value: s.any(s.nul, json), at_ms: ms }),
        /** Connected, disconnected, online or offline: ask `helper.list` again. */
        'helper.changed': s.empty,
        /** A long job of yours (a call answered `{job}`) went on or ended. Only the member who asked gets it, on that device. */
        'helper.job': s.obj({ helper: id, job: id, name, done: s.bool, ok: s.bool, result: json, error: s.str({ max: 200 }), code: s.str({ max: 32 }) }, ['ok', 'result', 'error', 'code']),
    },
    press: ['helper.manage', 'helper.sendFile', 'helper.saveFile'],
    person: ['helper.manage', 'helper.call', 'helper.sendFile', 'helper.saveFile', 'helper.readFile'],
    features: ['helper', 'helper.files'],
    manifestFields: ['helper'],
    checkManifest: ({ manifest, caps, actionIds, errs }) => {
        const has = caps.includes('helper');
        const block = manifest.helper;
        if (block === undefined) { if (has) errs.push('capabilities: "helper" requires a helper declaration'); return; }
        if (!has) errs.push('helper: requires the "helper" capability');
        if (!isPlainObject(block)) { errs.push('helper: expected object'); return; }
        refuseUnknownFields(block, ['calls'], 'helper', errs);
        const calls = block.calls;
        if (!Array.isArray(calls) || calls.length < 1 || calls.length > HelperLimits.HELPER_CALLS_DECLARED) {
            errs.push(`helper.calls: 1-${HelperLimits.HELPER_CALLS_DECLARED} calls`);
            return;
        }
        const seen = new Set<string>();
        calls.forEach((c, i) => {
            const w = `helper.calls[${i}]`;
            if (!isPlainObject(c)) { errs.push(`${w}: expected object`); return; }
            refuseUnknownFields(c, ['name', 'label', 'ask', 'action', 'risky'], w, errs);
            if (typeof c.name !== 'string' || !HELPER_NAME_RE.test(c.name)) errs.push(`${w}.name: bad call name`);
            else if (seen.has(c.name)) errs.push(`${w}.name: duplicate "${c.name}"`);
            else seen.add(c.name);
            if (typeof c.label !== 'string' || c.label.length < 1 || c.label.length > 48) errs.push(`${w}.label: 1-48 characters`);
            if (c.ask !== undefined && (typeof c.ask !== 'string' || c.ask.length < 1 || c.ask.length > 48)) errs.push(`${w}.ask: 1-48 characters`);
            if (typeof c.action !== 'string' || !ACTION_ID_RE.test(c.action) || !actionIds.has(c.action)) errs.push(`${w}.action: must name a declared action`);
            if (c.risky !== undefined && typeof c.risky !== 'boolean') errs.push(`${w}.risky: expected boolean`);
        });
    },
};
