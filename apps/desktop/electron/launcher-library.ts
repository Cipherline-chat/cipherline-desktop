/**
 * Launcher library discovery: which games are INSTALLED through a store launcher other than Steam.
 *
 * Owner ask 2026-11-28: "he uses Epic Games Launcher … can we make it so Epic, Origin, Uplay and all those are detected
 * too?" The Steam layer (game-detector.ts) reads libraryfolders.vdf + appmanifests; this module is its sibling for
 *
 *   Epic Games Launcher   ProgramData\Epic\EpicGamesLauncher\Data\Manifests\*.item (JSON)         (Windows + macOS)
 *   EA app / Origin       Origin LocalContent\<game>\*.mfst, and <install>\__Installer\installerdata.xml
 *   Ubisoft Connect       the launcher's games folder(s) (default + `game_installation_path` in its settings.yml)
 *   GOG Galaxy            <install>\goggame-<id>.info (JSON)
 *   Riot Client           ProgramData\Riot Games\Metadata\<product>\*.product_settings.yaml
 *   Battle.net            known product folders
 *   Xbox / Game Pass      <drive>\XboxGames\<title>\Content\MicrosoftGame.config
 *   Amazon Games, itch.io, Rockstar Games Launcher   their library folders
 *
 * FILES ONLY. The registry would be the natural source for Ubisoft / GOG / Rockstar, but this app deliberately starts no
 * reg.exe / PowerShell / tasklist (behavioural security engines read those as malware; see win-sys.ts). Everything here
 * is plain file reads through an injected `LibFs`, so it is testable with an in-memory tree and adds no native code.
 *
 * Output is only "game name + install folder + (optionally) the exact exe names"; game-detector.ts turns that into an
 * exe → name map using the same helper/launcher exclusions and ambiguity rule as the Steam layer. Nothing here logs a
 * path or leaves the device. No electron import and no src/ import (the electron rootDir rule).
 */

import { join } from 'path';

export interface LibDirEntry { name: string; isFile(): boolean; isDirectory(): boolean }
export interface LibFs {
    readFile(path: string): Promise<string>;
    readdir(path: string): Promise<LibDirEntry[]>;
    /** mtime in ms, or null when the path is absent. */
    mtime(path: string): Promise<number | null>;
}

export interface LibCtx {
    platform: NodeJS.Platform;
    env: NodeJS.ProcessEnv;
    home: string;
    /** Drive roots that exist (`C:\`, `D:\` …). Windows only; unused elsewhere. */
    drives: string[];
}

export interface LauncherGame {
    launcher: 'epic' | 'ea' | 'ubisoft' | 'gog' | 'riot' | 'battlenet' | 'xbox' | 'amazon' | 'itch' | 'rockstar';
    name: string;
    dir: string;
    /** Executable names (lowercase, no `.exe`) the launcher itself says start the game. Still run through the helper filter. */
    exes: string[];
}

/** Safety caps: a hostile or absurd library must not turn one scan into unbounded work. */
export const MAX_GAMES_PER_LAUNCHER = 400;
const MAX_FILE_CHARS = 512 * 1024;
const MAX_NAME_CHARS = 80;

// ───────────────────────────── small pure helpers ─────────────────────────────

function decodeXml(s: string): string {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

/** A display name safe to show: no control characters, trimmed, bounded; null when nothing usable is left. */
export function cleanGameName(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    // eslint-disable-next-line no-control-regex
    const s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_CHARS);
    return s.length >= 2 ? s : null;
}

/** `Foo.exe` / `C:\x\Foo.exe` / `[HKLM\..]Foo.exe` / `bin/Foo` → `foo`; null if it does not name an exe. */
export function exeKey(raw: unknown, win: boolean): string | null {
    if (typeof raw !== 'string') return null;
    const leaf = raw.split(/[\\/\]]/).pop()?.trim().toLowerCase() ?? '';
    if (!leaf) return null;
    if (win) return leaf.endsWith('.exe') && leaf.length > 4 ? leaf.slice(0, -4) : null;
    return /^[a-z0-9._ -]{1,64}$/.test(leaf) ? leaf : null;
}

