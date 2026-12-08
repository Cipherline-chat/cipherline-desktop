// Which renderer files the translation tooling covers.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DESKTOP_DIR = path.resolve(HERE, '../..');
export const SRC_DIR = path.join(DESKTOP_DIR, 'src');
export const I18N_DIR = path.join(SRC_DIR, 'i18n');

/**
 * Not user-visible, or not ours to translate: tests, the i18n layer itself,
 * type declarations, dev-only galleries/harnesses, and workers (no UI).
 */
const EXCLUDE = [
    /\.test\.tsx?$/, /\.spec\.tsx?$/, /\.d\.ts$/, /\/__tests__\//, /\/__mocks__\//,
    /^src\/i18n\//,
    /^src\/workers\//,
    /^src\/components\/cl\/ClKitGallery\.tsx$/,
    /^src\/components\/onboarding\/dev\//,
    /\/dev\/[^/]+\.tsx?$/,
    /^src\/audio\//,
];

export function isCovered(rel) {
    rel = rel.replace(/\\/g, '/');
    return /\.(ts|tsx)$/.test(rel) && !EXCLUDE.some(re => re.test(rel));
}

export function listSourceFiles(targets = ['src']) {
    const out = [];
    const walk = (p) => {
        const st = fs.statSync(p);
        if (st.isDirectory()) {
            for (const f of fs.readdirSync(p)) {
                if (f === 'node_modules') continue;
                walk(path.join(p, f));
            }
        } else {
            const rel = path.relative(DESKTOP_DIR, p);
            if (isCovered(rel)) out.push(p);
        }
    };
    for (const t of targets) walk(path.resolve(DESKTOP_DIR, t));
    return out.sort();
}
