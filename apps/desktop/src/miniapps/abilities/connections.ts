/** Settings → Connections: what was allowed, grouped by app and server (contract §31.5). */
import type { ServerYes } from '../api';
import type { LocalGrant } from './grants';

export interface Line { what: string; yes?: ServerYes }
export interface Group { installId: string; app: string; server: string; lines: Line[] }

export function connectionGroups(server: readonly ServerYes[], local: readonly LocalGrant[]): Group[] {
    const by = new Map<string, Group>();
    const group = (installId: string, app: string, name: string): Group => {
        let g = by.get(installId);
        if (!g) { g = { installId, app, server: name, lines: [] }; by.set(installId, g); }
        return g;
    };
    for (const y of server) group(y.install_id, y.app_name, y.server_name ?? '').lines.push({ what: y.what, yes: y });
    for (const l of local) {
        const g = group(l.installId, l.app, l.server);
        // Kept in both places (proximity): one line, which takes both back.
        if (!g.lines.some((x) => x.what === l.what)) g.lines.push({ what: l.what });
    }
    return [...by.values()].sort((a, b) => a.app.localeCompare(b.app) || a.server.localeCompare(b.server));
}
