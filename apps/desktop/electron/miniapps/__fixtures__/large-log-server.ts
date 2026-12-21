/** The stand-in server of the Electron run: the routes a session is read from, and the window's page. Its own process, so it does not slow the app. */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { entry, makeLog, people, type Row } from './large-log';

const dir = process.env.LARGE_LOG_DIR as string;
const port = Number(process.env.LARGE_LOG_PORT);
let rows: Row[] = [];
const PAGE = '<!doctype html><meta charset=utf-8><title>large log</title><body><script src="/page.js"></script>';

http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const json = (v: unknown) => { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(v)); };
    if (u.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'self'; frame-src clapp:" }); return void res.end(PAGE); }
    if (u.pathname === '/page.js') { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' }); return void res.end(fs.readFileSync(path.join(dir, 'page.js'))); }
    if (u.pathname === '/set') {
        rows = makeLog(Number(u.searchParams.get('entries')), Number(u.searchParams.get('each')), u.searchParams.get('mark') ?? '');
        return json({ next: entry(people[1], rows.length + 1, 200) });
    }
    if (u.pathname.endsWith('/events')) { const after = Number(u.searchParams.get('after')); return json({ events: rows.slice(after, after + 200), head_seq: rows.length }); }
    if (u.pathname.endsWith('/snapshot')) return json({ head_seq: rows.length, snapshot: null });
    if (u.pathname.endsWith('/members')) { const q = (u.searchParams.get('ids') ?? '').split(','); return json({ members: people.filter((p) => q.includes(p.user) || q.includes(p.app)).map((p) => ({ user_id: p.user, app_user_id: p.app })) }); }
    if (u.pathname.endsWith('/keys/identity_keys')) return json(people.filter((p) => p.user === u.searchParams.get('user_id')).map((p) => ({ device_id: p.device, identity_key_pub_b64: p.ik })));
    res.writeHead(404); res.end();
}).listen(port, '127.0.0.1', () => console.log('READY'));
