/**
 * Stands in for src/utils/serverTemplatesIo.ts. A notice's words are end-to-end encrypted to the server's policy channel; the page has
 * no keys, so the phone app does that part (its core already does, `cipherline.template/v1`). These two paths are answered ON the phone
 * and never sent to the server.
 */
import axios from 'axios';
import { templateProblem, type LoadTemplateResult, type SaveTemplateResult, type TemplateKind } from '../../../src/utils/serverTemplates';
import { t } from '../../../src/i18n';

const cache = new Map<string, string>();

const failed = (code: unknown): SaveTemplateResult => (code === 'keys'
    ? { ok: false, code: 'keys', message: t('This server\'s keys are still syncing, so the message could not be locked yet. Try again in a moment.') }
    : { ok: false, code: 'error', message: t('The message did not save. Nothing was changed.') });

export async function saveServerTemplate(serverId: string, kind: TemplateKind, text: string): Promise<SaveTemplateResult> {
    const problem = templateProblem(text);
    if (problem) return { ok: false, code: 'invalid', message: problem };
    try {
        const r = await axios.post<{ ok?: unknown; id?: unknown; code?: unknown }>('/native/templates', { server_id: serverId, kind, text: text.trim() });
        const id = r.data?.id;
        if (r.data?.ok === true && typeof id === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(id)) { cache.set(`${serverId}:${id}`, text.trim()); return { ok: true, id }; }
        return failed(r.data?.code);
    } catch { return failed('error'); }
}

async function read(serverId: string, id: string, kind: TemplateKind | undefined): Promise<LoadTemplateResult> {
    try {
        const r = await axios.get<{ kind?: unknown; text?: unknown }>(`/native/templates/${encodeURIComponent(id)}`, kind ? { params: { kind } } : undefined);
        if (r.data?.kind === 'mismatch') return { kind: 'mismatch' };
        if (r.data?.kind !== 'ok' || templateProblem(r.data.text)) return { kind: 'unavailable' };
        cache.set(`${serverId}:${id}`, r.data.text as string);
        return { kind: 'ok', text: r.data.text as string };
    } catch { return { kind: 'unavailable' }; }
}

export async function loadServerTemplate(serverId: string, id: string, kind?: TemplateKind): Promise<LoadTemplateResult> {
    const hit = cache.get(`${serverId}:${id}`);
    return hit !== undefined ? { kind: 'ok', text: hit } : read(serverId, id, kind);
}

export const readServerTemplateFresh = read;
