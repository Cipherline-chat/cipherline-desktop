/**
 * Every user-visible string goes through t()/tx() (docs/i18n.md). This runs the
 * same collector as the codemod over the whole renderer: any string it would
 * still wrap is a hardcoded one. Fix: `node scripts/i18n/wrap.mjs <file>` (and
 * `node scripts/i18n/consts.mjs` for a module-level constant), or mark a
 * deliberate exception with an `// i18n-ignore` comment on the line above.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain .mjs tooling, no type declarations
import { collectEdits } from '../../scripts/i18n/wrap-lib.mjs';
// @ts-expect-error -- plain .mjs tooling, no type declarations
import { listSourceFiles, DESKTOP_DIR } from '../../scripts/i18n/files.mjs';

const parse = (name: string, src: string) =>
    ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

type Edit = { line: number; why: string; text: string };

describe('no hardcoded user-visible strings', () => {
    it('the collector catches a hardcoded string (positive control)', () => {
        const src = `export const A = () => <button title="Close the window" onClick={() => setError('Something broke')}>Save changes</button>;`;
        const { edits } = collectEdits(parse('x.tsx', src)) as { edits: Edit[] };
        const whys = edits.map(e => e.why).sort();
        expect(whys).toEqual(['attr:title', 'call:setError', 'jsx-text']);
        const fixed = `import { t } from './i18n';\nexport const A = () => <button title={t('Close the window')} onClick={() => setError(t('Something broke'))}>{t('Save changes')}</button>;`;
        expect((collectEdits(parse('y.tsx', fixed)) as { edits: Edit[] }).edits).toEqual([]);
    });

    it('the renderer has none', () => {
        const offenders: string[] = [];
        for (const file of listSourceFiles(['src']) as string[]) {
            const src = fs.readFileSync(file, 'utf8');
            const { edits } = collectEdits(parse(file, src)) as { edits: Edit[] };
            for (const e of edits) offenders.push(`${path.relative(DESKTOP_DIR, file)}:${e.line} [${e.why}] → ${e.text.slice(0, 120)}`);
        }
        expect(offenders, `hardcoded strings — run node scripts/i18n/wrap.mjs:\n${offenders.join('\n')}`).toEqual([]);
    }, 120_000);
});
