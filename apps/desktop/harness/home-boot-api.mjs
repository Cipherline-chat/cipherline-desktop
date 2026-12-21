// Home boot bench (home-instant): a FAKE local API + static server, so the REAL production renderer can run a
// signed-in "returning user" launch in a plain browser with no Docker stack and no real API. Never points at prod:
// build the renderer with VITE_API_HOST=127.0.0.1:<apiPort>.
//
//   node harness/home-boot-api.mjs <distDir> [staticPort=5398] [apiPort=5399] [latencyMs=300]
// Static files on :staticPort, the API on :apiPort (/v1/...). Every API reply is delayed by latencyMs, like a real
// round trip plus server time. Unknown routes answer 404 and are listed in GET /__unknown (to grow the fixtures).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve(process.argv[2] ?? '.');
const staticPort = Number(process.argv[3] ?? 5398);
const apiPort = Number(process.argv[4] ?? 5399);
let latency = Number(process.argv[5] ?? 300);

export const ME = '00000000-0000-4000-8000-000000000001';
const uid = n => `00000000-0000-4000-8000-${String(1000 + n).padStart(12, '0')}`;
const sid = n => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const NAMES = ['Maya', 'Theo', 'Priya', 'Jonas', 'Aiko', 'Lena', 'Omar', 'Rosa', 'Felix', 'Nadia', 'Sven', 'Iris', 'Kofi', 'Mila', 'Ravi', 'Tess', 'Hugo', 'Zara', 'Ezra', 'Juno'];
const now = Date.now();
const iso = ms => new Date(ms).toISOString();
const friends = NAMES.map((name, i) => ({ user_id: uid(i), username: name, discriminator: 1000 + i, display_name: name, avatar_url: null, since: iso(now - 86400e3 * (i + 3)) }));
const conversations = NAMES.slice(0, 12).map((name, i) => ({
    conversation_id: uid(100 + i), id: uid(100 + i), type: 'dm', title: name, other_user_id: uid(i), is_self: false,
    avatar_url: null, created_at: iso(now - 86400e3 * 30), last_message_at: iso(now - 3600e3 * (i + 1)),
}));
const SERVERS = ['Woodshop', 'Night Owls', 'Pixel Club', 'Trail Crew', 'Book Nook', 'Synth Lab'];
const servers = SERVERS.map((name, i) => ({
    server_id: sid(i + 1), name, description: null, icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: i === 0 ? ME : uid(i),
    created_at: iso(now - 86400e3 * 60), member_count: 40 + i * 13,
}));
// HB_AVATARS=1: everyone gets an ENCRYPTED profile picture from <distDir>/fx (harness/avatar-pop-fixtures.mjs DIR,
// run after the build): friends, DM partners, yourself, and the server icons (their keys inline on the server row,
// as the API sends them). Served like MinIO: GET /attachments/:id/key, GET /attachments/:id/download -> a URL here.
const fx = process.env.HB_AVATARS ? JSON.parse(fs.readFileSync(path.join(dist, 'fx', 'manifest.json'), 'utf8')).users : null;
const fxByAvatar = new Map((fx ?? []).map(u => [u.avatar, u]));
if (fx) {
    friends.forEach((f, i) => { f.avatar_url = fx[i].avatar; });
    conversations.forEach((c, i) => { c.avatar_url = fx[i].avatar; });
    servers.forEach((s, i) => { const u = fx[900 + i]; s.icon_attachment = u.avatar; s.icon_key_b64 = u.keyB64; s.icon_nonce_b64 = u.nonceB64; });
}
const me = { user_id: ME, username: 'Dawson', discriminator: 4821, display_name: 'Dawson', email: 'bench@example.test', bio: null, avatar_url: null, banner_url: null, created_at: iso(now - 86400e3 * 90) };

if (fx) me.avatar_url = fx[950].avatar;
const ROUTES = [
    [/^\/attachments\/([^/]+)\/key$/, (m, u) => { const f = fxByAvatar.get(u.split('/')[2]); return f ? { file_key_b64: f.keyB64, file_nonce_b64: f.nonceB64 } : undefined; }],
    [/^\/attachments\/([^/]+)\/download$/, (m, u) => (fxByAvatar.has(u.split('/')[2]) ? { download_url: `http://127.0.0.1:${staticPort}/fx/${u.split('/')[2]}.bin`, mime_type: 'image/jpeg' } : undefined)],
    [/^\/auth\/me$/, () => me],
    [/^\/conversations$/, () => conversations],
    [/^\/friends$/, () => ({ accepted: friends, pending_incoming: [], pending_outgoing: [], blocked: [] })],
    [/^\/servers$/, () => servers],
    [/^\/servers\/[^/]+\/channels$/, (m, u) => {
        const s = u.split('/')[2];
        return ['general', 'chat', 'media'].map((n, i) => ({ channel_id: `${s.slice(0, 30)}${i}000000`, server_id: s, name: n, type: 'text', kind: 'text', position: i, category_id: null }));
    }],
    [/^\/voice-participants$/, () => ({})],
    [/^\/presence(\/.*)?$/, () => ({ online: friends.slice(0, 7).map(f => f.user_id) })],
    [/^\/billing\/status$/, () => ({ status: 'active', effective_status: 'active', plan: 'pro', is_paid: true })],
];

const unknown = new Map();
const api = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': '*' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    if (u.pathname === '/__unknown') { res.writeHead(200, { ...cors, 'content-type': 'application/json' }); return res.end(JSON.stringify([...unknown].sort((a, b) => b[1] - a[1]))); }
    if (u.pathname === '/__latency') { latency = Number(u.searchParams.get('ms') ?? latency); res.writeHead(200, cors); return res.end(String(latency)); }
    const p = u.pathname.replace(/^\/v1/, '');
    const hit = ROUTES.find(([re]) => re.test(p));
    setTimeout(() => {
        if (!hit) {
            const k = `${req.method} ${p.replace(/[0-9a-f-]{36}/g, ':id')}`;
            unknown.set(k, (unknown.get(k) ?? 0) + 1);
            res.writeHead(404, { ...cors, 'content-type': 'application/json' });
            return res.end('{"message":"bench: no fixture"}');
        }
        const body = hit[1](null, p);
        if (body === undefined) { res.writeHead(404, { ...cors, 'content-type': 'application/json' }); return res.end('{}'); }
        res.writeHead(200, { ...cors, 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
    }, latency);
});
api.listen(apiPort, '127.0.0.1');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.json': 'application/json', '.webp': 'image/webp', '.mp3': 'audio/mpeg' };
http.createServer((req, res) => {
    const f = path.join(dist, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!f.startsWith(dist)) { res.writeHead(403); return res.end(); }
    fs.readFile(f.endsWith('/') ? path.join(f, 'index.html') : f, (err, buf) => {
        if (err) { res.writeHead(404); return res.end(); }
        // HB_IMMUTABLE=1: hashed build files cacheable for good, as the apps' loopback servers serve them since
        // next-open-fast (electron/static-cache.ts, desktop-host static_server.rs), so the HTTP cache and V8's code
        // cache work across "restarts" like in the shipped apps. Default: no-store (every launch compiles from scratch).
        const immutable = process.env.HB_IMMUTABLE && /[\\/]assets[\\/]/.test(f);
        res.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream', 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-store', 'access-control-allow-origin': '*' });
        res.end(buf);
    });
}).listen(staticPort, '127.0.0.1');
console.log(`home-boot-api: static ${dist} on :${staticPort}, api on :${apiPort}, latency ${latency} ms`);
