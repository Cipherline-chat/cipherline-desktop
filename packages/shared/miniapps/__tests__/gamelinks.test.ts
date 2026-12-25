import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gameHostKind, isGameLinkLike, parseGameLink, validateParams } from '../index';

/** [what the app wrote, what is opened] */
const ACCEPTED: Array<[string, string]> = [
    ['steam://run/244210', 'steam://run/244210'],
    ['steam://connect/Play.Example.org:27015', 'steam://connect/play.example.org:27015'],
    ['steam://joinlobby/730/109775241000000000/76561198000000000', 'steam://joinlobby/730/109775241000000000/76561198000000000'],
    ['minecraft://connect?serverUrl=mc.example.org', 'minecraft://connect?serverUrl=mc.example.org&serverPort=19132'],
    ['minecraft://connect?serverUrl=203.0.113.9&serverPort=19133', 'minecraft://connect?serverUrl=203.0.113.9&serverPort=19133'],
    ['acmanager://race/online/join?ip=203.0.113.9&httpPort=8081', 'acmanager://race/online/join?ip=203.0.113.9&httpPort=8081'],
    ['https://acstuff.club/s/q:race/online/join?httpPort=8081&ip=203.0.113.9', 'acmanager://race/online/join?ip=203.0.113.9&httpPort=8081'],
    ['https://acstuff.ru/s/q:race/online/join?ip=203.0.113.9&httpPort=8081&plainPassword=spa-24h', 'acmanager://race/online/join?ip=203.0.113.9&httpPort=8081&plainPassword=spa-24h'],
    ['fivem://connect/203.0.113.9:30120', 'fivem://connect/203.0.113.9:30120'],
    ['fivem://connect/cfx.re/join/ab3xyz', 'fivem://connect/cfx.re/join/ab3xyz'],
    ['roblox://placeId=1818', 'roblox://placeId=1818'],
    ['roblox://placeId=1818&gameInstanceId=0F8FAD5B-D9CB-469F-A165-70867728950E', 'roblox://placeId=1818&gameInstanceId=0f8fad5b-d9cb-469f-a165-70867728950e'],
];

const REFUSED = [
    // Steam: launch arguments, passwords, and everything that is not run, connect or joinlobby.
    'steam://run/244210//-novid', 'steam://run/244210/', 'steam://run/244210/en/+exec%20x', 'steam://rungameid/244210', 'steam://rungame/730/1/+connect',
    'steam://runsteamid/1', 'steam://install/244210', 'steam://uninstall/244210', 'steam://validate/244210', 'steam://backup/244210',
    'steam://openurl/https://evil.example', 'steam://open/console', 'steam://nav/console', 'steam://flushconfig', 'steam://retailinstall/x',
    'steam://addnonsteamgame', 'steam://launch/244210/dialog', 'steam://exit', 'steam://connect/203.0.113.9:27015/secret',
    'steam://connect/203.0.113.9', 'steam://connect/203.0.113.9:70000', 'steam://connect/a b:1', 'steam://connect/user@203.0.113.9:1',
    'steam://run/0', 'steam://run/99999999999', 'STEAM://run/1', 'steam://run/1\n', 'steam://run/1?x=1', 'steam://run/1#x',
    'steam://joinlobby/730/1', 'steam://joinlobby/730/99999999999999999999/1',
    // This computer, and addresses in disguise.
    'steam://connect/127.0.0.1:1', 'steam://connect/localhost:1', 'steam://connect/0.0.0.0:1', 'steam://connect/169.254.1.1:1',
    'steam://connect/224.0.0.1:1', 'steam://connect/2130706433:1', 'steam://connect/127.1:1', 'steam://connect/0x7f.0.0.0x1:1', 'steam://connect/010.0.0.1:1',
    // Minecraft: imports, adding servers, extra arguments (some are commands of their own).
    'minecraft://?import=c:%5Cx.mcworld', 'minecraft://connect?serverUrl=a.example&import=x', 'minecraft://connect?serverUrl=a.example&serverPort=1&load=x',
    'minecraft://?addExternalServer=x|a.example:1', 'minecraft://connect?deeplinkToken=x', 'minecraft://joinExperience?experienceId=x',
    // Content Manager: only join, and only these three values.
    'acmanager://install?url=https://evil.example/x.zip', 'acmanager://race/config?config=eA==', 'acmanager://tool/script?script=x&args=[]',
    'acmanager://batch?cmds=eA==', 'acmanager://race/online/join?ip=a.example&httpPort=1&car=x', 'acmanager://race/online/join?ip=a.example&httpPort=1&password=x',
    'acmanager://race/online/join?ip=a.example&ip=b.example&httpPort=1', 'acmanager://race/online/join?ip=a.example', 'acmanager://race/online/join?ip=a.example&httpPort=1#x',
    'acmanager://race/online/join?ip=a.example&httpPort=1&plainPassword=%26x', 'acmanager:install/x', 'acmanager://race/online?ip=a.example&httpPort=1',
    'https://acstuff.club/s/q:install?url=https://evil.example/x.zip', 'https://acstuff.ru/s/abc123',
    // FiveM and Roblox.
    'fivem://connect/203.0.113.9:30120?x=1', 'fivem://connect/-abc', 'fivem://accept-auth?x', 'fivem://connect/cfx.re/join/a/b', 'fivem://connect/a.example',
    'roblox://placeId=1&launchData=x', 'roblox://userId=1', 'roblox://placeId=1&accessCode=x', 'roblox://experiences/start?placeId=1', 'roblox-player:1',
    // Left out altogether.
    'com.epicgames.launcher://apps/Fortnite?action=launch&silent=true', 'minecraft-launcher://x', 'file:///etc/passwd', 'ms-msdt:/id', 'https://example.com/',
];

