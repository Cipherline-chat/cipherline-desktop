/**
 * Game links (contract §33): the one table of addresses an app may hand to a program on the member's computer. Cipherline
 * owns it. A link is matched as a whole, taken apart, and BUILT AGAIN from its parts: what the app wrote never reaches the
 * system. Anything that is not one of these exact shapes is refused; there is no "pass through".
 *
 * Imports nothing: `apps/desktop/electron/miniapps/gamelinks.ts` is a byte-for-byte copy (a test keeps it so), because the
 * main process checks again and does not trust the page.
 *
 * NEVER add: launch arguments, install/uninstall, file or web addresses inside a link, scripts, a person to follow, or any
 * free text. `docs/plans/apps/contract.md` §33 lists, for each program, what its handler could do and why it is left out.
 */
export type GameProgram = 'steam' | 'minecraft' | 'contentmanager' | 'fivem' | 'roblox';

export interface GameLink {
    program: GameProgram;
    /** What the program is called, and the game when the link says which one. */
    programName: string;
    game: string | null;
    kind: 'start' | 'join';
    /** Built here from the parts. The only thing that is ever opened. */
    url: string;
    /** `host:port` of the game server, or a FiveM join code address. Shown to the member. */
    address: string | null;
    /** The address is on the member's own network: the question warns. */
    local: boolean;
    /** The game's or lobby's number, shown when there is no address. */
    number: string | null;
    /** The link carries the game server's password. */
    password: boolean;
}

export const GAME_LINK_MAX = 2048;

/** 'public', 'local' (the member's own network: warned), or null (this computer, or an address that means nothing). */
export function gameHostKind(host: string): 'public' | 'local' | null {
    const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ip) {
        const n = ip.slice(1).map(Number);
        // Leading zeros mean octal to some programs: refused.
        if (n.some((x) => x > 255) || ip.slice(1).some((x) => x.length > 1 && x.startsWith('0'))) return null;
        const [a, b] = n;
        if (a === 0 || a === 127 || a >= 224 || (a === 169 && b === 254)) return null;
        if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return 'local';
        return 'public';
    }
    if (host.length > 253) return null;
    const labels = host.split('.');
    if (labels.some((l) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(l))) return null;
    const last = labels[labels.length - 1].toLowerCase();
    // A name whose last part is a number is an address in disguise ("2130706433", "127.1", "0x7f.0.0.1").
    if (/^(?:\d+|0x[0-9a-f]*)$/.test(last)) return null;
    if (last === 'localhost') return null;
    if (labels.length === 1 || ['local', 'lan', 'internal', 'arpa'].includes(last)) return 'local';
    return 'public';
}

const HOST = '([A-Za-z0-9.-]{1,253})';
const PORT = '([1-9][0-9]{0,4})';
const STEAM_APP = '([1-9][0-9]{0,9})';
const ID64 = '([1-9][0-9]{0,19})';

function server(host: string, port: string): { address: string; local: boolean } | null {
    const kind = gameHostKind(host);
    const p = Number(port);
    if (!kind || !Number.isInteger(p) || p < 1 || p > 65535) return null;
    return { address: `${host.toLowerCase()}:${p}`, local: kind === 'local' };
}

const link = (l: Pick<GameLink, 'program' | 'programName' | 'kind' | 'url'> & Partial<GameLink>): GameLink =>
    ({ game: null, address: null, local: false, number: null, password: false, ...l });

const appNumber = (v: string): boolean => Number(v) <= 0xffff_ffff;
const id64 = (v: string): boolean => v.length < 20 || v <= '18446744073709551615';

function steam(u: string): GameLink | null {
    const base = { program: 'steam', programName: 'Steam' } as const;
    let m = new RegExp(`^steam://run/${STEAM_APP}$`).exec(u);
    if (m && appNumber(m[1])) return link({ ...base, kind: 'start', url: `steam://run/${m[1]}`, number: m[1] });
    m = new RegExp(`^steam://connect/${HOST}:${PORT}$`).exec(u);
    if (m) {
        const s = server(m[1], m[2]);
        return s ? link({ ...base, kind: 'join', url: `steam://connect/${s.address}`, ...s }) : null;
    }
    m = new RegExp(`^steam://joinlobby/${STEAM_APP}/${ID64}/${ID64}$`).exec(u);
    if (m && appNumber(m[1]) && id64(m[2]) && id64(m[3])) {
        return link({ ...base, kind: 'join', url: `steam://joinlobby/${m[1]}/${m[2]}/${m[3]}`, number: m[1] });
    }
    return null;
}

