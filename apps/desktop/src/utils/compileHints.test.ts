// The entry and Dashboard chunks are compiled eagerly by V8 (`//# allFunctionsCalledOnLoad`, vite.config.ts cl-compile-hints,
// dashboard-split 2026-12-18): the hint only works as the FIRST line of the file, and only those chunks carry it
// (it costs memory for functions never run).
import { describe, it, expect } from 'vitest';
import config from '../../vite.config';

type Chunk = { type: 'chunk'; name: string; code: string; isEntry?: boolean };
function plugin() {
    const plugins = (config as { plugins: unknown[] }).plugins.flat() as Array<{ name?: string; generateBundle?: { order?: string; handler: (o: unknown, b: Record<string, Chunk>) => void } }>;
    const p = plugins.find(x => x?.name === 'cl-compile-hints');
    if (!p?.generateBundle) throw new Error('cl-compile-hints plugin missing');
    return p.generateBundle;
}

describe('V8 compile hint on the Dashboard chunk', () => {
    it('runs after the other bundle rewrites and puts the hint on the first line of the entry and Dashboard chunks only', () => {
        const gb = plugin();
        expect(gb.order).toBe('post');
        const bundle: Record<string, Chunk> = {
            'assets/Dashboard-x.js': { type: 'chunk', name: 'Dashboard', code: 'const __vite__mapDeps=1;\nexport{a};' },
            'assets/index-x.js': { type: 'chunk', name: 'index', code: 'export{b};', isEntry: true },
            'assets/index-y.js': { type: 'chunk', name: 'index', code: 'export{d};' },
            'assets/SettingsScreen-x.js': { type: 'chunk', name: 'SettingsScreen', code: 'export{c};' },
        };
        gb.handler({}, bundle);
        gb.handler({}, bundle); // idempotent
        expect(bundle['assets/Dashboard-x.js'].code).toBe('//# allFunctionsCalledOnLoad\nconst __vite__mapDeps=1;\nexport{a};');
        expect(bundle['assets/index-x.js'].code).toBe('//# allFunctionsCalledOnLoad\nexport{b};');
        expect(bundle['assets/index-y.js'].code).toBe('export{d};');
        expect(bundle['assets/SettingsScreen-x.js'].code).toBe('export{c};');
    });
});
