import type { Plugin } from 'vite'
import * as fs from 'fs'
import * as path from 'path'
import { createRequire } from 'module'

/**
 * The TensorFlow.js WebAssembly binaries for the explicit-image blur (workers/explicitImage.worker.ts), served from
 * the INSTALLED `@tensorflow/tfjs-backend-wasm` package instead of copies committed under public/tfjs-wasm/.
 *
 * Why: the committed copies were byte-identical to the package's dist/, and a checked-in binary is something a
 * reviewer cannot read (OpenSSF Scorecard "Binary-Artifacts" flags each one). The lockfile pins the package with an
 * integrity hash, so taking the bytes from it is the same file with a verifiable origin.
 *
 * Same URL as before, so nothing else changes: the dev server answers /tfjs-wasm/<file>, and the build emits
 * dist/tfjs-wasm/<file> (electron-builder packs dist/**). Still same-origin; the worker never reaches a CDN.
 */
export const TFJS_WASM_FILES = ['tfjs-backend-wasm.wasm', 'tfjs-backend-wasm-simd.wasm', 'tfjs-backend-wasm-threaded-simd.wasm'] as const

/** dist/ of the installed @tensorflow/tfjs-backend-wasm (hoisted or nested under apps/desktop: Node resolution decides). */
export function tfjsWasmDir(fromDir: string): string {
  const req = createRequire(path.join(fromDir, 'package.json'))
  return path.join(path.dirname(req.resolve('@tensorflow/tfjs-backend-wasm/package.json')), 'dist')
}

export function tfjsWasmPlugin(opts: { fromDir: string }): Plugin {
  // Resolved lazily: a config that never serves or builds (vitest loading it) must not fail on a missing package.
  let dir: string | null = null
  const source = (): string => (dir ??= tfjsWasmDir(opts.fromDir))
  const known = new Set<string>(TFJS_WASM_FILES)
  return {
    name: 'cipherline-tfjs-wasm',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/tfjs-wasm\/([^/?#]+)(?:[?#].*)?$/.exec(req.url ?? '')
        if (!m || !known.has(m[1])) return next()
        let body: Buffer
        try { body = fs.readFileSync(path.join(source(), m[1])) } catch (e) { return next(e as Error) }
        res.setHeader('Content-Type', 'application/wasm')
        res.setHeader('Content-Length', String(body.length))
        res.end(body)
      })
    },
    generateBundle() {
      // A missing file fails the build: shipping the app without its blur backend must not be silent.
      for (const f of TFJS_WASM_FILES) {
        this.emitFile({ type: 'asset', fileName: `tfjs-wasm/${f}`, source: fs.readFileSync(path.join(source(), f)) })
      }
    },
  }
}