const SYSTEM_TOPLEVEL = new Set(['windows', 'program files', 'program files (x86)', 'programdata', 'system volume information', '$recycle.bin', 'users']);

/**
 * Is this a folder a game could plausibly live in? A launcher manifest is a file another program (or an admin) wrote;
 * if it said "InstallLocation": "C:\Windows\System32" every system exe would be credited to a game. Refuse system roots,
 * bare drive roots, and anything that is not an absolute path.
 */
export function isSaneInstallDir(dir: unknown, win: boolean): dir is string {
    if (typeof dir !== 'string' || dir.length < 3 || dir.length > 400 || dir.includes('\0')) return false;
    if (win) {
        const m = /^([A-Za-z]):[\\/]+(.*)$/.exec(dir);
        if (!m) return false;
        const segs = m[2].split(/[\\/]+/).filter(Boolean).map(s => s.toLowerCase());
        if (segs.length === 0 || segs.includes('..')) return false;
        if (segs[0] === 'windows') return false;
        if (segs.length === 1 && SYSTEM_TOPLEVEL.has(segs[0])) return false;
        if (segs[0] === 'users' && segs.length <= 2) return false;
        return true;
    }
    if (!dir.startsWith('/')) return false;
    const segs = dir.split('/').filter(Boolean);
    return segs.length >= 2 && !segs.includes('..') && !['bin', 'sbin', 'usr', 'etc', 'System', 'Library', 'private', 'var', 'dev'].includes(segs[0]);
}

const MAX_JSON = (text: string): boolean => text.length > 0 && text.length <= MAX_FILE_CHARS;

