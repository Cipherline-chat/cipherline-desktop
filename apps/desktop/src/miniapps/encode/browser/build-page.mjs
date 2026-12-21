// Bundle cases.ts into one self-contained HTML page (no network, works from file://) for both engines.
// node apps/desktop/src/miniapps/encode/browser/build-page.mjs <out.html>
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] ?? path.join(here, 'encode-check.html');
const r = await build({ entryPoints: [path.join(here, 'cases.ts')], bundle: true, write: false, format: 'iife', globalName: 'EncodeCheck', target: 'chrome120' });
const js = r.outputFiles[0].text;
writeFileSync(out, `<!doctype html><meta charset="utf-8"><title>encode check</title><pre id="out">running</pre><script>${js}
EncodeCheck.run().then(r => { window.__done = r; document.getElementById('out').textContent = JSON.stringify(r, null, 1); })
  .catch(e => { window.__done = { engine: navigator.userAgent, cases: [{ name: 'crashed', ok: false, detail: { error: String(e && e.stack || e) } }] }; });
</script>`);
console.log(out);
