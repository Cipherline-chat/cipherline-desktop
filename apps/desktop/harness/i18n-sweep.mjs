// Any harness page × app language × window size: screenshot + the window-size layout check
// (overflow-measure.mjs). The language is injected before the page's scripts run
// (`__CL_I18N__`, read by src/i18n/core.ts in dev builds), so no harness needs wiring.
//
//   node harness/i18n-sweep.mjs --out=<dir> --lang=en-XA,de,ja --sizes=min,laptop,large,hidpi \
//        --page=http://127.0.0.1:5491/harness/window-sizes.html?scene=channels [--page=…]
// Exit 1 if any case fails. en-XA = pseudo-localization (accented, 40-80 % longer).
import fs from 'fs';
import path from 'path';
import { chromium, exe } from './reaction-center-measure.mjs';
import { measure, untranslatedCheck } from './overflow-measure.mjs';

const args = process.argv.slice(2);
const one = (k, d) => (args.find(a => a.startsWith(`--${k}=`)) ?? `--${k}=${d}`).slice(k.length + 3);
const many = (k) => args.filter(a => a.startsWith(`--${k}=`)).map(a => a.slice(k.length + 3));
const out = one('out', '/tmp/i18n-sweep');
const langs = one('lang', 'en-XA').split(',').filter(Boolean);
const pages = many('page');
const SIZES = { min: [1000, 720, 1], laptop: [1366, 768, 1], large: [1920, 1080, 1], hidpi: [1280, 800, 1.5] };
const sizes = one('sizes', 'min').split(',').filter(s => SIZES[s]);
const LOCALES = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../src/i18n/locales');
fs.mkdirSync(out, { recursive: true });

const catalogOf = (lang) => {
    if (lang === 'en' || lang === 'en-XA') return null;
    return JSON.parse(fs.readFileSync(path.join(LOCALES, `${lang}.json`), 'utf8'));
};

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let failed = 0;
const rows = [];
try {
    for (const url of pages) for (const lang of langs) for (const size of sizes) {
        const [width, height, dsf] = SIZES[size];
        const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dsf });
        await ctx.addInitScript(({ locale, catalog }) => { globalThis.__CL_I18N__ = { locale, catalog }; }, { locale: lang, catalog: catalogOf(lang) });
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        let problems = [];
        const name = `${url.replace(/^.*\/harness\//, '').replace(/\.html\??/, '--').replace(/[^\w=-]+/g, '_')}--${lang}--${size}`;
        try {
            await page.goto(url, { waitUntil: 'commit', timeout: 240000 });
            await page.waitForFunction('window.__ready === true || window.__booted === true', null, { timeout: 120000 }).catch(() => {});
            await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 4000))]));
            await page.waitForTimeout(1200);
            problems = await page.evaluate(measure);
            if (lang === 'en-XA') problems.push(...await page.evaluate(untranslatedCheck));
        } catch (e) {
            problems = [{ kind: 'error', what: String(e.message).split('\n')[0] }];
        }
        for (const e of errors) problems.push({ kind: 'pageerror', what: e.slice(0, 160) });
        const file = path.join(out, `${name}.png`);
        try { await page.screenshot({ path: file }); } catch { /* */ }
        const pass = problems.length === 0;
        if (!pass) failed++;
        rows.push({ url, lang, size, pass, problems, file });
        console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`);
        for (const pr of problems) console.log(`        ${pr.kind}: ${pr.what}`);
        await ctx.close();
    }
} finally {
    await browser.close();
}
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(rows, null, 1));
console.log(`${rows.length - failed}/${rows.length} passed`);
process.exit(failed ? 1 : 0);
