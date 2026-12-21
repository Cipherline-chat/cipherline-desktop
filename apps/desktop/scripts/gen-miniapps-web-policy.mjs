// Copies the web slot's rules and page scripts (contract 9.7) to the hosts that cannot import them:
//   packages/shared/miniapps/web.ts        -> electron/miniapps/web/policy.ts (the main process compiles only electron/**)
//   electron/miniapps/web/page-scripts.ts  -> apps/desktop-host/src/miniapps/web-page.json (Cipherline Next; the phones carry a copy)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';
const here = dirname(fileURLToPath(import.meta.url));
const head = '// GENERATED COPY of packages/shared/miniapps/web.ts (the main process cannot import outside electron/).\n// Refresh: node scripts/gen-miniapps-web-policy.mjs. policy.test.ts fails when the two differ.\n';
writeFileSync(join(here, '../electron/miniapps/web/policy.ts'), head + readFileSync(join(here, '../../../packages/shared/miniapps/web.ts'), 'utf8'));
const js = transformSync(readFileSync(join(here, '../electron/miniapps/web/page-scripts.ts'), 'utf8'), { loader: 'ts', format: 'esm' }).code;
const p = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
writeFileSync(join(here, '../../desktop-host/src/miniapps/web-page.json'), p.pageJson());