function parseJson(text: string): Record<string, unknown> | null {
    if (!MAX_JSON(text)) return null;
    try {
        const v: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
        return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch { return null; }
}

// ───────────────────────────── per-launcher parsers (pure) ─────────────────────────────

/** Epic `*.item`: DisplayName, InstallLocation, LaunchExecutable. Skips unfinished installs and non-game catalog items. */
export function parseEpicManifest(text: string, win: boolean): { name: string; dir: string; exes: string[] } | null {
    const j = parseJson(text);
    if (!j) return null;
    if (j.bIsIncompleteInstall === true) return null;
    const cats = j.AppCategories;
    if (Array.isArray(cats) && cats.length > 0 && !cats.some(c => typeof c === 'string' && c.toLowerCase() === 'games')) return null;
    const name = cleanGameName(j.DisplayName);
    const dir = typeof j.InstallLocation === 'string' ? j.InstallLocation.trim() : '';
    if (!name || !isSaneInstallDir(dir, win)) return null;
    const exe = exeKey(j.LaunchExecutable, win);
    return { name, dir, exes: exe ? [exe] : [] };
}

/** Origin `*.mfst` is a URL query string: `?currentstate=kReadyToStart&dipinstallpath=C%3A%5C…&id=…`. */
export function parseOriginMfst(text: string): { dir: string; ready: boolean } | null {
    if (!MAX_JSON(text)) return null;
    const q = text.trim().replace(/^\?/, '');
    let dir: string | null = null;
    let state = '';
    for (const pair of q.split('&')) {
        const i = pair.indexOf('=');
        if (i < 0) continue;
        const k = pair.slice(0, i).toLowerCase();
        let v = pair.slice(i + 1);
        try { v = decodeURIComponent(v); } catch { continue; }
        if (k === 'dipinstallpath') dir = v.trim();
        else if (k === 'currentstate') state = v;
    }
    if (!dir) return null;
    return { dir, ready: state === '' || /^kReady/i.test(state) };
}

/** EA / Origin `__Installer\installerdata.xml`: `<gameTitle>` and the `<filePath>` of the launcher/touchup entries. */
export function parseInstallerData(text: string): { name: string | null; exes: string[] } | null {
    if (!MAX_JSON(text)) return null;
    const t = /<gameTitle[^>]*>([^<]+)<\/gameTitle>/i.exec(text);
    const exes: string[] = [];
    // The game's own entry point is under <runtime><launcher>; <touchup>/<contentIDs> paths are installers.
    const runtime = /<runtime>([\s\S]*?)<\/runtime>/i.exec(text)?.[1] ?? '';
    for (const m of runtime.matchAll(/<filePath>([^<]+)<\/filePath>/gi)) {
        const e = exeKey(decodeXml(m[1]), true);
        if (e && !exes.includes(e)) exes.push(e);
    }
    const name = t ? cleanGameName(decodeXml(t[1])) : null;
    return name || exes.length ? { name, exes } : null;
}

/** GOG `goggame-<id>.info`: name + the FileTask paths of the primary / game play tasks. */
export function parseGogInfo(text: string): { name: string; exes: string[] } | null {
    const j = parseJson(text);
    if (!j) return null;
    const name = cleanGameName(j.name);
    if (!name) return null;
    const exes: string[] = [];
    const tasks = Array.isArray(j.playTasks) ? j.playTasks : [];
    for (const t of tasks) {
        if (!t || typeof t !== 'object') continue;
        const o = t as Record<string, unknown>;
        if (o.type !== undefined && o.type !== 'FileTask') continue;
        if (o.isPrimary !== true && o.category !== 'game') continue;
        const e = exeKey(o.path, true);
        if (e && !exes.includes(e)) exes.push(e);
    }
    return { name, exes };
}

/** Riot `<product>.product_settings.yaml`: only the install path is read. */
export function parseRiotProductSettings(text: string): string | null {
    if (!MAX_JSON(text)) return null;
    const m = /^\s*product_install_full_path:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(text);
    return m ? m[1].trim() : null;
}

/** Riot metadata folder name → display name (the folders are `valorant.live`, `league_of_legends.live`, …). */
export const RIOT_PRODUCTS: Record<string, string> = {
    'valorant.live': 'VALORANT',
    'league_of_legends.live': 'League of Legends',
    'bacon.live': 'Legends of Runeterra',
    'lion.live': '2XKO',
};

/** Xbox `MicrosoftGame.config`: `<Executable Name="…exe">` entries and the shell display name (unless it is an ms-resource). */
export function parseMicrosoftGameConfig(text: string): { name: string | null; exes: string[] } | null {
    if (!MAX_JSON(text)) return null;
    const exes: string[] = [];
    for (const m of text.matchAll(/<Executable\b[^>]*\bName\s*=\s*"([^"]+)"/gi)) {
        const e = exeKey(decodeXml(m[1]), true);
        if (e && !exes.includes(e)) exes.push(e);
    }
    const dn = /<ShellVisuals\b[^>]*\bDefaultDisplayName\s*=\s*"([^"]+)"/i.exec(text)?.[1];
    const raw = dn ? decodeXml(dn) : '';
    const name = raw && !/^ms-resource:/i.test(raw) ? cleanGameName(raw) : null;
    return name || exes.length ? { name, exes } : null;
}

/** Ubisoft Connect `settings.yml` → the games folder the user chose (`game_installation_path`). */
export function parseUbisoftSettings(text: string): string | null {
    if (!MAX_JSON(text)) return null;
    const m = /^\s*game_installation_path:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(text);
    return m ? m[1].trim().replace(/[\\/]+$/, '') : null;
}

// ───────────────────────────── folder-name driven libraries ─────────────────────────────

