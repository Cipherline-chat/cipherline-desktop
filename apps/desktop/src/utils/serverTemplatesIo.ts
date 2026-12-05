/**
 * The real adapters for utils/serverTemplates.ts: the hidden policy channel (the rules registry's session, channel crypto and key ensurer),
 * one shared cache, and two entry points the UI uses. Wiring only; the logic and its tests live in serverTemplates.ts.
 */
import axios from 'axios';
import { apiUrl } from './apiPath';
import { getRulesSession, openRulesRuntime, policyCrypto, publishIoFor, requestPolicyKey } from './rules/rulesRegistry';
import type { PolicyRow } from './rules/policyLists';
import { TemplateCache, loadTemplate, saveTemplate, type LoadTemplateResult, type SaveTemplateResult, type TemplateIo, type TemplateKind } from './serverTemplates';

const cache = new TemplateCache();

export function templateIoFor(serverId: string): TemplateIo {
    const publish = publishIoFor(serverId);
    return {
        crypto: policyCrypto,
        ensurePolicyChannel: () => publish.ensurePolicyChannel(),
        ensurePolicyKey: (channelId) => publish.ensurePolicyKey(channelId),
        postPolicyMessage: (channelId, enc) => publish.postPolicyMessage(channelId, enc),
        async fetchRow(channelId, messageId) {
            const s = getRulesSession();
            const r = await axios.get(apiUrl`/channels/${channelId}/messages`, { headers: { Authorization: `Bearer ${s?.token ?? ''}` }, params: { ids: messageId, limit: 1 } });
            const rows = Array.isArray(r.data) ? r.data as PolicyRow[] : [];
            return rows.find(x => x.id === messageId) ?? null;
        },
    };
}

/** A moderator saves one template; resolves to the id to store in the setting. */
export function saveServerTemplate(serverId: string, kind: TemplateKind, text: string): Promise<SaveTemplateResult> {
    return saveTemplate(templateIoFor(serverId), serverId, kind, text);
}

/** Any member reads one template by id (cached by id; the policy key is requested once when it is missing). */
export async function loadServerTemplate(serverId: string, id: string, kind?: TemplateKind): Promise<LoadTemplateResult> {
    const hit = cache.get(serverId, id);
    if (hit !== undefined) return { kind: 'ok', text: hit };
    const rt = await openRulesRuntime(serverId);
    const channelId = rt?.getPolicyChannelId() ?? null;
    if (!channelId) return { kind: 'unavailable' };
    const io = templateIoFor(serverId);
    const first = await cache.load(io, serverId, channelId, id, kind);
    if (first.kind !== 'unavailable') return first;
    await requestPolicyKey(serverId);
    return cache.load(io, serverId, channelId, id, kind);
}

/** Read without the cache (the editor shows what is stored now). */
export async function readServerTemplateFresh(serverId: string, id: string, kind?: TemplateKind): Promise<LoadTemplateResult> {
    const rt = await openRulesRuntime(serverId);
    const channelId = rt?.getPolicyChannelId() ?? null;
    if (!channelId) return { kind: 'unavailable' };
    return loadTemplate(templateIoFor(serverId), serverId, channelId, id, kind);
}
