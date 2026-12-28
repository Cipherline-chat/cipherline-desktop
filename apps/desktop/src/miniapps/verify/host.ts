/**
 * Verification's host side (contract §18.2): every `verify.*` request is one call to the API, which decides everything.
 * The host adds what only it may do: the set-up helper runs only after the manager has read, in a Cipherline window, what Cipherline's server says it will change.
 */
import axios from 'axios';
import { Miniapps } from '@cipherline/shared';
import { apiUrl } from '../../utils/apiPath';
import { MiniappError, type MiniappErrorCode } from '../contract';
import type { Handler } from '../bridge/router';

export const VERIFY_APP_ID = Miniapps.VERIFY_APP_ID;
type SetupState = Miniapps.VerifySetupState;
/** Shows the list and answers yes or no. */
export type ConfirmSetup = (ask: { what: 'apply' | 'undo'; lines: string[] }) => Promise<boolean>;

const codes = new Set<string>(Miniapps.MiniappErrorCodes);
/** The API's refusal in the bridge's words. `VERIFY_*` codes go through unchanged; `VERIFY_WAIT` needs no time here: the app looks again. */
export function verifyError(e: unknown): MiniappError {
    if (e instanceof MiniappError) return e;
    const r = (e as { response?: { status?: number; data?: { code?: unknown; message?: unknown } } })?.response;
    const code = typeof r?.data?.code === 'string' ? r.data.code : '';
    const text = typeof r?.data?.message === 'string' ? r.data.message.slice(0, 200) : code;
    if (code.startsWith('VERIFY_') && codes.has(code)) return new MiniappError(code as MiniappErrorCode, text);
    const as: MiniappErrorCode = !r ? 'MINIAPP_OFFLINE'
        : r.status === 429 ? 'MINIAPP_RATE_LIMITED' : r.status === 403 || r.status === 401 ? 'MINIAPP_NOT_ALLOWED' : r.status === 404 ? 'MINIAPP_NOT_FOUND'
        : r.status === 400 ? 'MINIAPP_BAD_REQUEST' : code === 'MIGRATION_PENDING' ? 'MINIAPP_UNSUPPORTED' : 'MINIAPP_INTERNAL';
    return new MiniappError(as, text, as === 'MINIAPP_NOT_ALLOWED' ? 'no_action' : as === 'MINIAPP_UNSUPPORTED' ? 'old_version' : undefined);
}

export function createVerifyHandlers(d: { token: string; installId: string; confirm: ConfirmSetup }): Record<string, Handler> {
    const auth = { headers: { Authorization: `Bearer ${d.token}` } };
    const url = (path: string) => apiUrl`/miniapps/installs/${d.installId}/verify` + path;
    const get = async (path: string, params?: Record<string, unknown>) => (await axios.get(url(path), { ...auth, ...(params ? { params } : {}) })).data as unknown;
    const post = async (path: string, body: unknown = {}) => (await axios.post(url(path), body, auth)).data as unknown;

    const setup = async (p: Record<string, unknown>): Promise<unknown> => {
        const role = typeof p.role === 'string' && p.role ? p.role : undefined;
        const now = await get('/setup', role ? { role } : undefined) as SetupState;
        if (p.do === 'plan') return now;
        const undo = p.do === 'undo';
        if (undo ? !now.can_undo : now.done || now.blocked) return now; // nothing to do: the app shows why
        // The list comes from the API, never from the app, so a changed app cannot dress up what is about to happen.
        if (!(await d.confirm({ what: undo ? 'undo' : 'apply', lines: undo ? now.lines : now.plan }))) throw new MiniappError('MINIAPP_CANCELLED', 'not confirmed');
        return post(undo ? '/setup/undo' : '/setup/apply', undo ? {} : role ? { role } : {});
    };

    const calls: Record<string, Handler> = {
        'verify.get': () => get(''),
        'verify.start': p => post('/start', p),
        'verify.challenge': p => post('/challenge', p),
        'verify.submit': p => post('/submit', p),
        'verify.cancel': () => post('/cancel'),
        'verify.help': () => post('/help'),
        'verify.waiting': () => get('/waiting'),
        'verify.vouch': p => post('/vouch', p),
        'verify.queue': p => get('/queue', p),
        'verify.decide': p => post('/decide', p),
        'verify.stats': p => get('/stats', p),
        'verify.config': () => get('/config'),
        'verify.save': async p => (await axios.put(url('/config'), p, auth)).data as unknown,
        'verify.raid': p => post('/raid', p),
        'verify.askAgain': () => post('/ask-again'),
        'verify.setup': setup,
    };
    return Object.fromEntries(Object.entries(calls).map(([m, run]) => [m, async (p: Record<string, unknown>) => {
        try { return await run(p); } catch (e) { throw verifyError(e); }
    }]));
}

/** One look at how this member stands, for `gate.ts`. Null when the API cannot say. */
export async function verifyStanding(token: string, installId: string): Promise<{ on: boolean; me: string } | null> {
    try {
        const v = (await axios.get(apiUrl`/miniapps/installs/${installId}/verify`, { headers: { Authorization: `Bearer ${token}` } })).data as { on?: unknown; me?: unknown };
        return { on: v?.on === true, me: typeof v?.me === 'string' ? v.me : '' };
    } catch { return null; }
}