/** Folder names inside a launcher's library that are the launcher's own plumbing, never a game. */
const NOT_A_GAME_FOLDER = new Set([
    'launcher', 'social club', 'redist', '_commonredist', '__installer', 'support', 'cache', 'logs', 'temp', 'tmp',
    'ubisoft game launcher', 'ubisoft connect', 'overlay', 'crashpad', 'installers', 'downloads', 'data', 'updates', 'launcher_cache',
    'battle.net', 'eadesktop', 'ea desktop', 'ea app', 'origin', 'gog galaxy', 'epic games launcher', '.itch', '.overlay',
]);

/** Battle.net game folders (the client has no plain-text install list: product.db is protobuf). folder → display name. */
const BATTLENET_FOLDERS: Record<string, string> = {
    'world of warcraft': 'World of Warcraft',
    'overwatch': 'Overwatch 2',
    'diablo iii': 'Diablo III',
    'diablo iv': 'Diablo IV',
    'diablo ii resurrected': 'Diablo II: Resurrected',
    'starcraft ii': 'StarCraft II',
    'hearthstone': 'Hearthstone',
    'heroes of the storm': 'Heroes of the Storm',
    'warcraft iii': 'Warcraft III',
    'call of duty': 'Call of Duty',
};

function titleFromSlug(slug: string): string {
    return slug.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, c => c.toUpperCase());
}

// ───────────────────────────── discovery ─────────────────────────────

interface Roots { epic: string[]; originLocal: string[]; riotMeta: string[]; ubiSettings: string[] }

