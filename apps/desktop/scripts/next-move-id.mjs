#!/usr/bin/env node
// Prints the allowlist entries for one user id and/or device id, for the server's NEXT_MOVE_ALLOW.
//   node apps/desktop/scripts/next-move-id.mjs --user <userId> [--device <deviceId>]
// Same scheme as src/utils/nextMoveCohort.ts. The hashes are what goes in the (public) client-status;
// the ids themselves never leave this machine.
import { createHash } from 'node:crypto';
const a = process.argv.slice(2);
const get = (f) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : undefined; };
const user = get('--user'), device = get('--device');
if (!user && !device) { console.error('usage: next-move-id.mjs --user <userId> [--device <deviceId>]'); process.exit(2); }
const h = (kind, id) => createHash('sha256').update(`cl-next-move-v1:${kind}:${id}`).digest('hex');
if (user) console.log(`user   ${h('user', user).slice(0, 24)}`);
if (device) {
  const full = h('device', device);
  console.log(`device ${full.slice(0, 24)}   (bucket ${parseInt(full.slice(0, 8), 16) % 100})`);
}
