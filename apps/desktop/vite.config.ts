import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import * as path from 'path'
import * as fs from 'fs'
import { execFileSync } from 'child_process'
import { fileURLToPath } from 'url'
import { escapeNonAsciiJs, escapeRegexLiterals } from './src/utils/asciiJsSource'
import { whatsNewPlugin } from './vite-plugin-whats-new'
import { tfjsWasmPlugin } from './vite-plugin-tfjs-wasm'
import { rnnoiseWorkletPlugin } from './vite-plugin-rnnoise-worklet'
import { fillBootHtml } from './src/theme/bootHtml'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Read the desktop package.json once at config time so the renderer can stamp
// every outbound request with `X-Cipherline-Version: <pkg.version>`. Keeping
// the single source of truth in package.json means `npm version patch` is
// enough to bump both the installer name and the header — no code edits.
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'))

// Cipherline Next builds this same renderer but has its own release version (the
// phones', apps/desktop-host/VERSION). Its CI sets CL_APP_VERSION so the screens show,
// and the API receives, Next's version rather than Electron's. Unset = Electron = pkg.
const appVersion = (() => {
  const v = process.env.CL_APP_VERSION?.trim()
  if (!v) return pkg.version as string
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw new Error(`CL_APP_VERSION must be MAJOR.MINOR.PATCH, got "${v}"`)
  return v
})()

// What the screens call this build. Electron's staging version already carries its build
// number (x.y.z-staging.N); Next's version must stay MAJOR.MINOR.PATCH for the API, so its
// CI passes the numbered one (x.y.z-N) separately for test builds. Display only.
const buildLabel = (() => {
  const v = process.env.CL_APP_BUILD_LABEL?.trim()
  if (!v) return appVersion
  if (!/^\d+\.\d+\.\d+(-\d+)?$/.test(v)) throw new Error(`CL_APP_BUILD_LABEL must be MAJOR.MINOR.PATCH[-BUILD], got "${v}"`)
  return v
})()

// ── Which source tree is this build actually running? ───────────────────────
// This repo runs many concurrent sessions, each in its own git worktree, but
// the Tier-1 dev stack is a Docker singleton: `desktop-vite` bind-mounts
// whichever checkout last ran `claim-dev-env.sh` (see CLAUDE.md, "Concurrent
// sessions & worktrees"). So the app can happily serve a DIFFERENT worktree's
// code than the one you're editing, with nothing in the UI to say so. That has
// already burned a full debugging session: real-looking bug reports that were
// all just "the stack is serving someone else's older branch."
//
// Stamping the commit the bundle was built from makes that self-diagnosing —
// the SHA in Settings → Advanced either matches your worktree's HEAD or it
// doesn't. Resolved from the config file's own directory so it reports the tree
// Vite is actually reading, not the CWD the process happened to start in.
//
// Never fatal: a source tarball, a Docker build without .git, or no git binary
// all just yield 'unknown'. `-dirty` marks uncommitted edits, which in dev is
// the normal state and is itself useful (it says the running code isn't any
// commit at all).
function gitDescribe(): string {
  const run = (...args: string[]) =>
    execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    const sha = run('rev-parse', '--short', 'HEAD')
    if (!sha) return 'unknown'
    // Untracked files don't count — only tracked modifications mean the build
    // differs from the commit it claims.
    const dirty = run('status', '--porcelain', '--untracked-files=no') !== ''
    return dirty ? `${sha}-dirty` : sha
  } catch {
    return 'unknown'
  }
}

const gitCommit = process.env.CIPHERLINE_BUILD_COMMIT?.trim() || gitDescribe()

