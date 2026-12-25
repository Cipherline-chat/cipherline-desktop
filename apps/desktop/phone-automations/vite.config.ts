/**
 * The phones' automations page: one self-contained folder (index.html, app.js, app.css, fonts, one catalog per language), made from the
 * computer's own editor. No dev server: `node build.mjs`. It must work from the app's own files, so it is ONE classic script (module
 * scripts do not load from file pages) and its CSP allows no network at all.
 */
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import type { AtRule, Plugin as PostcssPlugin, Root, Rule } from 'postcss';
import loadTailwindConfig from 'tailwindcss/loadConfig.js';
import { pruneCss, wordsOf } from './pruneCss';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, '..');
const src = path.join(desktop, 'src');
// Loaded by Tailwind's own loader: it imports the theme data, which must not be bundled into this config file.
const tailwindConfig = loadTailwindConfig(path.join(desktop, 'tailwind.config.js'));

export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; "
    + "media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'";

/** Modules of the computer that a phone page must not have: each is swapped for a small one with the same exports. */
const SWAPS: Record<string, string> = {
    [path.join(src, 'constants.ts')]: path.join(here, 'src/stubs/constants.ts'),
    [path.join(src, 'contexts/ToastContext.tsx')]: path.join(here, 'src/stubs/ToastContext.tsx'),
    [path.join(src, 'utils/serverTemplatesIo.ts')]: path.join(here, 'src/stubs/serverTemplatesIo.ts'),
    [path.join(src, 'utils/secureLocalStore.ts')]: path.join(here, 'src/stubs/secureLocalStore.ts'),
    // In the kit's barrel file, so it comes along (with its two web workers); nothing in an automation crops a picture.
    [path.join(src, 'components/cl/ClImageCropper.tsx')]: path.join(here, 'src/stubs/ClImageCropper.ts'),
    // Seals a scheduled message (attachments, franking); this page only lists them.
    [path.join(src, 'utils/channelSeal.ts')]: path.join(here, 'src/stubs/channelSeal.ts'),
};

function swapModules(): Plugin {
    return {
        name: 'cl-phone-swap',
        enforce: 'pre',
        async resolveId(source, importer, options) {
            if (!importer) return null;
            const found = await this.resolve(source, importer, { ...options, skipSelf: true });
            return found ? SWAPS[found.id.split('?')[0]] ?? null : null;
        },
    };
}

/**
 * iOS below 17.4 does not know `@scope`, and the kit's rules all sit inside `@scope (.cl-kit)`: there they would simply vanish.
 * Rewritten to ordinary selectors with the same weight (`:where` adds none).
 */
function flattenScope(): PostcssPlugin {
    const PSEUDO_ELEMENT = /(::[-a-z]+(\([^)]*\))?(:[-a-z]+)*|:(before|after|first-line|first-letter))$/i;
    const inScope = (selector: string, scope: string): string => {
        if (selector.includes(':scope')) return selector.replace(/:scope/g, scope);
        const pseudo = PSEUDO_ELEMENT.exec(selector)?.[0] ?? '';
        let head = selector.slice(0, selector.length - pseudo.length);
        if (!head || /[\s>+~]$/.test(head)) head += '*';
        return `${head}:where(${scope}, ${scope} *)${pseudo}`;
    };
    return {
        postcssPlugin: 'cl-phone-flatten-scope',
        Once(root: Root) {
            root.walkAtRules('scope', (at: AtRule) => {
                const scope = /^\(\s*(\.[\w-]+)\s*\)$/.exec(at.params)?.[1];
                if (!scope) throw at.error(`unsupported @scope (${at.params})`);
                at.walkRules((rule: Rule) => {
                    const parent = rule.parent as AtRule | Rule | undefined;
                    if (parent?.type === 'rule' || (parent?.type === 'atrule' && /keyframes$/i.test(parent.name))) return;
                    rule.selectors = rule.selectors.map(s => inScope(s, scope));
                });
                at.replaceWith(at.nodes ?? []);
            });
        },
    };
}

/** The builder shows no code: the monospace faces would be a third of the fonts for nothing (it falls back to the phone's own). */
const dropMonoFaces: PostcssPlugin = {
    postcssPlugin: 'cl-phone-no-mono',
    // `Once`, listed first: Vite's own `url()` step would otherwise emit the font files before the rules are gone.
    Once(root: Root) {
        root.walkAtRules('font-face', (rule: AtRule) => {
            if (rule.nodes?.some(n => n.type === 'decl' && n.prop === 'font-family' && /JetBrains/.test(n.value))) rule.remove();
        });
    },
};

