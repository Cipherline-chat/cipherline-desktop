// Run the encode checks in Chromium (Electron's engine). Exit 1 if any case fails.
// node run-chromium.mjs <page.html> <playwright-core dir> <chromium executable>
import path from 'node:path';
import { createRequire } from 'node:module';
const [page, pwDir, exe] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)(pwDir);
const b = await chromium.launch({ executablePath: exe, headless: true });
const p = await b.newPage();
await p.goto('file://' + path.resolve(page));
await p.waitForFunction(() => window.__done, null, { timeout: 120_000 });
const r = await p.evaluate(() => window.__done);
await b.close();
for (const c of r.cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  ${JSON.stringify(c.detail)}`);
console.log(r.engine);
const failed = r.cases.filter(c => !c.ok).length;
console.log(`${r.cases.length - failed}/${r.cases.length} passed`);
process.exit(failed ? 1 : 0);