function winEnv(ctx: LibCtx) {
    const e = ctx.env;
    const pd = e.ProgramData || e.PROGRAMDATA || 'C:\\ProgramData';
    const pf = e.ProgramFiles || e.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = e['ProgramFiles(x86)'] || e['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = e.LOCALAPPDATA || join(ctx.home, 'AppData', 'Local');
    const roaming = e.APPDATA || join(ctx.home, 'AppData', 'Roaming');
    return { pd, pf, pf86, local, roaming };
}

function rootsFor(ctx: LibCtx): Roots {
    if (ctx.platform === 'darwin') {
        return { epic: [join(ctx.home, 'Library', 'Application Support', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')], originLocal: [], riotMeta: [], ubiSettings: [] };
    }
    if (ctx.platform !== 'win32') return { epic: [], originLocal: [], riotMeta: [], ubiSettings: [] };
    const { pd, local } = winEnv(ctx);
    return {
        epic: [join(pd, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests')],
        originLocal: [join(pd, 'Origin', 'LocalContent')],
        riotMeta: [join(pd, 'Riot Games', 'Metadata')],
        ubiSettings: [join(local, 'Ubisoft Game Launcher', 'settings.yml'), join(local, 'Ubisoft Game Launcher', 'settings.yaml')],
    };
}

/** Library folders whose CHILDREN are games, with the launcher they belong to. Windows only. */
function childLibraryRoots(ctx: LibCtx, ubiExtra: string[]): { launcher: LauncherGame['launcher']; dir: string }[] {
    const { pf, pf86, local, roaming } = winEnv(ctx);
    const out: { launcher: LauncherGame['launcher']; dir: string }[] = [];
    const add = (launcher: LauncherGame['launcher'], dir: string) => { if (!out.some(o => o.dir === dir)) out.push({ launcher, dir }); };
    add('ubisoft', join(pf86, 'Ubisoft', 'Ubisoft Game Launcher', 'games'));
    for (const d of ubiExtra) add('ubisoft', d);
    add('ea', join(pf, 'EA Games'));
    add('ea', join(pf86, 'Origin Games'));
    add('ea', join(pf, 'Electronic Arts'));
    add('gog', join(pf86, 'GOG Galaxy', 'Games'));
    add('rockstar', join(pf, 'Rockstar Games'));
    add('itch', join(roaming, 'itch', 'apps'));
    add('itch', join(local, 'itch', 'apps'));
    for (const drive of ctx.drives) {
        add('xbox', join(drive, 'XboxGames'));
        add('gog', join(drive, 'GOG Games'));
        add('ea', join(drive, 'EA Games'));
        add('ea', join(drive, 'Origin Games'));
        add('amazon', join(drive, 'Amazon Games', 'Library'));
        add('ubisoft', join(drive, 'Ubisoft', 'Ubisoft Game Launcher', 'games'));
        add('rockstar', join(drive, 'Rockstar Games'));
        add('riot', join(drive, 'Riot Games'));
    }
    return out;
}

/** Battle.net: the known product folders under the usual roots. */
function battlenetCandidates(ctx: LibCtx): string[] {
    const { pf, pf86 } = winEnv(ctx);
    const bases = [pf86, pf, ...ctx.drives, ...ctx.drives.map(d => join(d, 'Games'))];
    return [...new Set(bases)];
}

async function safeRead(fs: LibFs, p: string): Promise<string | null> {
    try { return await fs.readFile(p); } catch { return null; }
}
async function safeDir(fs: LibFs, p: string): Promise<LibDirEntry[]> {
    try { return await fs.readdir(p); } catch { return []; }
}

/** Two games can share a folder (a launcher listing the same install twice); keep the first. */
function pushGame(out: LauncherGame[], counts: Map<string, number>, g: LauncherGame, win: boolean): void {
    const n = counts.get(g.launcher) ?? 0;
    if (n >= MAX_GAMES_PER_LAUNCHER) return;
    if (!isSaneInstallDir(g.dir, win)) return;
    const key = g.dir.replace(/[\\/]+$/, '').toLowerCase();
    if (out.some(o => o.dir.replace(/[\\/]+$/, '').toLowerCase() === key && o.launcher === g.launcher)) return;
    counts.set(g.launcher, n + 1);
    out.push(g);
}

/** Read every launcher's library. Never throws; an absent launcher simply contributes nothing. */
export async function discoverLauncherGames(fs: LibFs, ctx: LibCtx): Promise<LauncherGame[]> {
    const win = ctx.platform === 'win32';
    const out: LauncherGame[] = [];
    const counts = new Map<string, number>();
    if (!win && ctx.platform !== 'darwin') return out;
    const roots = rootsFor(ctx);

    // Epic (Windows + macOS)
    for (const dir of roots.epic) {
        for (const e of await safeDir(fs, dir)) {
            if (!e.isFile() || !e.name.toLowerCase().endsWith('.item')) continue;
            const text = await safeRead(fs, join(dir, e.name));
            const m = text === null ? null : parseEpicManifest(text, win);
            if (m) pushGame(out, counts, { launcher: 'epic', ...m }, win);
        }
    }
    if (!win) return out;

    // Origin (legacy): LocalContent\<Game>\*.mfst
    for (const dir of roots.originLocal) {
        for (const g of await safeDir(fs, dir)) {
            if (!g.isDirectory()) continue;
            const gdir = join(dir, g.name);
            for (const f of await safeDir(fs, gdir)) {
                if (!f.isFile() || !f.name.toLowerCase().endsWith('.mfst')) continue;
                const text = await safeRead(fs, join(gdir, f.name));
                const m = text === null ? null : parseOriginMfst(text);
                const name = cleanGameName(g.name);
                if (m && m.ready && name) { pushGame(out, counts, { launcher: 'ea', name, dir: m.dir, exes: [] }, win); break; }
            }
        }
    }

    // Riot: Metadata\<product>\<product>.product_settings.yaml
    for (const dir of roots.riotMeta) {
        for (const p of await safeDir(fs, dir)) {
            if (!p.isDirectory()) continue;
            const name = RIOT_PRODUCTS[p.name.toLowerCase()];
            if (!name) continue;
            const text = await safeRead(fs, join(dir, p.name, `${p.name}.product_settings.yaml`));
            const inst = text === null ? null : parseRiotProductSettings(text);
            if (inst) pushGame(out, counts, { launcher: 'riot', name, dir: inst, exes: [] }, win);
        }
    }

    // Ubisoft Connect: extra games folder from its settings
    const ubiExtra: string[] = [];
    for (const s of roots.ubiSettings) {
        const text = await safeRead(fs, s);
        const p = text === null ? null : parseUbisoftSettings(text);
        if (p && isSaneInstallDir(p, true)) ubiExtra.push(p);
    }

    // Folder libraries: every child folder is a game; read the launcher's own file inside it when there is one.
    for (const lib of childLibraryRoots(ctx, ubiExtra)) {
        for (const c of await safeDir(fs, lib.dir)) {
            if (!c.isDirectory()) continue;
            const lname = c.name.toLowerCase();
            if (NOT_A_GAME_FOLDER.has(lname) || lname.startsWith('.')) continue;
            const gdir = join(lib.dir, c.name);
            let name: string | null = lib.launcher === 'itch' ? cleanGameName(titleFromSlug(c.name)) : cleanGameName(c.name);
            let exes: string[] = [];
            if (lib.launcher === 'xbox') {
                const t = await safeRead(fs, join(gdir, 'Content', 'MicrosoftGame.config'));
                const m = t === null ? null : parseMicrosoftGameConfig(t);
                if (!m) continue; // an XboxGames child with no game config is an app, not a game
                if (m.name) name = m.name;
                exes = m.exes;
                pushGame(out, counts, { launcher: 'xbox', name: name ?? c.name, dir: join(gdir, 'Content'), exes }, win);
                continue;
            }
            if (lib.launcher === 'gog') {
                for (const f of await safeDir(fs, gdir)) {
                    if (!f.isFile() || !/^goggame-\d+\.info$/i.test(f.name)) continue;
                    const t = await safeRead(fs, join(gdir, f.name));
                    const m = t === null ? null : parseGogInfo(t);
                    if (m) { name = m.name; exes = m.exes; break; }
                }
            } else if (lib.launcher === 'ea') {
                const t = await safeRead(fs, join(gdir, '__Installer', 'installerdata.xml'));
                const m = t === null ? null : parseInstallerData(t);
                if (m) { if (m.name) name = m.name; exes = m.exes; }
            } else if (lib.launcher === 'riot') {
                continue; // Riot's folders are handled through its metadata (RIOT_PRODUCTS); "Riot Client" is not a game
            }
            if (name) pushGame(out, counts, { launcher: lib.launcher, name, dir: gdir, exes }, win);
        }
    }

    // Battle.net: known product folders
    for (const base of battlenetCandidates(ctx)) {
        for (const c of await safeDir(fs, base)) {
            if (!c.isDirectory()) continue;
            const name = BATTLENET_FOLDERS[c.name.toLowerCase()];
            if (name) pushGame(out, counts, { launcher: 'battlenet', name, dir: join(base, c.name), exes: [] }, win);
        }
    }
    return out;
}

/**
 * A cheap fingerprint of "what the launchers have installed": the mtimes of the manifest folders and library roots
 * (installing or removing a game adds/removes an entry there). A handful of stat() calls instead of the full discovery.
 */
export async function launcherLibraryStamp(fs: LibFs, ctx: LibCtx): Promise<string> {
    if (ctx.platform !== 'win32' && ctx.platform !== 'darwin') return '';
    const roots = rootsFor(ctx);
    const paths = [...roots.epic, ...roots.originLocal, ...roots.riotMeta, ...roots.ubiSettings];
    if (ctx.platform === 'win32') {
        paths.push(...childLibraryRoots(ctx, []).map(r => r.dir), ...battlenetCandidates(ctx));
    }
    const parts: string[] = [];
    for (const p of paths) {
        const t = await fs.mtime(p).catch(() => null);
        if (t !== null) parts.push(`${p}:${t}`);
    }
    if (ctx.platform === 'win32') parts.push(`drives:${ctx.drives.join('')}`);
    return parts.join('|');
}
