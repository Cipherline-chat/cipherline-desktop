import type { ServerEmoji } from '../src/hooks/useServerEmojis';
export const SERVERS = [
    { server_id: '00000000-0000-4000-8000-000000000000', name: 'Cipherline HQ' },
    { server_id: '11111111-1111-4111-8111-111111111111', name: 'Pixel Art Club' },
    { server_id: '22222222-2222-4222-8222-222222222222', name: 'Speedrunning Every Game Ever Made Including The Obscure Ones' },
    { server_id: '33333333-3333-4333-8333-333333333333', name: 'Book Nook' },
    { server_id: '44444444-4444-4444-8444-444444444444', name: 'Empty Server' },
];
const mk = (sid: string, names: string[]): ServerEmoji[] => names.map((n, i) => ({
    emoji_id: `${sid.slice(0, 8)}-0000-4000-8000-${String(i).padStart(12, '0')}`, server_id: sid, name: n,
    attachment_id: `att-${n}`, key_b64: 'k', nonce_b64: 'n', animated: false, created_by: null, created_at: '2026-12-12T00:00:00Z',
}));
export const FIXTURE: Record<string, ServerEmoji[]> = {
    [SERVERS[0].server_id]: mk(SERVERS[0].server_id, ['hq_wave', 'hq_lock', 'hq_ship']),
    [SERVERS[1].server_id]: mk(SERVERS[1].server_id, ['pixel_heart', 'pixel_cat', 'pixel_star', 'pixel_sword', 'pixel_coin', 'pixel_mushroom', 'pixel_ghost', 'pixel_key', 'pixel_gem', 'pixel_bomb']),
    [SERVERS[2].server_id]: mk(SERVERS[2].server_id, ['wr', 'pb', 'gg', 'clip', 'skip']),
    [SERVERS[3].server_id]: mk(SERVERS[3].server_id, ['booked', 'tea', 'bookmark', 'quill']),
    [SERVERS[4].server_id]: [],
};