/** Bedrock only: the Java launcher documents no join link. */
function minecraft(u: string): GameLink | null {
    const m = new RegExp(`^minecraft://connect\\?serverUrl=${HOST}(?:&serverPort=${PORT})?$`).exec(u);
    if (!m) return null;
    const s = server(m[1], m[2] ?? '19132');
    if (!s) return null;
    const [host, port] = s.address.split(':');
    return link({ program: 'minecraft', programName: 'Minecraft', game: 'Minecraft (Bedrock)', kind: 'join', url: `minecraft://connect?serverUrl=${host}&serverPort=${port}`, ...s });
}

const CM_JOIN_RE = /^(?:acmanager:\/\/|https:\/\/acstuff\.(?:club|ru)\/s\/q:)race\/online\/join\?([^#]*)$/;

/** Content Manager's join form only: `ip`, `httpPort` and, if the server has one, `plainPassword`. Nothing else. */
function contentManager(u: string): GameLink | null {
    const m = CM_JOIN_RE.exec(u);
    if (!m) return null;
    const q = new Map<string, string>();
    for (const part of m[1].split('&')) {
        const kv = /^(ip|httpPort|plainPassword)=([A-Za-z0-9._-]{1,253})$/.exec(part);
        if (!kv || q.has(kv[1])) return null;
        q.set(kv[1], kv[2]);
    }
    const ip = q.get('ip');
    const port = q.get('httpPort');
    const password = q.get('plainPassword');
    if (!ip || !port || !new RegExp(`^${PORT}$`).test(port) || (password?.length ?? 0) > 64) return null;
    const s = server(ip, port);
    if (!s) return null;
    const [host, p] = s.address.split(':');
    return link({
        program: 'contentmanager', programName: 'Content Manager', game: 'Assetto Corsa', kind: 'join',
        url: `acmanager://race/online/join?ip=${host}&httpPort=${p}${password ? `&plainPassword=${password}` : ''}`,
        password: !!password, ...s,
    });
}

function fivem(u: string): GameLink | null {
    const base = { program: 'fivem', programName: 'FiveM', game: 'FiveM', kind: 'join' } as const;
    const code = /^fivem:\/\/connect\/cfx\.re\/join\/([a-z0-9]{4,12})$/.exec(u);
    if (code) return link({ ...base, url: `fivem://connect/cfx.re/join/${code[1]}`, address: `cfx.re/join/${code[1]}` });
    const m = new RegExp(`^fivem://connect/${HOST}:${PORT}$`).exec(u);
    const s = m && server(m[1], m[2]);
    return s ? link({ ...base, url: `fivem://connect/${s.address}`, ...s }) : null;
}

/** A place, or one running copy of it. Never a person to follow, a private-server code or `launchData`. */
function roblox(u: string): GameLink | null {
    const m = /^roblox:\/\/placeId=([1-9][0-9]{0,18})(?:&gameInstanceId=([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}))?$/.exec(u);
    if (!m) return null;
    return link({
        program: 'roblox', programName: 'Roblox', game: 'Roblox', kind: m[2] ? 'join' : 'start',
        url: `roblox://placeId=${m[1]}${m[2] ? `&gameInstanceId=${m[2].toLowerCase()}` : ''}`, number: m[1],
    });
}

const PARSERS: ReadonlyArray<readonly [string, (u: string) => GameLink | null]> = [
    ['steam://', steam], ['minecraft://', minecraft], ['acmanager://', contentManager], ['fivem://', fivem], ['roblox://', roblox],
    ['https://acstuff.club/s/', contentManager], ['https://acstuff.ru/s/', contentManager],
];

/**
 * Whether this text is meant for a game program. Every https address of Content Manager's share sites but their bare front
 * page counts: their pages
 * hand whatever they were given to Content Manager (installs included), so only the join form, written exactly, is opened.
 * The site is read the way a browser reads it (`%61`, `\\`, capitals, a closing dot), never from the letters typed; the path
 * is not interpreted at all. An address that cannot be read counts too, and so is refused.
 */
export function isGameLinkLike(url: string): boolean {
    if (!url.toLowerCase().startsWith('https:')) return true;
    let u: URL;
    try { u = new URL(url); } catch { return true; }
    return /(?:^|\.)acstuff\.(?:club|ru)\.*$/.test(u.hostname.toLowerCase()) && !(u.pathname === '/' && !u.search && !u.hash);
}

/** The game link in `url`, rebuilt; null = not one of the shapes above. */
export function parseGameLink(url: unknown): GameLink | null {
    if (typeof url !== 'string' || url.length > GAME_LINK_MAX || !/^[\x21-\x7e]+$/.test(url)) return null;
    const p = PARSERS.find(([prefix]) => url.startsWith(prefix));
    return p ? p[1](url) : null;
}
