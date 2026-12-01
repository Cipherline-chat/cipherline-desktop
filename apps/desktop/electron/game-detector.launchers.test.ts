/**
 * Owner ask 2026-11-28: a friend plays Rocket League through the Epic Games Launcher and did not show as playing.
 *
 * Findings pinned here:
 *  - `rocketleague` has been in the curated database since the first public build, so the exe NAME is recognised no
 *    matter which launcher started it (first test: no Steam install at all, Epic layout, still detected). A friend who
 *    is not shown is therefore not a name-mapping gap; see the worklog entry for what to check on his machine.
 *  - What WAS missing is everything the curated list does not know: a game installed through Epic / EA / Ubisoft / GOG /
 *    Riot / Xbox was only ever found if it happened to be in the database. These tests drive the real detector over each
 *    launcher's on-disk layout.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { setWinSys } from './win-sys';
import { csvWinSys } from './test-win-sys';
import { join } from 'path';

const files = new Map<string, string>();
const dirs = new Map<string, Array<{ name: string; dir: boolean }>>();
const mtimes = new Map<string, number>();

let tasklist = '';
const tl = (...names: string[]) => names.map(n => `"${n}.exe","1234","Console","1","10,000 K"`).join('\r\n');

vi.mock('child_process', () => ({
    execFile: (_f: string, _a: readonly string[], _o: unknown, cb: (e: Error | null, r?: { stdout: string; stderr: string }) => void) => {
        cb(null, { stdout: '', stderr: '' });
    },
}));

vi.mock('fs/promises', () => {
    const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return {
        access: async (p: string) => { if (!files.has(p) && !dirs.has(p)) throw enoent(); },
        readFile: async (p: string) => { const t = files.get(p); if (t === undefined) throw enoent(); return t; },
        readdir: async (p: string, opts?: { withFileTypes?: boolean }) => {
            const d = dirs.get(p);
            if (!d) throw enoent();
            if (!opts?.withFileTypes) return d.map(e => e.name);
            return d.map(e => ({ name: e.name, isFile: () => !e.dir, isDirectory: () => e.dir }));
        },
        stat: async (p: string) => {
            if (!files.has(p) && !dirs.has(p)) throw enoent();
            return { mtimeMs: mtimes.get(p) ?? 1, mode: 0o755 };
        },
    };
});

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
let gd: typeof import('./game-detector');

const PD = 'C:\\ProgramData';
const EPIC = join(PD, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');

function tree(root: string, layout: Record<string, string[]>) {
    for (const [rel, children] of Object.entries(layout)) {
        const p = rel ? join(root, rel) : root;
        dirs.set(p, children.map(c => ({ name: c.replace(/\/$/, ''), dir: c.endsWith('/') })));
    }
}
/** Register `.item` manifests in the Epic folder. */
function epic(items: Record<string, unknown>) {
    dirs.set(EPIC, Object.keys(items).map(n => ({ name: n, dir: false })));
    for (const [n, v] of Object.entries(items)) files.set(join(EPIC, n), JSON.stringify(v));
    mtimes.set(EPIC, (mtimes.get(EPIC) ?? 1) + 1);
}

beforeEach(async () => {
    setWinSys(csvWinSys(() => tasklist));
    Object.defineProperty(process, 'platform', { value: 'win32' });
    files.clear(); dirs.clear(); mtimes.clear();
    delete process.env.ProgramData; delete process.env.PROGRAMDATA;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    gd = await import('./game-detector');
    gd.__resetGameDetectorForTests();
    gd.setCustomGames([]);
    gd.setIgnoredProcesses([]);
    tasklist = '';
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(process, 'platform', realPlatform);
});

const RL_DIR = 'C:\\Program Files\\Epic Games\\rocketleague';
const RL_ITEM = {
    DisplayName: 'Rocket League', InstallLocation: RL_DIR, LaunchExecutable: 'Binaries\\Win64\\RocketLeague.exe',
    AppCategories: ['public', 'games', 'applications'], bIsIncompleteInstall: false,
};

