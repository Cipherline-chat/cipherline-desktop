/**
 * The automatic checks an upload's files must pass (docs/plans/apps-store.md section 2.4 step 2), in one place so that
 * `cipherline-app validate` refuses what the server would. `fail` stops the upload from being shared; `warn` passes but
 * is shown to the staff reviewer. Tripwires for careless abuse, NOT a security boundary: the sandbox is.
 */
import { BUNDLE_EXTENSIONS } from './release';

export type ScanSeverity = 'fail' | 'warn';
export interface ScanFinding { code: string; severity: ScanSeverity; message: string }

const TEXT_EXT = new Set(['html', 'js', 'mjs', 'css', 'svg', 'json']);
const MEDIA_EXT = new Set<string>(BUNDLE_EXTENSIONS.filter((e) => !TEXT_EXT.has(e) && !['wasm', 'obj', 'mtl', 'txt', 'csv', 'xml', 'atlas', 'fnt', 'glsl', 'wgsl', 'gltf'].includes(e)));
export const SCAN_BYTES_MAX = 4 * 1024 * 1024;

interface Rule { code: string; re: RegExp; message: string; severity?: ScanSeverity; only?: string[]; onDeviceOnly?: boolean; min?: number }

/** `fetch("gem.glb")`: a file of the app's own bundle, named in full. The frame's policy allows it, so it is not a network call. */
const OWN_FILE_FETCH = /\bfetch\s*\(\s*(["'`])(?![\/]{2})(?![A-Za-z][A-Za-z0-9+.-]*:)[^"'`\\$\s?#]+\.[A-Za-z0-9]{1,6}\1\s*\)/g;

const CODE_RULES: Rule[] = [
  { code: 'eval', re: /\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(\s*['"`]|\bset(?:Timeout|Interval)\s*\(\s*['"`]/g, message: 'builds code from text (eval, new Function, string timers)', only: ['js', 'mjs', 'html'] },
  { code: 'network', re: /\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b|\bRTCPeerConnection\b|\bWebTransport\b/g, message: 'uses a network API, but this app is on-device only', only: ['js', 'mjs', 'html'], onDeviceOnly: true },
  { code: 'dynamic-import-remote', re: /\bimport\s*\(\s*['"`]https?:/g, message: 'loads code from another site', only: ['js', 'mjs', 'html'] },
  { code: 'remote-resource', re: /\b(?:src|href|action|data)\s*=\s*["']\s*(?:https?:)?\/\//gi, message: 'points at another site', only: ['html', 'svg'], onDeviceOnly: true },
  { code: 'remote-css', re: /@import\s+(?:url\()?\s*["']?(?:https?:)?\/\/|url\(\s*["']?(?:https?:)?\/\//gi, message: 'CSS loads something from another site', only: ['css', 'html', 'svg'], onDeviceOnly: true },
  { code: 'password-field', re: /<input[^>]+type\s*=\s*["']?password|autocomplete\s*=\s*["']?(?:current-password|new-password|cc-[a-z-]+|one-time-code)/gi, message: 'asks for a password or card detail', only: ['html', 'js', 'mjs'] },
  { code: 'svg-script', re: /<script\b|\son[a-z]+\s*=|<foreignObject\b/gi, message: 'SVG contains script or foreignObject', only: ['svg'] },
  { code: 'top-navigation', re: /\b(?:window\.)?top\.location|\bwindow\.open\s*\(|\blocation\.(?:href|replace|assign)\s*=/g, message: 'tries to open or navigate away', severity: 'warn', only: ['js', 'mjs', 'html'] },
  { code: 'obfuscated-hex', re: /\\x[0-9a-fA-F]{2}/g, min: 60, message: 'looks obfuscated (many \\x escapes)', only: ['js', 'mjs', 'html'] },
  { code: 'obfuscated-names', re: /\b_0x[0-9a-f]{4,6}\b/g, min: 20, message: 'looks obfuscated (_0x names)', only: ['js', 'mjs', 'html'] },
  { code: 'obfuscated-chars', re: /String\.fromCharCode/g, min: 20, message: 'looks obfuscated (many fromCharCode calls)', only: ['js', 'mjs', 'html'] },
  { code: 'decode-and-run', re: /\batob\s*\([^)]*\)[\s\S]{0,80}\b(?:eval|Function)\b/g, message: 'decodes text and runs it', only: ['js', 'mjs', 'html'] },
];

const extOf = (p: string) => (p.includes('.') ? p.slice(p.lastIndexOf('.') + 1).toLowerCase() : '');
/** Whether the file's text is read at all; for the others only the first bytes are looked at. */
export const isScannedAsText = (path: string): boolean => TEXT_EXT.has(extOf(path));

/**
 * One file of a bundle. `text` is the whole file decoded for a text file, and for any other the first 512 bytes (latin1).
 * `bytes` is the file's size.
 */
export function scanBundleFile(path: string, text: string, bytes: number, kind: 'on_device' | 'connected'): ScanFinding[] {
    const found: ScanFinding[] = [];
    const add = (code: string, severity: ScanSeverity, message: string) => found.push({ code, severity, message });
    const e = extOf(path);
    if (e === 'wasm') { add('wasm', 'warn', 'WebAssembly cannot be scanned; staff must look at the source'); return found; }
    if (!TEXT_EXT.has(e)) {
        // A picture or font that is really a script.
        if (/<script|<html|<\?php|^\s*(?:import|export|function|var|const)\s/i.test(text.slice(0, 512)) && MEDIA_EXT.has(e)) add('disguised-file', 'fail', 'looks like code but is named as media');
        return found;
    }
    if (bytes > SCAN_BYTES_MAX) { add('too-big-to-scan', 'fail', 'text file too large to scan'); return found; }
    for (const r of CODE_RULES) {
        if (r.only && !r.only.includes(e)) continue;
        if (r.onDeviceOnly && kind !== 'on_device') continue;
        const hits = (r.code === 'network' ? text.replace(OWN_FILE_FETCH, ' ') : text).match(r.re)?.length ?? 0;
        if (hits > 0 && hits >= (r.min ?? 1)) add(r.code, r.severity ?? 'fail', `${r.message} (${hits}x)`);
    }
    return found;
}
