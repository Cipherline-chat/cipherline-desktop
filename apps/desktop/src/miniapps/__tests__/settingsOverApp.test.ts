/** Opening Settings must not shrink an open app to the small window: it draws over the app and over that window. */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(resolve(__dirname, '..', '..', p), 'utf8');
const zOf = (css: string, selector: string) => Number(new RegExp(`${selector.replace(/[.()>:]/g, '\\$&')}\\{[^}]*?z-index:(\\d+)`).exec(css)?.[1]);

describe('settings over an open app', () => {
    it('does not tell the store that the server was left', () => {
        expect(read('components/Dashboard.tsx')).toContain('miniappsStore.setFrontServer(gateServerId); }, [gateServerId]);');
    });
    it('lies above every app layer, the small window included', () => {
        const settings = read('styles/settings-descent.css'), apps = read('miniapps/ui/miniapps.css'), mini = read('miniapps/mini/mini.css');
        const layers = [...`${apps}\n${mini}`.matchAll(/\.mapp-layer[^{}]*\{[^}]*?z-index:(\d+)/g)].map(m => Number(m[1]));
        expect(layers.length).toBeGreaterThanOrEqual(3);
        for (const selector of ['.sd-root', '.sd-veil']) expect(zOf(settings, selector)).toBeGreaterThan(Math.max(...layers));
    });
});
