/**
 * The real, session-bound half of "apply a change set": what CloudReviewHost hands batchOps.ts to plan and apply an assistant's draft with
 * the user's own session. `batch.apply` only ever runs after the user clicked Apply on the review.
 */
import axios from 'axios';
import { API_BASE } from '../../constants';
import { apiUrl } from '../apiPath';
import { realBlueprintApi, type CreateResult } from '../blueprint/blueprintApi';
import type { ClientStepsOutcome } from '../blueprint/clientSteps';
import { runClientSteps } from '../blueprint/clientSteps';
import { deviceClientStepsIo } from '../blueprint/deviceIo';
import { getRulesSession } from '../rules/rulesRegistry';
import type { McpBatchDeps } from './batchOps';
import { VIA_HEADER, type DirectIo } from './directOps';
import { publishRulesPatch, readRulesState } from './rulesPatchIo';

const REQUEST_TIMEOUT_MS = 15_000;

export interface WiringOptions {
    /** After a server is created from a template (the host opens it, mints keys, runs the device half). Provided by the Dashboard, the same code as the Create-server dialog. */
    afterServerCreated?: (result: CreateResult) => Promise<ClientStepsOutcome | null>;
}

/** The session-bound reads and `X-Cipherline-Via: mcp` writes of the edits, deletes and member actions of a change set (directOps.ts). */
export function directIo(): DirectIo {
    const failure = (e: unknown): { status: number; code?: string } => {
        const x = e as { response?: { status?: number; data?: { code?: string } } };
        return { status: x.response?.status ?? 0, code: x.response?.data?.code };
    };
    return {
        async get(path, params) {
            const s = getRulesSession();
            if (!s) throw { status: 401 };
            try { return (await axios.get(API_BASE + path, { headers: { Authorization: `Bearer ${s.token}` }, params, timeout: REQUEST_TIMEOUT_MS })).data; } catch (e) { throw failure(e); }
        },
        async send(method, path, body) {
            const s = getRulesSession();
            if (!s) throw { status: 401 };
            try {
                return (await axios.request({ method, url: API_BASE + path, ...(body ? { data: body } : {}), headers: { Authorization: `Bearer ${s.token}`, ...VIA_HEADER }, timeout: REQUEST_TIMEOUT_MS })).data;
            } catch (e) { throw failure(e); }
        },
    };
}

export function realBatchDeps(o: WiringOptions = {}): McpBatchDeps {
    return {
        direct: directIo(),
        blueprint: () => { const s = getRulesSession(); return s ? realBlueprintApi(s.token, { via: 'mcp' }) : null; },
        rules: { read: readRulesState, publish: publishRulesPatch },
        async clientSteps(serverId, steps) {
            const s = getRulesSession();
            if (!s) throw new Error('signed out');
            const api = realBlueprintApi(s.token, { via: 'mcp' });
            return runClientSteps(steps, deviceClientStepsIo({ serverId, token: s.token, userId: s.userId, deviceId: s.deviceId, api, via: 'mcp' }));
        },
        afterCreated: async (r) => (o.afterServerCreated ? o.afterServerCreated(r) : null),
        async lockdown(serverId, plan) {
            const s = getRulesSession();
            if (!s) throw { status: 401 };
            const headers = { Authorization: `Bearer ${s.token}`, 'X-Cipherline-Via': 'mcp' };
            try {
                if (plan.action === 'start') await axios.post(apiUrl`/servers/${serverId}/lockdown`, plan.body, { headers, timeout: REQUEST_TIMEOUT_MS });
                else await axios.delete(apiUrl`/servers/${serverId}/lockdown`, { headers, timeout: REQUEST_TIMEOUT_MS });
            } catch (e) {
                const x = e as { response?: { status?: number; data?: { code?: string } } };
                throw { status: x.response?.status ?? 0, code: x.response?.data?.code };
            }
        },
    };
}
