import { describe, it, expect } from 'vitest';
import { join } from 'path';
import {
    parseEpicManifest, parseOriginMfst, parseInstallerData, parseGogInfo, parseRiotProductSettings,
    parseMicrosoftGameConfig, parseUbisoftSettings, isSaneInstallDir, cleanGameName, exeKey,
    discoverLauncherGames, launcherLibraryStamp, MAX_GAMES_PER_LAUNCHER, type LibFs, type LibCtx,
} from './launcher-library';

describe('parseEpicManifest', () => {
    const base = { DisplayName: 'Rocket League', InstallLocation: 'C:\\Program Files\\Epic Games\\rocketleague', LaunchExecutable: 'Binaries\\Win64\\RocketLeague.exe', AppCategories: ['public', 'games', 'applications'] };
    it('reads name, folder and the launch exe (lowercased, no .exe)', () => {
        expect(parseEpicManifest(JSON.stringify(base), true)).toEqual({ name: 'Rocket League', dir: base.InstallLocation, exes: ['rocketleague'] });
    });
    it('tolerates a UTF-8 BOM and a missing LaunchExecutable', () => {
        expect(parseEpicManifest('\uFEFF' + JSON.stringify({ ...base, LaunchExecutable: '' }), true)?.exes).toEqual([]);
    });
    it.each([
        ['incomplete install', { ...base, bIsIncompleteInstall: true }],
        ['no games category', { ...base, AppCategories: ['applications'] }],
        ['no name', { ...base, DisplayName: '' }],
        ['relative path', { ...base, InstallLocation: 'games\\rl' }],
        ['system dir', { ...base, InstallLocation: 'C:\\Windows\\System32' }],
        ['drive root', { ...base, InstallLocation: 'C:\\' }],
    ])('rejects %s', (_n, v) => { expect(parseEpicManifest(JSON.stringify(v), true)).toBeNull(); });
    it('rejects garbage and oversized input', () => {
        expect(parseEpicManifest('not json', true)).toBeNull();
        expect(parseEpicManifest('[]', true)).toBeNull();
        expect(parseEpicManifest(' '.repeat(600 * 1024), true)).toBeNull();
    });
    it('macOS manifest: posix path, launch exe is the app binary', () => {
        const m = parseEpicManifest(JSON.stringify({ DisplayName: 'Fall Guys', InstallLocation: '/Users/x/Library/Application Support/Epic/FallGuys', LaunchExecutable: 'FallGuys.app/Contents/MacOS/FallGuys', AppCategories: ['games'] }), false);
        expect(m?.exes).toEqual(['fallguys']);
    });
});

describe('other parsers', () => {
    it('Origin mfst: decodes the install path; not-ready state is flagged', () => {
        expect(parseOriginMfst('?currentstate=kReadyToStart&dipinstallpath=D%3A%5COrigin%20Games%5CX&id=1')).toEqual({ dir: 'D:\\Origin Games\\X', ready: true });
        expect(parseOriginMfst('?currentstate=kInstalling&dipinstallpath=D%3A%5CX')?.ready).toBe(false);
        expect(parseOriginMfst('?id=1')).toBeNull();
        expect(parseOriginMfst('?dipinstallpath=%E0%A4%A')).toBeNull(); // malformed escape never throws
    });
    it('installerdata.xml: title + runtime launcher exe only (touchup installers ignored)', () => {
        const xml = '<a><gameTitle locale="en_US">Battlefield &amp; Co</gameTitle><runtime><launcher><filePath>[HKEY_LOCAL_MACHINE\\SOFTWARE\\EA\\Install Dir]bf.exe</filePath></launcher></runtime><touchup><filePath>__Installer\\Touchup.exe</filePath></touchup></a>';
        expect(parseInstallerData(xml)).toEqual({ name: 'Battlefield & Co', exes: ['bf'] });
        expect(parseInstallerData('<x/>')).toBeNull();
    });
    it('GOG info: only primary/game FileTasks', () => {
        const j = { name: 'Zorb', playTasks: [{ type: 'FileTask', isPrimary: true, path: 'zorb.exe' }, { type: 'URLTask', isPrimary: true, path: 'http://x' }, { type: 'FileTask', category: 'document', path: 'manual.exe' }] };
        expect(parseGogInfo(JSON.stringify(j))).toEqual({ name: 'Zorb', exes: ['zorb'] });
        expect(parseGogInfo('{}')).toBeNull();
    });
    it('Riot yaml and Ubisoft settings', () => {
        expect(parseRiotProductSettings('foo: 1\nproduct_install_full_path: "D:\\Riot Games\\VALORANT"\n')).toBe('D:\\Riot Games\\VALORANT');
        expect(parseRiotProductSettings('nothing')).toBeNull();
        expect(parseUbisoftSettings('misc:\n  game_installation_path: D:/Ubi Games/\n')).toBe('D:/Ubi Games');
    });
    it('MicrosoftGame.config: ms-resource display names fall back to the folder name', () => {
        const xml = '<Game><ExecutableList><Executable Name="Game.exe"/><Executable Name="Launcher.exe"/></ExecutableList><ShellVisuals DefaultDisplayName="ms-resource:AppName"/></Game>';
        expect(parseMicrosoftGameConfig(xml)).toEqual({ name: null, exes: ['game', 'launcher'] });
    });
});