describe('Rocket League through the Epic Games Launcher (the reported case)', () => {
    it('is detected by exe name with no Steam and no launcher files at all (curated database)', async () => {
        tasklist = tl('system', 'epicgameslauncher', 'rocketleague');
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Rocket League', processName: 'rocketleague' });
    });

    it('is detected with the real Epic layout on disk (manifest + Binaries/Win64), and the launcher alone is not a game', async () => {
        epic({ 'ABC123.item': RL_ITEM });
        tree(RL_DIR, { '': ['Binaries/', 'Engine/'], 'Binaries': ['Win64/'], 'Binaries/Win64': ['RocketLeague.exe', 'EasyAntiCheat/'] });
        tasklist = tl('epicgameslauncher', 'epicwebhelper');
        expect(await gd.detectCurrentGame()).toBeNull();
        tasklist = tl('epicgameslauncher', 'rocketleague');
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Rocket League', processName: 'rocketleague' });
    });
});

describe('Epic: games the curated database does not know', () => {
    const DIR = 'D:\\Games\\Zorblax Arena';
    const item = { DisplayName: 'Zorblax Arena', InstallLocation: DIR, LaunchExecutable: 'Zorblax.exe', AppCategories: ['games'] };

    it('is detected from the manifest, by its LaunchExecutable', async () => {
        epic({ 'z.item': item });
        tree(DIR, { '': ['Zorblax.exe', 'ZorblaxLauncher.exe', 'CrashReportClient.exe'] });
        tasklist = tl('zorblax');
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Zorblax Arena', processName: 'zorblax' });
    });

    it('finds a non-"-Shipping" exe under Binaries/Win64', async () => {
        epic({ 'z.item': { ...item, LaunchExecutable: '' } });
        tree(DIR, { '': ['Binaries/'], 'Binaries': ['Win64/'], 'Binaries/Win64': ['ZorblaxGame.exe'] });
        tasklist = tl('zorblaxgame');
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Zorblax Arena', processName: 'zorblaxgame' });
    });

    it('never credits the launcher, updater, crash reporter or anti-cheat to the game', async () => {
        epic({ 'z.item': item });
        tree(DIR, { '': ['Zorblax.exe', 'ZorblaxLauncher.exe', 'CrashReportClient.exe', 'ZorblaxUpdater.exe', 'EasyAntiCheat_EOS.exe'] });
        tasklist = tl('zorblaxlauncher', 'crashreportclient', 'zorblaxupdater', 'easyanticheat_eos');
        expect(await gd.detectCurrentGame()).toBeNull();
    });

    it('ignores an unfinished install and a non-game catalog item', async () => {
        epic({
            'a.item': { ...item, bIsIncompleteInstall: true },
            'b.item': { ...item, DisplayName: 'Some Tool', AppCategories: ['applications'] },
        });
        tree(DIR, { '': ['Zorblax.exe'] });
        tasklist = tl('zorblax');
        expect(await gd.detectCurrentGame()).toBeNull();
    });

    it('refuses a manifest that points at a system folder', async () => {
        epic({ 'evil.item': { ...item, InstallLocation: 'C:\\Windows\\System32', LaunchExecutable: 'notepad.exe' } });
        tree('C:\\Windows\\System32', { '': ['notepad.exe', 'svchost.exe'] });
        tasklist = tl('notepad', 'svchost');
        expect(await gd.detectCurrentGame()).toBeNull();
    });

    it('drops an exe two different games both ship', async () => {
        const D2 = 'D:\\Games\\Other';
        epic({ 'z.item': item, 'o.item': { ...item, DisplayName: 'Other Game', InstallLocation: D2 } });
        tree(DIR, { '': ['Zorblax.exe', 'shared.exe'] });
        tree(D2, { '': ['Other.exe', 'shared.exe'] });
        tasklist = tl('shared');
        expect(await gd.detectCurrentGame()).toBeNull();
        tasklist = tl('other');
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Other Game', processName: 'other' });
    });
});

