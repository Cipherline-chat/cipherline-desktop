import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// lazyScreens.tsx (docs/plans/next-ram-diet.md item 2): every lazy screen must point at a real module
// that still exports the named component, and nothing may still import the real module eagerly
// (that would pull it back into the main chunk and silently undo the split).
const dir = __dirname;
const src = readFileSync(join(dir, 'lazyScreens.tsx'), 'utf8');
const targets = [...src.matchAll(/import\('\.\/([^']+)'\)\.then\(m => m\.(\w+)\)/g)].map(m => ({ path: m[1], name: m[2] }));

describe('lazyScreens', () => {
    it('lists the split screens', () => {
        expect(targets.length).toBeGreaterThanOrEqual(10);
    });
    for (const t of targets) {
        it(`${t.name} still exists in ${t.path}`, () => {
            const file = join(dir, t.path + '.tsx');
            expect(existsSync(file)).toBe(true);
            expect(readFileSync(file, 'utf8')).toMatch(new RegExp(`export (const|function) ${t.name}\\b`));
            expect(src).toContain(`export const ${t.name} = `);
        });
    }
    it('no eager value import of a split screen is left in the main call sites', () => {
        const sites = ['Dashboard.tsx', 'ChatPane.tsx', 'SidebarConference.tsx', 'diagnostics/ReportProblemHost.tsx', 'server/discordImport/DiscordImportHost.tsx', 'onboarding/OnboardingHost.tsx'];
        for (const s of sites) {
            const code = readFileSync(join(dir, s), 'utf8');
            for (const t of targets) {
                const base = t.path.split('/').pop();
                const eager = new RegExp(`^import \\{[^}]*\\b${t.name}\\b[^}]*\\} from '[^']*/${base}';`, 'm');
                expect(code, `${s} imports ${t.name} eagerly`).not.toMatch(eager);
            }
        }
    });
});