describe('helpers', () => {
    it('cleanGameName strips control characters and bounds length', () => {
        expect(cleanGameName('A\u0000B\nC')).toBe('A B C');
        expect(cleanGameName('x'.repeat(500))?.length).toBe(80);
        expect(cleanGameName('a')).toBeNull();
        expect(cleanGameName(5)).toBeNull();
    });
    it('exeKey', () => {
        expect(exeKey('C:\\x\\Foo.EXE', true)).toBe('foo');
        expect(exeKey('Foo.dll', true)).toBeNull();
        expect(exeKey('', true)).toBeNull();
    });
    it('isSaneInstallDir', () => {
        for (const ok of ['D:\\Games\\X', 'C:\\Riot Games\\VALORANT', 'D:/Games/X', 'C:\\Program Files\\Epic Games\\rl']) expect(isSaneInstallDir(ok, true)).toBe(true);
        for (const bad of ['C:\\', 'C:\\Windows', 'C:\\Windows\\System32', 'C:\\Program Files', 'C:\\Users\\bob', 'X', 'C:\\a\\..\\Windows', '\\\\srv\\share\\x']) expect(isSaneInstallDir(bad, true)).toBe(false);
        expect(isSaneInstallDir('/Users/x/Games/RL', false)).toBe(true);
        expect(isSaneInstallDir('/usr/bin', false)).toBe(false);
    });
});

// ── discovery over an in-memory tree ──
function memFs(tree: Record<string, string | string[]>): LibFs {
    return {
        readFile: async (p) => { const v = tree[p]; if (typeof v !== 'string') throw new Error('ENOENT'); return v; },
        readdir: async (p) => {
            const v = tree[p];
            if (!Array.isArray(v)) throw new Error('ENOENT');
            return v.map(n => ({ name: n.replace(/\/$/, ''), isFile: () => !n.endsWith('/'), isDirectory: () => n.endsWith('/') }));
        },
        mtime: async (p) => (p in tree ? 1 : null),
    };
}
const WIN: LibCtx = { platform: 'win32', env: {}, home: 'C:\\Users\\u', drives: ['C:\\'] };
const EPIC_DIR = join('C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');

describe('discoverLauncherGames', () => {
    it('Epic on Windows', async () => {
        const fs = memFs({ [EPIC_DIR]: ['a.item', 'readme.txt'], [join(EPIC_DIR, 'a.item')]: JSON.stringify({ DisplayName: 'Zorb', InstallLocation: 'D:\\G\\Zorb', LaunchExecutable: 'z.exe', AppCategories: ['games'] }) });
        expect(await discoverLauncherGames(fs, WIN)).toEqual([{ launcher: 'epic', name: 'Zorb', dir: 'D:\\G\\Zorb', exes: ['z'] }]);
    });
    it('Epic on macOS', async () => {
        const d = join('/Users/u', 'Library', 'Application Support', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
        const fs = memFs({ [d]: ['a.item'], [join(d, 'a.item')]: JSON.stringify({ DisplayName: 'Zorb', InstallLocation: '/Users/u/Games/Zorb', LaunchExecutable: 'Zorb.app/Contents/MacOS/Zorb', AppCategories: ['games'] }) });
        const r = await discoverLauncherGames(fs, { platform: 'darwin', env: {}, home: '/Users/u', drives: [] });
        expect(r.map(g => g.name)).toEqual(['Zorb']);
    });
    it('Linux and an empty machine yield nothing, without throwing', async () => {
        expect(await discoverLauncherGames(memFs({}), { ...WIN, platform: 'linux' })).toEqual([]);
        expect(await discoverLauncherGames(memFs({}), WIN)).toEqual([]);
    });
    it('Battle.net: known product folders only', async () => {
        const base = 'C:\\Program Files (x86)';
        const fs = memFs({ [base]: ['Overwatch/', 'Battle.net/', 'Random Tool/'] });
        expect((await discoverLauncherGames(fs, WIN)).map(g => [g.launcher, g.name])).toEqual([['battlenet', 'Overwatch 2']]);
    });
    it('caps games per launcher', async () => {
        const lib = join('C:\\Program Files (x86)', 'Ubisoft', 'Ubisoft Game Launcher', 'games');
        const names = Array.from({ length: MAX_GAMES_PER_LAUNCHER + 50 }, (_, i) => `Game ${i}/`);
        expect((await discoverLauncherGames(memFs({ [lib]: names }), WIN)).length).toBe(MAX_GAMES_PER_LAUNCHER);
    });
    it('skips launcher plumbing folders inside a library', async () => {
        const lib = join('C:\\Program Files (x86)', 'Ubisoft', 'Ubisoft Game Launcher', 'games');
        const fs = memFs({ [lib]: ['Ubisoft Game Launcher/', 'Redist/', 'Real Game/'] });
        expect((await discoverLauncherGames(fs, WIN)).map(g => g.name)).toEqual(['Real Game']);
    });
});

describe('launcherLibraryStamp', () => {
    it('is empty on Linux and changes when a library folder appears', async () => {
        expect(await launcherLibraryStamp(memFs({}), { ...WIN, platform: 'linux' })).toBe('');
        const a = await launcherLibraryStamp(memFs({}), WIN);
        const b = await launcherLibraryStamp(memFs({ [EPIC_DIR]: [] }), WIN);
        expect(a).not.toBe(b);
    });
});