describe('other launchers', () => {
    it('Ubisoft Connect: folder under the launcher games dir (default location)', async () => {
        const lib = join('C:\\Program Files (x86)', 'Ubisoft', 'Ubisoft Game Launcher', 'games');
        const g = join(lib, 'Zorb Quest');
        dirs.set(lib, [{ name: 'Zorb Quest', dir: true }, { name: 'Ubisoft Game Launcher', dir: true }]);
        tree(g, { '': ['bin/'], 'bin': ['ZorbQuest.exe'] });
        tasklist = tl('zorbquest');
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Zorb Quest', processName: 'zorbquest' });
    });

    it('Ubisoft Connect: custom games folder from settings.yml', async () => {
        const local = join('C:\\Users\\x\\AppData\\Local', 'Ubisoft Game Launcher');
        process.env.LOCALAPPDATA = 'C:\\Users\\x\\AppData\\Local';
        try {
            files.set(join(local, 'settings.yml'), 'misc:\n  game_installation_path: D:/UbiGames/\n');
            dirs.set(local, []);
            const lib = 'D:/UbiGames';
            dirs.set(lib, [{ name: 'Far Zorb', dir: true }]);
            tree(join(lib, 'Far Zorb'), { '': ['FarZorb.exe'] });
            tasklist = tl('farzorb');
            expect(await gd.detectCurrentGame()).toEqual({ name: 'Far Zorb', processName: 'farzorb' });
        } finally { delete process.env.LOCALAPPDATA; }
    });

    it('GOG Galaxy: name and exe from goggame-<id>.info', async () => {
        const lib = join('C:\\Program Files (x86)', 'GOG Galaxy', 'Games');
        const g = join(lib, 'Zorb Tactics');
        dirs.set(lib, [{ name: 'Zorb Tactics', dir: true }]);
        tree(g, { '': ['goggame-123.info', 'zt64.exe', 'unins000.exe'] });
        files.set(join(g, 'goggame-123.info'), JSON.stringify({ gameId: '123', name: 'Zorb Tactics: Gold', playTasks: [{ type: 'FileTask', isPrimary: true, category: 'game', path: 'zt64.exe' }] }));
        tasklist = tl('unins000', 'zt64');
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Zorb Tactics: Gold', processName: 'zt64' });
    });

    it('Xbox / Game Pass: <drive>\\XboxGames\\<title>\\Content\\MicrosoftGame.config', async () => {
        dirs.set('D:\\', [{ name: 'XboxGames', dir: true }]);
        const lib = join('D:\\', 'XboxGames');
        const content = join(lib, 'ZorbRacer', 'Content');
        dirs.set(lib, [{ name: 'ZorbRacer', dir: true }, { name: 'GameSave', dir: true }]);
        tree(content, { '': ['ZorbRacer.exe'] });
        files.set(join(content, 'MicrosoftGame.config'), '<Game><ExecutableList><Executable Name="ZorbRacer.exe" Id="Game"/></ExecutableList><ShellVisuals DefaultDisplayName="Zorb Racer 5"/></Game>');
        tasklist = tl('zorbracer');
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Zorb Racer 5', processName: 'zorbracer' });
    });

    it('EA app / Origin games: installerdata.xml names the game and its exe', async () => {
        const lib = join('C:\\Program Files', 'EA Games');
        const g = join(lib, 'Zorb Strike');
        dirs.set(lib, [{ name: 'Zorb Strike', dir: true }]);
        tree(g, { '': ['__Installer/', 'zstrike.exe'] });
        files.set(join(g, '__Installer', 'installerdata.xml'), '<DiPManifest><gameTitle locale="en_US">Zorb Strike</gameTitle><runtime><launcher><filePath>[HKEY_LOCAL_MACHINE\\SOFTWARE\\X\\Install Dir]zstrike.exe</filePath></launcher></runtime></DiPManifest>');
        tasklist = tl('zstrike');
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Zorb Strike', processName: 'zstrike' });
    });

    it('legacy Origin: LocalContent\\<Game>\\*.mfst points at the install', async () => {
        const lc = join(PD, 'Origin', 'LocalContent');
        dirs.set(lc, [{ name: 'Zorb Legends', dir: true }]);
        dirs.set(join(lc, 'Zorb Legends'), [{ name: 'abc.mfst', dir: false }]);
        files.set(join(lc, 'Zorb Legends', 'abc.mfst'), '?currentstate=kReadyToStart&dipinstallpath=D%3A%5COrigin%20Games%5CZorbLegends&id=x');
        tree('D:\\Origin Games\\ZorbLegends', { '': ['legends.exe'] });
        tasklist = tl('legends');
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Zorb Legends', processName: 'legends' });
    });

    it('Riot Client: product_settings.yaml gives the install path', async () => {
        const meta = join(PD, 'Riot Games', 'Metadata');
        dirs.set(meta, [{ name: 'valorant.live', dir: true }]);
        files.set(join(meta, 'valorant.live', 'valorant.live.product_settings.yaml'), 'product_install_full_path: "D:\\Riot Games\\VALORANT"\n');
        tree('D:\\Riot Games\\VALORANT', { '': ['ShooterGame/', 'live/'], 'ShooterGame': ['Binaries/'], 'ShooterGame/Binaries': ['Win64/'], 'ShooterGame/Binaries/Win64': ['VALORANT-Win64-Shipping.exe'] });
        tasklist = tl('riotclientservices', 'valorant-win64-shipping');
        // VALORANT is also curated; either way the answer is the same title.
        expect((await gd.detectCurrentGame())?.name).toMatch(/valorant/i);
    });
});