// ── Worklet kernels as one-byte strings ─────────────────────────────────────
// The AudioWorklet kernels are imported as `?raw` TEXT and concatenated into
// worklet sources the renderer keeps for the whole session (the RNNoise one is
// ~4.8 MB and is prefetched shortly after boot). The vendored RNNoise glue has
// Japanese doc comments, and one non-Latin-1 character makes V8 store the whole
// string two bytes per character: 9.2 MB instead of 4.8 MB, measured. This
// serves those raw imports with every non-ASCII character escaped — see
// escapeNonAsciiJs for why that is behaviour-preserving for JS source. Scoped
// to the worklet kernels on purpose: escaping any OTHER `?raw` text would
// change its value.
const ASCII_RAW_JS = /(?:[\\/]src[\\/]audio[\\/][^\\/]+\.js|[\\/]@shiguredo[\\/]rnnoise-wasm[\\/]dist[\\/]rnnoise\.js)\?raw$/
function asciiWorkletSources(): Plugin {
  return {
    name: 'cl-ascii-worklet-sources',
    enforce: 'pre',
    async load(id) {
      if (!ASCII_RAW_JS.test(id)) return null
      const file = id.slice(0, -'?raw'.length)
      this.addWatchFile(file)
      const text = escapeNonAsciiJs(await fs.promises.readFile(file, 'utf8'))
      return `export default ${JSON.stringify(text)}`
    },
    // esbuild's ascii charset cannot escape inside a regex literal, so a
    // non-Latin-1 character there (an en dash in a character class, say)
    // still makes Blink hold that whole chunk two bytes per character. By
    // 2026-12-10 eleven such regexes had crept back in and the 5.9 MB entry
    // chunk was held at 11.8 MB (renderer heap snapshot, next-ram-diet), so
    // the regex literals are now escaped here instead of asking every author
    // to remember: `\uXXXX` is the same code unit inside a regex, in every
    // mode (escapeNonAsciiJs). Anything still not Latin-1 is reported.
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue
        if (/[\u0100-\uffff]/.test(chunk.code)) chunk.code = escapeRegexLiterals(chunk.code, this.parse(chunk.code))
        const at = chunk.code.search(/[\u0100-\uffff]/)
        if (at !== -1) {
          this.warn(`${chunk.fileName} is not Latin-1 (held 2 bytes/char by the renderer): ...${chunk.code.slice(Math.max(0, at - 40), at + 10)}...`)
        }
      }
    },
  }
}

// ── V8 compile hints for the start-up chunks (dashboard-split, 2026-12-18) ───
// A signed-in launch calls most functions of the entry chunk and the Dashboard
// chunk in its first build, and V8 compiled each one lazily on its first call,
// on the main thread, inside that build: ~1.4 s of parse/compile at 4x CPU,
// about 40 % of the wait between the painted Home copy and the live app (trace,
// harness/home-boot-bench.mjs). `//# allFunctionsCalledOnLoad` as the FIRST
// line asks V8 (Chromium 136+: Electron 43 and WebView2) to compile the whole
// file eagerly when the script loads, off the main thread where it can, and the
// compiled code goes into the code cache for the next launch. Measured at 4x
// (A/B, same box): live Home 5.4-5.9 s -> 4.2-4.4 s, JS heap +7.7 MB (the
// bytecode of functions not run yet). Only these two chunks: hinting the
// smaller shared chunks as well bought nothing measurable, and the rarely used
// chunks must stay lazy. Other engines ignore the comment.
const COMPILE_HINT = '//# allFunctionsCalledOnLoad'
const COMPILE_HINT_CHUNKS = new Set(['Dashboard'])
function compileHints(): Plugin {
  return {
    name: 'cl-compile-hints',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== 'chunk' || !(chunk.isEntry || COMPILE_HINT_CHUNKS.has(chunk.name))) continue
          if (!chunk.code.startsWith(COMPILE_HINT)) chunk.code = `${COMPILE_HINT}\n${chunk.code}`
        }
      },
    },
  }
}

