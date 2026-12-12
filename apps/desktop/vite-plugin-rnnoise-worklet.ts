import type { Plugin } from 'vite'
import * as fs from 'fs'
import * as path from 'path'
import { createHash } from 'crypto'
import { build } from 'esbuild'
import { escapeNonAsciiJs } from './src/utils/asciiJsSource'

/**
 * The in-worklet RNNoise processor (src/utils/rnnoiseInWorkletSource.ts) as its OWN static file in the build.
 *
 * Why (next-ram-diet, 2026-12-10): the source is ~4.8 MB of text (the vendored WASM is inlined as base64). Built into a
 * JS chunk, the renderer kept the chunk's source text AND the composed string for the rest of the session once any call
 * had run (two 4.6 MB strings in every heap snapshot after a call), and workletModuleUrl kept a third copy as a Blob.
 * `audioWorklet.addModule(<this file's URL>)` loads it straight into the audio thread: the main thread never holds it.
 *
 * The file is composed at build time by running the SAME module (bundled with esbuild, its `?raw` imports read the way
 * the app build reads them: escapeNonAsciiJs for exactly the files cl-ascii-worklet-sources escapes), so its text is
 * identical to RNNOISE_INLINE_WORKLET_SOURCE in the app (rnnoiseWorkletAsset.test.ts checks). Dev server and tests
 * get `null` and keep the in-memory path (rnnoiseSources.ts), which also stays the fallback if the file fails to load.
 */
export const RNNOISE_WORKLET_VIRTUAL = 'virtual:rnnoise-inline-worklet-url'
const RESOLVED = '\0' + RNNOISE_WORKLET_VIRTUAL

/** Run src/utils/rnnoiseInWorkletSource.ts in Node and return RNNOISE_INLINE_WORKLET_SOURCE. */
export async function composeRnnoiseInlineWorklet(desktopDir: string, glueFile: string): Promise<string> {
  const out = await build({
    entryPoints: [path.join(desktopDir, 'src/utils/rnnoiseInWorkletSource.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    logLevel: 'silent',
    plugins: [{
      name: 'raw',
      setup(b) {
        b.onResolve({ filter: /\?raw$/ }, (args) => {
          const spec = args.path.slice(0, -'?raw'.length)
          const file = spec === '@shiguredo/rnnoise-wasm' ? glueFile : path.resolve(args.resolveDir, spec)
          return { path: file, namespace: 'raw' }
        })
        b.onLoad({ filter: /.*/, namespace: 'raw' }, (args) => ({
          contents: `export default ${JSON.stringify(escapeNonAsciiJs(fs.readFileSync(args.path, 'utf8')))}`,
          loader: 'js',
        }))
      },
    }],
  })
  const code = out.outputFiles[0].text
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  const src = mod.RNNOISE_INLINE_WORKLET_SOURCE
  if (typeof src !== 'string' || !src.includes("registerProcessor('rnnoise-inline-worklet'")) {
    throw new Error('rnnoise worklet: composed source does not register rnnoise-inline-worklet')
  }
  return src
}

export function rnnoiseWorkletPlugin(opts: { fromDir: string }): Plugin {
  let isBuild = false
  let fileName: string | null = null
  let source = ''
  return {
    name: 'cipherline-rnnoise-worklet',
    configResolved(c) { isBuild = c.command === 'build' },
    async buildStart() {
      if (!isBuild) return
      const glue = await this.resolve('@shiguredo/rnnoise-wasm', path.join(opts.fromDir, 'src/utils/rnnoiseInWorkletSource.ts'))
      if (!glue) throw new Error('rnnoise worklet: cannot resolve @shiguredo/rnnoise-wasm')
      source = await composeRnnoiseInlineWorklet(opts.fromDir, glue.id.split('?')[0])
      const hash = createHash('sha256').update(source).digest('hex').slice(0, 10)
      fileName = `assets/rnnoise-inline-worklet-${hash}.js`
    },
    resolveId(id) { return id === RNNOISE_WORKLET_VIRTUAL ? RESOLVED : null },
    load(id) {
      if (id !== RESOLVED) return null
      // Every JS chunk is emitted under assets/, so the file sits next to whichever chunk holds this line.
      if (!fileName) return 'export default null'
      return `export default new URL(${JSON.stringify('./' + path.basename(fileName))}, import.meta.url).href`
    },
    generateBundle() {
      if (fileName) this.emitFile({ type: 'asset', fileName, source })
    },
  }
}
