/* eslint-disable -- visual harness, not shipped */
import { listeningStore } from '../../src/utils/integrations/listening';
import { NOW, ago, iso, world, FRESH } from './world';
// ── The real app's props, from the shared world ─────────────────────────────
export const friendStatuses: Record<string, any> = Object.fromEntries(world.friends.map(f => [f.user_id, {
    status: f.status, custom_status_text: f.say?.text ?? null, custom_status_emoji: f.say?.emoji ?? null,
    current_game: f.game ?? null, on_mobile: !!f.on_mobile,
}]));
export const presence: Record<string, boolean> = Object.fromEntries(world.friends.map(f => [f.user_id, f.status !== 'offline']));
export const serverChannels: Record<string, any[]> = {};
export const voiceParticipants: Record<string, string[]> = {};
export const huddleCalls: Record<string, any[]> = {};
const CONNECT = String((1n << 16n) | (1n << 24n));
for (const s of world.servers) serverChannels[s.server_id] = [{ channel_id: `${s.server_id}-general`, server_id: s.server_id, kind: 'text', name: 'general', my_permissions: CONNECT }];
for (const c of world.calls) {
    serverChannels[c.server_id].push({ channel_id: c.channel_id, server_id: c.server_id, kind: c.kind, name: c.kind === 'huddle' ? 'calls' : c.name, my_permissions: CONNECT });
    if (c.kind === 'voice') voiceParticipants[c.channel_id] = c.people;
    else huddleCalls[c.channel_id] = [{ call_id: c.id, huddle_id: c.channel_id, name: c.name, spawner_user_id: c.people[0], spawned_at: iso(ago(c.startedMin)), participants: c.people }];
}
for (const f of world.friends) if (f.listening && f.status !== 'offline') listeningStore.set(f.user_id, { kind: 'listening', source: 'spotify', track: f.listening.track, artist: f.listening.artist, album: null, startedAt: ago(2), durationMs: 252_000, endsAt: NOW + 200_000 } as any);

