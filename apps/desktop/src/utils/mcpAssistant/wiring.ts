/**
 * Connects the renderer to the MCP bridge: answers the ops main asks for (executor.ts, batchOps.ts) with the user's own session.
 * Installed once by AiAssistantHost. Nothing runs unless main sends a request, and main only sends one for an approved connection of
 * an enabled feature; `batch.apply` is only ever requested after the user clicked Apply on the review.
 */
import axios from 'axios';
import { API_BASE } from '../../constants';
import { apiUrl } from '../apiPath';
import { realBlueprintApi, type CreateResult } from '../blueprint/blueprintApi';
import type { ClientStepsOutcome } from '../blueprint/clientSteps';
import { runClientSteps } from '../blueprint/clientSteps';
import { deviceClientStepsIo } from '../blueprint/deviceIo';
import { getRulesSession, openRulesRuntime } from '../rules/rulesRegistry';
import { installMcpExecutor, type McpExecDeps } from './executor';
import type { McpBatchDeps } from './batchOps';
import { publishRulesPatch, readRulesState } from './rulesPatchIo';
import type { AiAssistantApi } from './types';

const REQUEST_TIMEOUT_MS = 15_000;

export interface WiringOptions {
    /** After a server is created from a template (the host opens it, mints keys, runs the device half). Provided by the Dashboard, the same code as the Create-server dialog. */
    afterServerCreated?: (result: CreateResult) => Promise<ClientStepsOutcome | null>;
}

function batchDeps(o: WiringOptions): McpBatchDeps {
    return {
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

export function realDeps(o: WiringOptions = {}): McpExecDeps {
    return {
        async get(path, params) {
            const s = getRulesSession();
            if (!s) throw { status: 401 };
            try {
                // `path` is built from encodeURIComponent'd ids by executor.ts (the same shape apiUrl`...` produces), relative to the API base.
                const r = await axios.get(API_BASE + path, {
                    headers: { Authorization: `Bearer ${s.token}` }, params, timeout: REQUEST_TIMEOUT_MS,
                });
                return r.data;
            } catch (e) {
                const x = e as { response?: { status?: number; data?: { code?: string } } };
                throw { status: x.response?.status ?? 0, code: x.response?.data?.code };
            }
        },
        userId: () => getRulesSession()?.userId ?? null,
        openRules: (id) => openRulesRuntime(id),
        now: () => Math.floor(Date.now() / 1000),
        batch: batchDeps(o),
    };
}

/** The real executor for the real window: the user's session, the real API, the real rules runtime. Returns an unsubscribe. */
export function startMcpExecutor(api: AiAssistantApi | undefined = window.aiAssistant, o: WiringOptions = {}): () => void {
    return installMcpExecutor(api, realDeps(o));
}