// index.html's instant-first-paint backdrop takes its colours from the theme
// data (src/theme/themes.ts `boot.gradient`) instead of literal hex. Runs
// before Vite's own %ENV% substitution, in the dev server and the build.
function themeBootHtml(): Plugin {
  return {
    name: 'cl-theme-boot-html',
    transformIndexHtml: { order: 'pre', handler: (html) => fillBootHtml(html) },
  }
}

// https://vite.dev/config/
export default defineConfig({
  // tfjsWasmPlugin: the blur's .wasm binaries come from the installed package, not from committed copies.
  plugins: [themeBootHtml(), asciiWorkletSources(), whatsNewPlugin(), tfjsWasmPlugin({ fromDir: __dirname }), rnnoiseWorkletPlugin({ fromDir: __dirname }), compileHints(), react()],
  // Emit pure-ASCII JavaScript (esbuild's own default; Vite overrides it to
  // utf8). Blink keeps every loaded script's source text alive for lazy
  // compilation, and stores it two bytes per character as soon as it contains
  // ONE non-Latin-1 character — the entry chunk's em dashes and curly quotes
  // were enough to hold its 2.4 MB of source at 4.8 MB. With `\uXXXX` escapes
  // the strings mean exactly the same thing at runtime; only the source text
  // changes, and it is held at half the size. Measured in the renderer's
  // ExternalStringData (see the claude/ram-diet commit message).
  esbuild: { charset: 'ascii' },
  base: './', // important for electron build paths
  build: {
    sourcemap: false, // never ship source maps in the production bundle
    rollupOptions: {
      output: {
        manualChunks(id) {
          // LiveKit — large WebRTC stack, only needed once a call starts
          if (id.includes('node_modules/livekit-client') ||
              id.includes('node_modules/@livekit/')) return 'livekit';
          // Stripe — only needed on the billing tab
          if (id.includes('node_modules/@stripe/')) return 'stripe';
          // Framer Motion — animation library, defer after first paint
          if (id.includes('node_modules/framer-motion')) return 'framer';
          // Emoji picker + data — only shown when picker opens
          if (id.includes('node_modules/emoji-mart') ||
              id.includes('node_modules/@emoji-mart/')) return 'emoji';
          // DnD kit — drag-and-drop, not critical path
          if (id.includes('node_modules/@dnd-kit/')) return 'dnd';
        },
      },
    },
  },
  define: {
    // Exposed to the renderer as `import.meta.env.VITE_APP_VERSION`.
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
    'import.meta.env.VITE_BUILD_LABEL': JSON.stringify(buildLabel),
    // …and the commit it was built from, as `VITE_BUILD_COMMIT`. See
    // gitDescribe() above for why this exists.
    'import.meta.env.VITE_BUILD_COMMIT': JSON.stringify(gitCommit),
  },
  server: {
    host: '0.0.0.0',
    port: 5174,
    strictPort: true,
    allowedHosts: [
      'cipherline.chat',
      'api.cipherline.chat',
      'media.cipherline.chat',
      'rtc.cipherline.chat',
      'admin.cipherline.chat',
      'localhost',
      '127.0.0.1',
    ],
    // Allow Vite's file watcher to reach out of apps/desktop into the
    // monorepo's packages/ directory so shared-package edits hot-reload.
    fs: {
      allow: [path.resolve(__dirname, '..', '..')],
    },
  },
  resolve: {
    alias: {
      // Use the self-contained browser bundle — no Node.js APIs required.
      'mammoth': 'mammoth/mammoth.browser.min.js',
      // ExcelJS browser build — strips Node.js fs/stream dependencies.
      'exceljs': 'exceljs/dist/exceljs.min.js',
      // Workspace package — resolve the TypeScript source directly so Vite
      // handles type stripping + HMR. Avoids any dependency on symlinked
      // node_modules entries, which can be brittle inside Docker volumes.
      '@cipherline/shared': path.resolve(__dirname, '..', '..', 'packages', 'shared', 'index.ts'),
    },
  },
})
