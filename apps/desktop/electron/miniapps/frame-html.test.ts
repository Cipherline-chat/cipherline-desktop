import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { injectPrelude, PRELUDE_JS } from './clapp-handler';
import { tameHtml } from './frame-html';
import { NET_GUARD_JS } from './netguard';

const shared = path.resolve(__dirname, '../../../../packages/shared/miniapps');
const { cases } = JSON.parse(fs.readFileSync(path.join(shared, 'vectors/frame-html-v1.json'), 'utf8')) as { cases: Array<{ in: string; out: string }> };

describe("the app's own page cannot ask for an early connection (contract 4.2, M4)", () => {
    it('shared vectors: the same rewrite as Next and the phones', () => {
        expect(cases.length).toBeGreaterThan(35);
        for (const c of cases) expect(tameHtml(c.in), c.in).toBe(c.out);
    });
    it('is what the browser is really given, on both sides of the prelude tag', () => {
        expect(injectPrelude('<!doctype html><link rel="preconnect" href="//x">')).toMatch(/<\/script><!doctype html><x-link rel="preconnect" data-href="\/\/x">$/);
        expect(injectPrelude('<!-- <iframe --><p>')).toMatch(/<\/script><!-- <x-iframe --><p>$/);
    });
    it('a page built by Vite is served unchanged but for the prelude', () => {
        const built = '<!doctype html>\n<html lang="en"><head><meta charset="UTF-8" /><script type="module" crossorigin src="./assets/index-a1.js"></script><link rel="modulepreload" crossorigin href="./assets/v-1.js"><link rel="stylesheet" crossorigin href="./assets/index-b2.css"></head><body><div id="root"></div></body></html>';
        expect(injectPrelude(built)).toBe('<!doctype html><script src="/__cl/prelude.js"></script>' + built);
    });
    it('the guard every document runs first is the shared file, word for word (run scripts/gen-miniapps-netguard.mjs after changing it)', () => {
        expect(NET_GUARD_JS).toBe(fs.readFileSync(path.join(shared, 'netguard.js'), 'utf8'));
        expect(PRELUDE_JS.endsWith(NET_GUARD_JS)).toBe(true);
    });
});
