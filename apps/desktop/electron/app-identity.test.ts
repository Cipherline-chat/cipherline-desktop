import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { APP_NAME, APP_USER_MODEL_ID, applyAppIdentity } from './app-identity';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('app identity (where all local data lives)', () => {
    it('names the app Cipherline, and sets the Windows AppUserModelId only on Windows', () => {
        for (const platform of ['win32', 'darwin', 'linux'] as const) {
            const app = { setName: vi.fn(), setAppUserModelId: vi.fn() };
            applyAppIdentity(app, platform);
            expect(app.setName).toHaveBeenCalledWith('Cipherline');
            if (platform === 'win32') expect(app.setAppUserModelId).toHaveBeenCalledWith(APP_USER_MODEL_ID);
            else expect(app.setAppUserModelId).not.toHaveBeenCalled();
        }
    });

    it('the name is the folder installed builds already use (build.productName), not the package name', () => {
        const pkg = JSON.parse(read('../package.json')) as { name: string; build: { productName: string } };
        expect(APP_NAME).toBe(pkg.build.productName);
        // The trap: before setName runs, Electron's name is this, and an early path lookup moves the data here.
        expect(pkg.name).not.toBe(APP_NAME);
    });
});

// 2026-12-02: crashReporter.start() at main.ts module load ran BEFORE app.setName('Cipherline'), so
// 0.1.10-staging.310 moved every install to <appData>/desktop: an empty store, signed out, history "gone".
describe('main.ts names the app before anything can resolve a path', () => {
    const main = read('./main.ts');
    const init = read('./app-identity-init.ts');

    it("main.ts's FIRST import is the identity init, ahead of every module that could resolve a path", () => {
        const firstImport = main.split('\n').find((l) => /^import\b/.test(l));
        expect(firstImport).toBe("import './app-identity-init';");
    });

    it('the init applies the identity with the real app at load', () => {
        expect(init).toMatch(/import \{ app \} from 'electron';/);
        expect(init).toMatch(/^applyAppIdentity\(app, process\.platform\);$/m);
    });

    it('there is one place that names the app: no other setName / setAppUserModelId in main.ts', () => {
        expect(main).not.toMatch(/\bapp\.setName\(/);
        expect(main).not.toMatch(/\bapp\.setAppUserModelId\(/);
    });
});