/** index.html, plus a catalog per language holding only the messages this page's modules use. */
function phonePage(): Plugin {
    return {
        name: 'cl-phone-page',
        // After Vite has added the stylesheet to the bundle.
        enforce: 'post',
        async generateBundle(_options, bundle) {
            const used: string[] = [];
            const sources: string[] = [];
            for (const out of Object.values(bundle)) {
                if (out.type !== 'chunk') continue;
                for (const id of Object.keys(out.modules)) {
                    const file = id.split('?')[0];
                    if (/\.tsx?$/.test(file) && !file.includes('node_modules') && fs.existsSync(file)) used.push(file);
                    // Our own code only: libraries name none of these classes, and their words would keep everything.
                    if (!id.includes('node_modules') && !id.includes('.css')) sources.push(this.getModuleInfo(id)?.code ?? '');
                }
            }
            const css = bundle['app.css'];
            if (!css || css.type !== 'asset') this.error('app.css is missing');
            else css.source = pruneCss(String(css.source), wordsOf(sources));
            const read = (file: string) => JSON.parse(fs.readFileSync(path.join(src, 'i18n', file), 'utf8'));
            // Read from the bundled files themselves (the computer's own extractor): messages.json names at most four files per
            // message, so choosing by its list would drop common words ("Cancel") from every other language.
            const extractor = await import(pathToFileURL(path.join(desktop, 'scripts/i18n/catalog-lib.mjs')).href) as {
                collectMessages: (files: string[], root: string) => { messages: Map<string, unknown> };
            };
            const wanted = [...extractor.collectMessages(used, desktop).messages.keys()];
            for (const file of fs.readdirSync(path.join(src, 'i18n/locales')).filter(f => f.endsWith('.json'))) {
                const all = read(`locales/${file}`) as Record<string, string>;
                const some: Record<string, string> = {};
                for (const key of wanted) if (all[key] !== undefined) some[key] = all[key];
                const json = JSON.stringify(some).replace(/[\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16)}`);
                this.emitFile({ type: 'asset', fileName: `locales/${file.replace(/\.json$/, '')}.js`, source: `window.__clCatalog=${json};\n` });
            }
            this.emitFile({
                type: 'asset',
                fileName: 'index.html',
                source: [
                    '<!doctype html>',
                    '<html lang="en" data-theme="dark" data-scheme="dark">',
                    '<head>',
                    '<meta charset="utf-8">',
                    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
                    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">',
                    '<meta name="referrer" content="no-referrer">',
                    '<meta name="format-detection" content="telephone=no, email=no, address=no">',
                    '<title>Automations</title>',
                    '<link rel="stylesheet" href="./app.css">',
                    '</head>',
                    '<body>',
                    '<div id="root"></div>',
                    '<script src="./app.js"></script>',
                    '</body>',
                    '</html>',
                    '',
                ].join('\n'),
            });
        },
    };
}

export default defineConfig({
    root: here,
    base: './',
    publicDir: false,
    plugins: [swapModules(), react(), phonePage()],
    resolve: { alias: { '@cipherline/shared': path.resolve(desktop, '../../packages/shared/index.ts') } },
    css: {
        postcss: {
            plugins: [
                dropMonoFaces,
                flattenScope(),
                // Only the utility classes this page's own files use; the computer's builds its whole app's.
                tailwindcss({
                    ...tailwindConfig,
                    content: [
                        'src/components/cl/*.tsx',
                        'src/components/dialog/*.tsx',
                        'src/components/primitives/UnsavedChangesDialog.tsx',
                        'src/components/server/community/automationBuilder/*.tsx',
                        'src/components/server/community/communityParts.tsx',
                        'src/miniapps/automations/*.tsx',
                        'phone-automations/src/**/*.tsx',
                    ].map(g => path.join(desktop, g)),
                }),
                autoprefixer(),
            ],
        },
    },
    build: {
        outDir: process.env.CL_PHONE_OUT || path.join(here, 'dist'),
        emptyOutDir: true,
        // Android: an up-to-date system web view. iOS: 16, the app's oldest.
        target: ['chrome100', 'safari16'],
        cssTarget: ['chrome100', 'safari16'],
        cssCodeSplit: false,
        assetsInlineLimit: 0,
        modulePreload: false,
        reportCompressedSize: false,
        chunkSizeWarningLimit: 2000,
        rollupOptions: {
            input: path.join(here, 'src/main.tsx'),
            // The shared package is a pure library behind one barrel file: without this, everything in it is carried along.
            treeshake: { moduleSideEffects: id => !id.includes('/packages/shared/') },
            output: {
                format: 'iife',
                inlineDynamicImports: true,
                entryFileNames: 'app.js',
                assetFileNames: info => (info.names?.some(n => n.endsWith('.css')) ? 'app.css' : 'assets/[name][extname]'),
            },
        },
    },
});
