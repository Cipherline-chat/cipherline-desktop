// Kiosk, real-app check: two accounts (mira owns the server, jun is a plain member) on the ISOLATED loopback API, and the
// Kiosk release signed with a throwaway key and put in the isolated store. Loopback only; the throwaway database only.
//   S=<scratch> node setup.mjs accounts | release
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const S = process.env.S; const API = 'http://127.0.0.1:13297/v1';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const psql = (sql) => execFileSync('docker', ['exec', 'cl-kiosk-pg', 'psql', '-U', 'postgres', '-d', 'clkiosk', '-Atqc', sql], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, route, o = {}) {
  const r = await fetch(API + route, { method, headers: { 'content-type': 'application/json', 'x-cl-features': 'miniapps1', ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  if (!r.ok) throw new Error(`${method} ${route} -> ${r.status} ${t.slice(0, 300)}`);
  return j;
}
async function code(email) {
  for (let i = 0; i < 120; i++) {
    const b = fs.readFileSync(`${S}/api.log`, 'utf8').split('┌─ Email to ').slice(1).filter((x) => x.startsWith(email));
    const m = b.length && b[b.length - 1].match(/\b(\d{6})\b/); if (m) return m[1]; await sleep(500);
  }
  throw new Error(`no code for ${email}`);
}
async function account(name) {
  const email = `${name}@kiosk.invalid`; const password = `Harvest-${crypto.randomBytes(6).toString('hex')}-Moon!7`;
  await api('POST', '/auth/register', { body: { email, username: name, password, dob: '1990-01-01' } });
  const v = await api('POST', '/auth/verify-email', { body: { email, code: await code(email) } });
  const f = await api('POST', '/auth/finalize', { body: { finalize_token: v.finalize_token, tos_accepted: true } });
  const token = f.access_token ?? f.token; const me = await api('GET', '/auth/me', { token }); const u = me.user ?? me;
  return { name, email, password, user_id: u.user_id ?? u.id, token };
}
const step = process.argv[2];
if (step === 'accounts') {
  const mira = await account('mira_k'); const jun = await account('jun_k');
  psql(`UPDATE users SET created_at = now() - interval '30 days', email_verified_at = COALESCE(email_verified_at, now()), subscription_status='trial', trial_started_at=now(), trial_ends_at=now()+interval '30 days'`);
  const srv = await api('POST', '/servers', { token: mira.token, body: { name: 'Harbor Club' } });
  const id = srv.server_id ?? srv.id;
  const inv = await api('POST', `/servers/${id}/invites`, { token: mira.token, body: {} });
  const c = inv.code ?? inv.invite?.code ?? inv.invite_code;
  fs.writeFileSync(`${S}/state.json`, JSON.stringify({ mira, jun, server: id, invite: c }, null, 1), { mode: 0o600 });
  console.log('accounts ready, invite', c);
} else if (step === 'release') {
  const out = `${S}/releases`; fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  for (const app of ['kiosk', 'watchparty']) {
    execFileSync('node', [`${REPO}/packages/miniapps-builtin/build.mjs`, `${REPO}/packages/miniapps-builtin/${app}`, '--out', `${S}/build-${app}`], { env: { ...process.env, MINIAPPS_RELEASE_KEY: fs.readFileSync(`${S}/dev-key.pem`, 'utf8') }, stdio: 'inherit' });
    fs.cpSync(`${S}/build-${app}/files`, `${out}/${app}`, { recursive: true }); fs.copyFileSync(`${S}/build-${app}/release.json`, `${out}/${app}.release.json`);
  }
  const ip = execFileSync('docker', ['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', 'cl-kiosk-pg'], { encoding: 'utf8' }).trim();
  execFileSync('node', [`${REPO}/apps/api/scripts/miniapps-seed.mjs`, out, '--apply'], { stdio: 'inherit', cwd: `${REPO}/apps/api`, env: { ...process.env, PG_URL: `postgres://postgres:x@${ip}:5432/clkiosk`, S3_ENDPOINT: 'http://127.0.0.1:9497', S3_ACCESS_KEY_ID: 'clkiosk', S3_SECRET_ACCESS_KEY: 'clkioskclkiosk' } });
} else { console.error('usage: setup.mjs accounts | release'); process.exit(2); }
