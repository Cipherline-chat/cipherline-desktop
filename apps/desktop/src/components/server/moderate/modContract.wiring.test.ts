/**
 * The Moderate dialog and the Cases tab run on the REAL moderation contract (docs/plans/mod-phase25-api.md): the guessed-contract
 * scaffolding (capability probe, audit-log fallback, `reason_public`, bare-array history) is gone, and the new pieces are wired in.
 */
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { readEn } from '../../../test-support/enSource';

const read = (...p: string[]) => readEn(join(__dirname, '..', '..', '..', ...p));
const mod = (f: string) => read('components', 'server', 'moderate', f);
const NEW_FILES = [
    ['components', 'server', 'moderate', 'moderateModel.ts'], ['components', 'server', 'moderate', 'useModHistory.ts'], ['components', 'server', 'moderate', 'useModSettings.ts'],
    ['components', 'server', 'moderate', 'ModerateMemberDialog.tsx'], ['components', 'server', 'moderate', 'BanByIdDialog.tsx'], ['components', 'server', 'moderate', 'banByIdModel.ts'],
    ['components', 'server', 'cases', 'casesModel.ts'], ['components', 'server', 'cases', 'CasesTab.tsx'], ['components', 'server', 'cases', 'CaseDetail.tsx'],
];

describe('no guesswork left', () => {
    it('the capability probe, the audit-log fallback and the guessed field names are gone', () => {
        for (const f of NEW_FILES) {
            const src = read(...f);
            for (const bad of ['casesApi', '__resetModCapabilities', 'casesApiKnown', 'historyFromAudit', 'reason_public', 'audit_log', 'RECENT_MINUTES', 'recentActionWarning']) {
                expect(src, `${f.join('/')} still mentions ${bad}`).not.toContain(bad);
            }
        }
        expect(read('components', 'server', 'ServerContextPanel.tsx')).not.toContain('casesApiKnown');
    });
    it('uses time formatting from utils/a11y/timeFormat, never toLocale*String, and no raw colours', () => {
        for (const f of NEW_FILES) expect(read(...f)).not.toMatch(/toLocale\w*String/);
        expect(read('styles', 'mod-cases.css')).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/);
    });
    it('Escape goes through the modal stack, never a raw keydown listener', () => {
        for (const f of NEW_FILES.slice(3)) expect(read(...f)).not.toMatch(/key(down|up)['"]/);
    });
});

describe('wiring', () => {
    it('the dialog reads mod-settings and the real member history; the model is exported for the Mod inbox', () => {
        expect(mod('useModSettings.ts')).toContain('/mod-settings');
        expect(mod('useModHistory.ts')).toContain('/members/${memberId}/cases');
        expect(mod('ModerateMemberDialog.tsx')).toContain('useModSettings');
        expect(mod('ModerateMemberDialog.tsx')).toContain('reportId');
        expect(mod('ModerateMemberDialog.tsx')).toContain('caseNumber');
    });
    it('Moderation has the tab strip: Cases (default) and Reports & tools, and passes the report id to the dialog', () => {
        const tab = read('components', 'server', 'ServerModerationTab.tsx');
        expect(tab).toContain("label: 'Cases'");
        expect(tab).toContain("label: 'Reports & tools'");
        expect(tab).toContain("initialTab ?? 'cases'");
        expect(tab).toContain('reportId={action.report.id}');
        expect(tab).toContain('<CasesTab');
    });
    it('the Cases tab refreshes on the server:case window event and never polls', () => {
        const src = read('components', 'server', 'cases', 'CasesTab.tsx');
        expect(src).toContain('MOD_CASE_EVENT');
        expect(src).not.toMatch(/setInterval/);
    });
});
