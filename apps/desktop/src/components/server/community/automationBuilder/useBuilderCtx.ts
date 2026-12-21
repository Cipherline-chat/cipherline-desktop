import { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../../../utils/apiPath';
import { loadServerTemplate, saveServerTemplate } from '../../../../utils/serverTemplatesIo';
import { defaultSourceStore, listScheduled, parseSource, sourceKey, type SourceStore } from '../../../../utils/scheduledMessages';
import { miniappsApi } from '../../../../miniapps/api';
import { grantableRoles } from '../automationsModel';
import { ladderSummary, warningsConfigOf } from '../../safety/warningsLogic';
import type { SafetyView } from '../../../../utils/safety';
import { deviceZone, formatInZone, scheduledChoiceLabel, toItems } from '../scheduleModel';
import type { ServerRef, useRolesAndChannels } from '../communityParts';
import type { BuilderCtx, EmailAddress } from './types';
import * as i18n from '../../../../i18n';

/**
 * Everything the automation builder needs to know about a server, in one place: the Settings page and the sheet an app opens
 * (`automations.edit`) build the same thing, so the two editors cannot drift apart.
 */
export function useBuilderCtx({ server, token, userId, lookup, needsApps, onNewScheduled, onCreateRole, readLadder = false }: {
    server: ServerRef;
    token: string | null;
    userId: string | null;
    lookup: ReturnType<typeof useRolesAndChannels>;
    /** Read the server's apps, to name the ones automations start from. */
    needsApps: boolean;
    /** "Write a new one" on the scheduled-message step; without it only existing messages are offered. */
    onNewScheduled?: () => Promise<string | null>;
    /** "+ Create a role…" in a role picker; absent when this person may not create roles. */
    onCreateRole?: () => Promise<string | null>;
    /** Read the warning ladder (only someone who can edit automations needs the overlap note; Safety is managers-only anyway). */
    readLadder?: boolean;
}): BuilderCtx {
    const { roles, channels, names } = lookup;
    const serverId = server.server_id;
    const [installs, setInstalls] = useState<{ server: string; rows: Array<{ install_id: string; channel_id: string }> }>({ server: '', rows: [] });
    useEffect(() => {
        if (!token || !needsApps) return;
        let live = true;
        // Apps may be switched off or this account may not see them: the sentence then just says "an app".
        miniappsApi.installs(token, serverId)
            .then(r => { if (live) setInstalls({ server: serverId, rows: r.installs ?? [] }); })
            .catch(() => undefined);
        return () => { live = false; };
    }, [token, serverId, needsApps]);

    // The warning ladder (Safety -> Warnings & timeouts): read once, so a "reaches N warnings" automation can say it would act a second time.
    const [ladder, setLadder] = useState<{ server: string; text: string | null }>({ server: '', text: null });
    useEffect(() => {
        if (!token || !readLadder) return;
        let live = true;
        axios.get(apiUrl`/servers/${serverId}/safety`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => { if (!live) return; const l = warningsConfigOf(r.data as SafetyView).ladder; setLadder({ server: serverId, text: l.enabled && l.steps.length ? ladderSummary(l) : null }); })
            .catch(() => undefined);
        return () => { live = false; };
    }, [token, serverId, readLadder]);

    return useMemo<BuilderCtx>(() => {
        const all = roles ?? [];
        const chName = (id: string) => { const c = (channels ?? []).find(x => x.channel_id === id); return c ? `#${c.name}` : i18n.t('a deleted channel'); };
        const rows = installs.server === serverId ? installs.rows : [];
        const appName = (installId: string) => {
            const row = rows.find(x => x.install_id.toLowerCase() === installId.toLowerCase());
            const c = row ? (channels ?? []).find(x => x.channel_id === row.channel_id) : undefined;
            return c ? `#${c.name}` : i18n.t('an app');
        };
        const headers = { Authorization: `Bearer ${token}` };
        return {
            serverName: server.name, names: { ...names, app: appName }, grantable: grantableRoles(all), anyRole: all.filter(r => !r.is_everyone).sort((a, b) => b.position - a.position),
            allRoles: all, channels: channels ?? [], me: userId ?? undefined, ladder: ladder.server === serverId ? ladder.text : null,
            templates: { save: (kind, text) => saveServerTemplate(serverId, kind, text), load: (id, kind) => loadServerTemplate(serverId, id, kind) },
            scheduled: token ? {
                list: async () => {
                    const once = toItems(await listScheduled(serverId, token)).filter(i => i.kind === 'once' && !i.released && !i.failed);
                    // The title is the card's own name, kept on the device that wrote it (the server never reads message text).
                    let st: SourceStore | null = null;
                    try { st = await defaultSourceStore(); } catch { st = null; }
                    return once.map(i => {
                        let card: { title?: string; body?: string } | null = null;
                        if (st && userId) { try { card = parseSource(st.get(sourceKey(userId, i.id)))?.card ?? null; } catch { card = null; } }
                        return { id: i.id, label: scheduledChoiceLabel(card, chName(i.channel_id), i.next ? formatInZone(i.next, deviceZone()) : 'no time set') };
                    });
                },
                ...(onNewScheduled ? { create: onNewScheduled } : {}),
            } : undefined,
            ...(onCreateRole ? { createRole: onCreateRole } : {}),
            // "Try it on a member" and the team list: the member list, read only when one of them opens.
            members: token ? {
                list: async () => {
                    const r = await axios.get<Array<{ user_id: string; username?: string | null; nickname?: string | null }>>(apiUrl`/servers/${serverId}/members`, { headers });
                    return (Array.isArray(r.data) ? r.data : []).map(m => ({ user_id: m.user_id, label: m.nickname || m.username || i18n.t('A member') }));
                },
            } : undefined,
            email: token ? {
                list: async () => (await axios.get<{ addresses: EmailAddress[] }>(apiUrl`/servers/${serverId}/app-emails`, { headers })).data?.addresses ?? [],
                add: async (email) => {
                    try { await axios.post(apiUrl`/servers/${serverId}/app-emails`, { email }, { headers }); return { ok: true }; }
                    catch (e) {
                        const msg = (e as { response?: { status?: number; data?: { message?: unknown } } }).response;
                        if (msg?.status === 429) return { ok: false, message: i18n.t('Slow down a little. Try again in a minute.') };
                        return { ok: false, message: typeof msg?.data?.message === 'string' ? msg.data.message : i18n.t('That address could not be added. Check it and try again.') };
                    }
                },
                remove: async (addressId) => { await axios.delete(apiUrl`/servers/${serverId}/app-emails/${addressId}`, { headers }); },
            } : undefined,
        };
    }, [roles, channels, names, installs, serverId, server.name, token, userId, onNewScheduled, onCreateRole, ladder]);
}