describe('precedence and plumbing', () => {
    const DIR = 'D:\\Games\\RL';
    it('the curated name beats the launcher manifest name for the same exe', async () => {
        epic({ 'rl.item': { ...RL_ITEM, DisplayName: 'Rocket League® (Epic)', InstallLocation: DIR } });
        tree(DIR, { '': ['RocketLeague.exe'] });
        tasklist = tl('rocketleague');
        expect((await gd.detectCurrentGame())?.name).toBe('Rocket League');
    });

    it('a custom game still outranks the launcher layer', async () => {
        epic({ 'z.item': { DisplayName: 'Zorblax Arena', InstallLocation: 'D:\\Games\\Z', LaunchExecutable: 'zorblax.exe', AppCategories: ['games'] } });
        tree('D:\\Games\\Z', { '': ['zorblax.exe'] });
        gd.setCustomGames([{ processName: 'zorblax', displayName: 'My Zorblax' }]);
        tasklist = tl('zorblax');
        expect(await gd.detectCurrentGame()).toEqual({ name: 'My Zorblax', processName: 'zorblax' });
    });

    it('a game installed after startup is picked up on the next cache refresh (library mtime changed)', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-28T12:00:00Z'));
        tasklist = tl('zorblax');
        expect(await gd.detectCurrentGame()).toBeNull();
        epic({ 'z.item': { DisplayName: 'Zorblax Arena', InstallLocation: 'D:\\Games\\Z', LaunchExecutable: 'zorblax.exe', AppCategories: ['games'] } });
        tree('D:\\Games\\Z', { '': ['zorblax.exe'] });
        vi.setSystemTime(new Date('2026-11-28T12:06:00Z')); // past the 5-minute check interval
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Zorblax Arena', processName: 'zorblax' });
    });

    it('is not re-walked while the libraries are unchanged (no polling storm)', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-28T12:00:00Z'));
        epic({ 'z.item': { DisplayName: 'Zorblax Arena', InstallLocation: 'D:\\Games\\Z', LaunchExecutable: 'zorblax.exe', AppCategories: ['games'] } });
        tree('D:\\Games\\Z', { '': ['zorblax.exe'] });
        tasklist = tl('zorblax');
        const fsp = await import('fs/promises');
        const spy = vi.spyOn(fsp, 'readFile');
        const itemReads = () => spy.mock.calls.filter(c => String(c[0]).endsWith('.item')).length;
        await gd.detectCurrentGame();
        const first = itemReads();
        expect(first).toBeGreaterThan(0); // positive control: the spy sees the manifest read
        vi.setSystemTime(new Date('2026-11-28T12:06:00Z'));
        expect(await gd.detectCurrentGame()).toEqual({ name: 'Zorblax Arena', processName: 'zorblax' });
        expect(itemReads()).toBe(first);
    });

    it('does nothing (and does not throw) on Linux', async () => {
        Object.defineProperty(process, 'platform', { value: 'linux' });
        epic({ 'z.item': { DisplayName: 'Zorblax Arena', InstallLocation: 'D:\\Games\\Z', LaunchExecutable: 'zorblax.exe', AppCategories: ['games'] } });
        expect(gd.gameNameForProcess('zorblax')).toBeNull();
    });

    it('gameNameForProcess (rich-presence sender naming) knows launcher games', async () => {
        epic({ 'z.item': { DisplayName: 'Zorblax Arena', InstallLocation: 'D:\\Games\\Z', LaunchExecutable: 'zorblax.exe', AppCategories: ['games'] } });
        tree('D:\\Games\\Z', { '': ['zorblax.exe'] });
        tasklist = tl('zorblax');
        await gd.detectCurrentGame();
        expect(gd.gameNameForProcess('Zorblax.exe')).toBe('Zorblax Arena');
    });
});
