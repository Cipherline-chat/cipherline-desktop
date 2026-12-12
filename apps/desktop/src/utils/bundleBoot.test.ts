import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { existsSync } from 'node:fs';

/**
 * Startup-path guards. Each of these was a measured cause of a slow or hung
 * launch; they are cheap to regress silently (one innocent-looking import),
 * so they are pinned here. See the module docs named in each test.
 */
const SRC = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(SRC, p), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p, out);
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(p);
    }
    return out;
}
const sources = walk(SRC).map(p => ({ path: relative(SRC, p), text: readFileSync(p, 'utf8') }));
/** Static (value) imports of `spec` — type-only imports are erased and don't count. */
const staticImporters = (spec: RegExp) => sources
    .filter(f => f.text.split('\n').some(l => /^\s*import\s+(?!type\b)/.test(l) && spec.test(l)))
    .map(f => f.path);

describe('boot bundle: nothing heavy or blocking on the startup path', () => {
    it('index.css has no remote @import (it blocked first paint AND the app scripts until Google answered) — webFonts.ts', () => {
        const css = read('index.css');
        expect(css).not.toMatch(/@import\s+(url\()?\s*['"]?https?:/i);
    });

    it('the brand fonts are bundled: no Google request at launch, every face file ships — styles/brand-fonts.css', () => {
        const html = readFileSync(resolve(SRC, '..', 'index.html'), 'utf8');
        expect(html).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
        const css = read('styles/brand-fonts.css');
        expect(css).not.toMatch(/https?:/);
        const files = [...css.matchAll(/url\('\.\.\/(assets\/fonts\/[^']+\.woff2)'\)/g)].map(m => m[1]);
        expect(files.length).toBeGreaterThanOrEqual(14);
        for (const f of files) expect(existsSync(resolve(SRC, f)), f).toBe(true);
        for (const fam of ['Fredoka', 'Nunito', 'JetBrains Mono']) expect(css).toContain(`font-family:'${fam}'`);
        expect(read('main.tsx')).toMatch(/import '\.\/styles\/brand-fonts\.css'/);
    });

    it('the 4.8 MB RNNoise worklet source is only reachable through the lazy loader — rnnoiseSources.ts', () => {
        const importers = staticImporters(/from\s+['"][./]*(utils\/)?rnnoise(In)?WorkletSource['"]/);
        expect(importers).toEqual([]);
        expect(read('utils/rnnoiseSources.ts')).toMatch(/import\(['"]\.\/rnnoiseInWorkletSource['"]\)/);
    });

    it('the Speex (Light noise suppression) worklet source and WASM are only reachable through the lazy loaders - speexSources.ts', () => {
        expect(staticImporters(/from\s+['"][./]*(utils\/)?speex(LightWorkletSource|Wasm)['"]/)).toEqual([]);
        // The generated base64 module is only ever pulled in by the lazy speexWasm.ts.
        expect(staticImporters(/from\s+['"][./]*(utils\/)?speexWasmBase64['"]/)).toEqual(['utils/speexWasm.ts']);
        const loader = read('utils/speexSources.ts');
        expect(loader).toMatch(/import\(['"]\.\/speexLightWorkletSource['"]\)/);
        expect(loader).toMatch(/import\(['"]\.\/speexWasm['"]\)/);
    });

    it('emoji-mart and its dataset are only reachable through the lazy picker — emojiPickerLazy.tsx', () => {
        expect(staticImporters(/from\s+['"]\.\.?\/(components\/)?EmojiPicker['"]/)).toEqual([]);
        const direct = staticImporters(/from\s+['"](@emoji-mart\/|emoji-mart)/);
        expect(direct).toEqual(['components/EmojiPicker.tsx']);
    });

    it('reconnecting never hard-reloads the renderer (a full cold start on every wake) — OfflineScreen.tsx', () => {
        const src = read('components/OfflineScreen.tsx').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '');
        expect(src).not.toMatch(/location\.reload/);
    });
});
