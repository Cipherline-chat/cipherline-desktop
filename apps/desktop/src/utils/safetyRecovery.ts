/** Pure helpers for Safety -> Recovery (snapshot diff wording). Kept out of the component file so it only exports components. */

export interface SnapshotDiff {
    snapshot: { id: string };
    missing: { roles: Array<{ id: string; name: string }>; categories: Array<{ id: string; name: string }>; channels: Array<{ id: string; name: string; with_messages: boolean }>; dividers: number; overrides: number; member_roles: number };
    changed: { roles: Array<{ id: string; name: string; fields: string[] }>; categories: Array<{ id: string; name: string }>; channels: Array<{ id: string; name: string; fields: string[] }>; overrides: number };
}

export const CAUSE_LABEL: Record<string, string> = { daily: 'Daily', pre_action: 'Before a risky action', manual: 'Saved by hand', pre_restore: 'Before a restore' };

export function summariseDiff(d: SnapshotDiff): string[] {
    const out: string[] = [];
    const m = d.missing, c = d.changed;
    if (m.channels.length) out.push(`Bring back ${m.channels.length} channel${m.channels.length === 1 ? '' : 's'}: ${m.channels.slice(0, 4).map(x => '#' + x.name + (x.with_messages ? ' (with messages)' : '')).join(', ')}${m.channels.length > 4 ? '…' : ''}`);
    if (m.roles.length) out.push(`Bring back ${m.roles.length} role${m.roles.length === 1 ? '' : 's'}: ${m.roles.slice(0, 4).map(x => x.name).join(', ')}${m.roles.length > 4 ? '…' : ''}`);
    if (m.categories.length) out.push(`Bring back ${m.categories.length} categor${m.categories.length === 1 ? 'y' : 'ies'}`);
    if (m.overrides) out.push(`Restore ${m.overrides} channel permission${m.overrides === 1 ? '' : 's'}`);
    if (m.member_roles) out.push(`Give ${m.member_roles} role assignment${m.member_roles === 1 ? '' : 's'} back`);
    if (c.roles.length) out.push(`Reset ${c.roles.length} changed role${c.roles.length === 1 ? '' : 's'} (${c.roles.slice(0, 3).map(x => x.name).join(', ')}${c.roles.length > 3 ? '…' : ''})`);
    if (c.channels.length) out.push(`Reset ${c.channels.length} changed channel${c.channels.length === 1 ? '' : 's'}`);
    if (c.overrides) out.push(`Reset ${c.overrides} changed channel permission${c.overrides === 1 ? '' : 's'}`);
    return out;
}
