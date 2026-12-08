/** Pure helpers for Safety -> Recovery (snapshot diff wording). Kept out of the component file so it only exports components. */

import { t } from '../i18n';
export interface SnapshotDiff {
    snapshot: { id: string };
    missing: { roles: Array<{ id: string; name: string }>; categories: Array<{ id: string; name: string }>; channels: Array<{ id: string; name: string; with_messages: boolean }>; dividers: number; overrides: number; member_roles: number };
    changed: { roles: Array<{ id: string; name: string; fields: string[] }>; categories: Array<{ id: string; name: string }>; channels: Array<{ id: string; name: string; fields: string[] }>; overrides: number };
}

export const CAUSE_LABEL: Record<string, string> = { get daily() { return t('Daily'); }, get pre_action() { return t('Before a risky action'); }, get manual() { return t('Saved by hand'); }, get pre_restore() { return t('Before a restore'); } };

export function summariseDiff(d: SnapshotDiff): string[] {
    const out: string[] = [];
    const m = d.missing, c = d.changed;
    if (m.channels.length) out.push((m.channels.length > 4 ? t('{count, plural, one {Bring back # channel: {map}…} other {Bring back # channels: {map}…}}', { map: m.channels.slice(0, 4).map(x => '#' + x.name + (x.with_messages ? ' (with messages)' : '')).join(', '), count: m.channels.length }) : t('{count, plural, one {Bring back # channel: {map}} other {Bring back # channels: {map}}}', { map: m.channels.slice(0, 4).map(x => '#' + x.name + (x.with_messages ? ' (with messages)' : '')).join(', '), count: m.channels.length })));
    if (m.roles.length) out.push((m.roles.length > 4 ? t('{count, plural, one {Bring back # role: {map}…} other {Bring back # roles: {map}…}}', { map: m.roles.slice(0, 4).map(x => x.name).join(', '), count: m.roles.length }) : t('{count, plural, one {Bring back # role: {map}} other {Bring back # roles: {map}}}', { map: m.roles.slice(0, 4).map(x => x.name).join(', '), count: m.roles.length })));
    if (m.categories.length) out.push(t('{count, plural, one {Bring back # category} other {Bring back # categories}}', { count: m.categories.length }));
    if (m.overrides) out.push(t('{overrides, plural, one {Restore # channel permission} other {Restore # channel permissions}}', { overrides: m.overrides }));
    if (m.member_roles) out.push(t('{member_roles, plural, one {Give # role assignment back} other {Give # role assignments back}}', { member_roles: m.member_roles }));
    if (c.roles.length) out.push((c.roles.length > 3 ? t('{count, plural, one {Reset # changed role ({map}…)} other {Reset # changed roles ({map}…)}}', { map: c.roles.slice(0, 3).map(x => x.name).join(', '), count: c.roles.length }) : t('{count, plural, one {Reset # changed role ({map})} other {Reset # changed roles ({map})}}', { map: c.roles.slice(0, 3).map(x => x.name).join(', '), count: c.roles.length })));
    if (c.channels.length) out.push(t('{count, plural, one {Reset # changed channel} other {Reset # changed channels}}', { count: c.channels.length }));
    if (c.overrides) out.push(t('{overrides, plural, one {Reset # changed channel permission} other {Reset # changed channel permissions}}', { overrides: c.overrides }));
    return out;
}
