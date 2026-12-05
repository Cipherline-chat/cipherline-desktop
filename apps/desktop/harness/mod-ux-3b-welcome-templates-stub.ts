/* eslint-disable -- visual harness, not shipped. Stands in for utils/serverTemplatesIo (the E2EE policy channel): templates are kept in memory. */
const store = new Map<string, string>([['tpl1', 'Welcome to {server}, {user}! Say hi in {channel} and grab your colour role in #roles.']]);
let n = 0;
export async function saveServerTemplate(_serverId: string, _kind: string, text: string) { const id = `tpl-new-${++n}`; store.set(id, text); return { ok: true as const, id }; }
export async function readServerTemplateFresh(_serverId: string, id: string) { const t = store.get(id); return t ? { kind: 'ok' as const, text: t } : { kind: 'unavailable' as const }; }
export async function loadServerTemplate(_serverId: string, id: string) { return readServerTemplateFresh(_serverId, id); }
