/**
 * Every request the phone's automations page may hand to the native app: what the computer's editor really calls, found in its code
 * (AutomationSheet, useBuilderCtx, communityParts, miniapps/api installs, scheduledMessages list, createRole). The native side keeps its OWN
 * copy of this list and is the real gate (docs/plans/apps/phone-automations-bridge.md); this one makes a mistake fail here, early.
 * A new call in the editor needs a new line here, or phones get "That did not work" for it.
 */

export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

export interface Rule {
    method: Method;
    /** `{sid}` = the server this page was started for; `{id}` = a UUID; `{tid}` = a saved wording's id. */
    path: string;
    /** Query keys that may be present; none otherwise. */
    query?: readonly string[];
    /** A successful answer changed what is saved: the page says `{type:'saved'}`. */
    saves?: boolean;
    /** Only when the native app said this person may create roles. */
    needsRoleCreate?: boolean;
    /** Answered by the phone itself (end-to-end encrypted on the device). NEVER forwarded to the server. */
    local?: boolean;
}

export const ALLOW_LIST: readonly Rule[] = [
    { method: 'GET', path: '/servers/{sid}/automations' },
    { method: 'POST', path: '/servers/{sid}/automations', saves: true },
    { method: 'POST', path: '/servers/{sid}/automations/simulate', query: ['expand'] },
    { method: 'PUT', path: '/servers/{sid}/automations/{id}', saves: true },
    { method: 'DELETE', path: '/servers/{sid}/automations/{id}', saves: true },
    { method: 'GET', path: '/servers/{sid}/roles' },
    { method: 'POST', path: '/servers/{sid}/roles', needsRoleCreate: true },
    { method: 'GET', path: '/servers/{sid}/channels' },
    { method: 'GET', path: '/servers/{sid}/categories' },
    { method: 'GET', path: '/miniapps/servers/{sid}/installs' },
    { method: 'GET', path: '/servers/{sid}/scheduled-messages' },
    { method: 'GET', path: '/servers/{sid}/members' },
    { method: 'GET', path: '/servers/{sid}/app-emails' },
    { method: 'POST', path: '/servers/{sid}/app-emails' },
    { method: 'DELETE', path: '/servers/{sid}/app-emails/{id}' },
    { method: 'POST', path: '/native/templates', local: true },
    { method: 'GET', path: '/native/templates/{tid}', query: ['kind'], local: true },
];

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The same ids the saved-wording code accepts (utils/serverTemplates.ts), minus all-dots ("..", a path trick). */
const TEMPLATE_ID_RE = /^(?=.*[A-Za-z0-9])[A-Za-z0-9_.-]{1,64}$/;

const segmentOk = (pattern: string, value: string, serverId: string): boolean => {
    if (pattern === '{sid}') return value === serverId;
    if (pattern === '{id}') return UUID_RE.test(value);
    if (pattern === '{tid}') return TEMPLATE_ID_RE.test(value);
    return pattern === value;
};

/** The rule for this request, or null. `path` has no query string; no encoded or relative segment ever matches. */
export function matchRule(method: string, path: string, serverId: string | null): Rule | null {
    if (!serverId || !path.startsWith('/')) return null;
    const got = path.split('/');
    for (const rule of ALLOW_LIST) {
        if (rule.method !== method) continue;
        const want = rule.path.split('/');
        if (want.length !== got.length) continue;
        if (want.every((w, i) => segmentOk(w, got[i], serverId))) return rule;
    }
    return null;
}
