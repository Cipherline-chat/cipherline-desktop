// Avatar pop-in bench fixtures (harness/avatar-pop-*.): N encrypted profile pictures, like the ones on MinIO.
// Each is a 512x512 JPEG (the upload cap and the size most real avatars are stored at), encrypted with its own
// AES-256-GCM key + 12-byte nonce exactly like an uploaded attachment (ciphertext || 16-byte tag).
//
//   node harness/avatar-pop-fixtures.mjs <outDir> [count=1100]
// Writes <outDir>/fx/<attachmentId>.bin and <outDir>/fx/manifest.json ({ users: [{ id, name, avatar, keyB64, nonceB64 }] }).
// Needs `sharp` (root node_modules). Deterministic: the same count gives the same pictures and ids.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire(import.meta.url);
const sharp = require(process.env.SHARP ?? 'sharp');

const out = path.resolve(process.argv[2] ?? '.');
const count = Number(process.argv[3] ?? 1100);
fs.mkdirSync(path.join(out, 'fx'), { recursive: true });

const FIRST = ['Maya', 'Theo', 'Priya', 'Jonas', 'Aiko', 'Lena', 'Omar', 'Rosa', 'Felix', 'Nadia', 'Sven', 'Iris', 'Kofi', 'Mila', 'Ravi', 'Tess', 'Hugo', 'Zara', 'Ezra', 'Juno', 'Ada', 'Bo', 'Cy', 'Dee'];
const hex = (n, w = 12) => n.toString(16).padStart(w, '0');
// Small deterministic PRNG so reruns produce identical fixtures.
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const color = () => `hsl(${Math.round(rnd() * 360)},${50 + Math.round(rnd() * 40)}%,${35 + Math.round(rnd() * 30)}%)`;

const users = [];
for (let i = 0; i < count; i++) {
    const name = `${FIRST[i % FIRST.length]} ${String.fromCharCode(65 + (i * 7) % 26)}${i}`;
    const avatar = `00000000-0000-4000-a000-${hex(i)}`;
    const a = color(), b = color(), c = color();
    // A photo-like picture: gradient, a few soft shapes and big initials, so JPEG size is realistic (~20-40 KB).
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>
      <filter id="n"><feTurbulence type="fractalNoise" baseFrequency="${(0.6 + rnd()).toFixed(2)}" numOctaves="2" seed="${i}"/><feColorMatrix values="0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0.22 0"/></filter></defs>
      <rect width="512" height="512" fill="url(#g)"/>
      <circle cx="${Math.round(rnd() * 512)}" cy="${Math.round(rnd() * 512)}" r="${120 + Math.round(rnd() * 120)}" fill="${c}" opacity="0.6"/>
      <circle cx="256" cy="210" r="96" fill="rgba(255,255,255,0.85)"/>
      <rect x="116" y="320" width="280" height="220" rx="140" fill="rgba(255,255,255,0.85)"/>
      <rect width="512" height="512" filter="url(#n)"/>
      <text x="256" y="480" font-family="sans-serif" font-size="64" font-weight="700" text-anchor="middle" fill="#111">${name.split(' ').map(s => s[0]).join('')}</text>
    </svg>`;
    const jpeg = await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
    const key = crypto.randomBytes(32), nonce = crypto.randomBytes(12);
    const c2 = crypto.createCipheriv('aes-256-gcm', key, nonce);
    const ct = Buffer.concat([c2.update(jpeg), c2.final(), c2.getAuthTag()]);
    fs.writeFileSync(path.join(out, 'fx', `${avatar}.bin`), ct);
    users.push({ id: `00000000-0000-4000-8000-${hex(5000 + i)}`, name, avatar, keyB64: key.toString('base64'), nonceB64: nonce.toString('base64'), bytes: jpeg.length });
}
fs.writeFileSync(path.join(out, 'fx', 'manifest.json'), JSON.stringify({ users }));
const total = users.reduce((s, u) => s + u.bytes, 0);
console.log(`avatar-pop fixtures: ${users.length} pictures, mean ${Math.round(total / users.length / 1024)} KB, in ${out}/fx`);