describe('game links (contract §33)', () => {
    it.each(ACCEPTED)('takes %s apart and builds it again', (given, opened) => {
        const g = parseGameLink(given);
        expect(g?.url).toBe(opened);
        expect(parseGameLink(g!.url)?.url).toBe(opened); // what is built is itself accepted
    });
    it.each(REFUSED)('refuses %j', (u) => { expect(parseGameLink(u)).toBeNull(); });

    it('says where the server is, and when that is the member\'s own network', () => {
        expect(parseGameLink('steam://connect/192.168.1.20:27015')).toMatchObject({ local: true, address: '192.168.1.20:27015' });
        expect(parseGameLink('steam://connect/nas.local:27015')?.local).toBe(true);
        expect(parseGameLink('steam://connect/100.100.1.1:27015')?.local).toBe(true);
        expect(parseGameLink('steam://connect/203.0.113.9:27015')?.local).toBe(false);
        expect(gameHostKind('mybox')).toBe('local');
    });

    it('counts a Content Manager share page as a game link, so no other one is opened as a web page', () => {
        for (const u of ['https://acstuff.club/s/q:install?url=x', 'https://ACSTUFF.RU/s/x', 'https://www.acstuff.ru./s/x', 'https://u@acstuff.ru:443//s/x']) expect(isGameLinkLike(u), u).toBe(true);
        expect(isGameLinkLike('https://acstuff.ru/')).toBe(false);
        // Written any other way a browser would read the same, it is still that site, and only the exact join form opens.
        for (const u of ['https://acstuff.club/%73/q:install?url=x', 'https://acstuff.club/%2573/q:install?url=x', 'https://acstuff.club/%2e/s/q:install?url=x',
            'https://acstuff.club\\s\\q:install?url=x', 'https://acstuff.club/x/..//S/q:install?url=x', 'https://%61cstuff.club/s/x', 'https:/acstuff.club/s/x',
            'https://acstuff.club/?url=x', 'https://acstuff.club./s%2fq:install', 'https://[bad/s/x']) {
            expect(isGameLinkLike(u), u).toBe(true);
            expect(parseGameLink(u), u).toBeNull();
        }
        expect(isGameLinkLike('https://example.com/s/x')).toBe(false);
    });

    it('ui.openLink takes a url and an optional server name, nothing else', () => {
        expect(validateParams('ui.openLink', { url: 'https://example.com/', name: 'Friday Racing' })).toEqual([]);
        expect(validateParams('ui.openLink', { url: 'http://example.com/' })).not.toEqual([]);
        expect(validateParams('ui.openLink', { url: 'https://example.com/', args: 'x' })).not.toEqual([]);
        expect(validateParams('ui.openLink', { url: 'https://example.com/', name: 'x'.repeat(65) })).not.toEqual([]);
    });

    it('the main process has the same file, byte for byte', () => {
        const here = resolve(__dirname, '../gamelinks.ts');
        const copy = resolve(__dirname, '../../../../apps/desktop/electron/miniapps/gamelinks.ts');
        expect(readFileSync(copy, 'utf8')).toBe(readFileSync(here, 'utf8'));
    });
});
