/**
 * Everything a person reads is American English (color, favorite, canceled).
 * This walks the string literals and JSX text of the renderer, the Electron main
 * process and @cipherline/shared and fails on the common British spellings.
 * Comments, identifiers, one-word values ('cancelled', 'colour') and log lines
 * are not read by people and are not checked. The same guard for the bundled
 * apps: packages/miniapps-sdk/test/spelling.test.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const BRITISH = /\b(?:favour\w*|colour\w*|centre[ds]?|centring|behaviour\w*|neighbour\w*|honour\w*|flavour\w*|harbour\w*|(?:organ|recogn|custom|personal|initial|author|synchron|summar)is(?:e|es|ed|ing|ation|ations|able)|cancell(?:ed|ing)|labell(?:ed|ing)(?!by)|travell(?:ed|ing)|licences?|catalogues?|grey|theatre|cosy|maths)\b/i;

/** `file` is a path suffix; `text` must be part of the string. Add one only for text no person reads, and say why. */
const ALLOWED: { file: string; text: RegExp; why: string }[] = [
    { file: 'settingsSearch.ts', text: /^colour roles$/, why: 'search keyword: finds the page for people who type it the British way' },
    { file: 'settingsSearchIndex.ts', text: /^(ring colour|colour scheme|own colours|accent colour|colours|colour blind)$/, why: 'search keywords, as above' },
    { file: 'loadingScreen.worker.ts', text: /gl_|uniform|vec[234]/, why: 'shader source' },
    { file: 'dots/engine.ts', text: /gl_|uniform|vec[234]/, why: 'shader source' },
    { file: 'update-applying.ts', text: /-webkit-app-region/, why: 'a CSS comment inside the page source' },
    { file: 'storage-shell-page.ts', text: /v\.cancelling/, why: 'a field name inside the page script' },
    { file: 'shared/billing.ts', text: /^Cancelling stops future charges/, why: 'the renewal disclosure: hashed and versioned with recorded consents; change it with the next RENEWAL_DISCLOSURE_VERSION bump' },
    { file: 'card-style.ts', text: /aliceblue/, why: 'CSS color names, which include "grey"' },
];

/** One token is a value, a key or an id; a single capitalized word is a label. */
const isValue = (s: string) => /^[\w.:\-/#]*$/.test(s) && !/^[A-Z][a-z]+[.…]?$/.test(s);
const LOG_CALL = /^(console\.|this\.logger\.|logger\.|log\.|diag\w*\.record|trail\??\.record)/;

export function britishIn(file: string, source: string): { line: number; text: string }[] {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const found: { line: number; text: string }[] = [];
    const logged = (node: ts.Node) => {
        for (let p: ts.Node | undefined = node.parent; p && !ts.isStatement(p); p = p.parent) {
            if (ts.isCallExpression(p) && LOG_CALL.test(p.expression.getText(sf))) return true;
        }
        return false;
    };
    const visit = (n: ts.Node) => {
        const literal = ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n);
        if ((literal || ts.isJsxText(n)) && !ts.isImportDeclaration(n.parent) && !ts.isLiteralTypeNode(n.parent)) {
            const text = (n as ts.LiteralLikeNode).text.replace(/\s+/g, ' ').trim();
            const allowed = ALLOWED.some(a => file.endsWith(a.file) && a.text.test(text));
            if (BRITISH.test(text) && !allowed && (ts.isJsxText(n) || (!isValue(text) && !logged(n)))) {
                found.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, text: text.slice(0, 120) });
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return found;
}

const REPO = path.resolve(__dirname, '../../../..');
const ROOTS = ['apps/desktop/src', 'apps/desktop/electron', 'packages/shared'];
const SKIP_DIR = /^(node_modules|dist|__tests__|__fixtures__|testing)$/;
function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) return SKIP_DIR.test(e.name) ? [] : sources(p);
        return /\.(ts|tsx)$/.test(e.name) && !/\.(test|spec|bench|d)\.tsx?$|\.data\.ts$/.test(e.name) ? [p] : [];
    });
}

describe('American English', () => {
    it('catches British spellings in text, not in values or comments', () => {
        const src = `// a colour\nconst s = 'cancelled';\nexport const A = () => <b title="Pick a colour">Favourites</b>;\nconsole.log('cancelled by the user');`;
        expect(britishIn('x.tsx', src).map(f => f.text)).toEqual(['Pick a colour', 'Favourites']);
    });

    it('the app and shared have none', () => {
        const offenders = ROOTS.flatMap(root => sources(path.join(REPO, root))).flatMap(file => {
            const source = fs.readFileSync(file, 'utf8');
            if (!BRITISH.test(source)) return [];
            return britishIn(file, source).map(f => `${path.relative(REPO, file)}:${f.line} ${f.text}`);
        });
        expect(offenders, `British spelling in text people read (write color, favorite, canceled):\n${offenders.join('\n')}`).toEqual([]);
    }, 120_000);
});
