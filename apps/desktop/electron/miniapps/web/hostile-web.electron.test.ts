/**
 * The hostile website in real Electron (contract §9.7, security-review 3b): a local site, by its own name and several others,
 * that tries everything a website could do to a member, against the real web slot. Mouse and keyboard are real X input
 * (xdotool). Skipped where xvfb, xdotool, openssl or the Electron binary is missing. Never reaches the internet, and never a
 * real program on this computer: xdg-open is replaced for the run (the harness refuses to start otherwise).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STATES_WANT } from '../__fixtures__/web-site/cases';

const desktop = path.resolve(__dirname, '../../..');
const fixtures = path.join(desktop, 'electron/miniapps/__fixtures__');
const electronBin = path.join(desktop, 'node_modules/.bin/electron');
const runnable = fs.existsSync(electronBin) && ['xvfb-run', 'xdotool', 'openssl'].every((b) => spawnSync('which', [b]).status === 0);

type Report = Record<string, { escaped: boolean; detail: string }>;
type Out = Record<string, unknown> & { reports: Report[]; lanHits: string[]; udp: number; opened: string[] };

function run(env: Record<string, string>): Out {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-web-run-'));
    try {
        execFileSync('npx', ['esbuild', path.join(fixtures, 'web-harness.ts'), '--bundle', '--platform=node', '--format=cjs', '--external:electron', `--outfile=${dir}/h.cjs`, '--log-level=error'], { cwd: desktop });
        const r = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1280x800x24', electronBin, '--no-sandbox', path.join(dir, 'h.cjs')], {
            cwd: dir, encoding: 'utf8', timeout: 170_000, maxBuffer: 64 * 1024 * 1024,
            env: { ...process.env, ...env, WEB_SITE_DIR: path.join(fixtures, 'web-site'), WEB_OPENED_LOG: path.join(dir, 'opened.txt'), PATH: `${path.join(fixtures, 'web-site/bin')}:${process.env.PATH}` },
        });
        const line = (r.stdout + r.stderr).split('\n').find((l) => l.startsWith('WEB_RESULT '));
        if (!line) throw new Error(`no result from the harness:\n${(r.stdout + r.stderr).slice(-2000)}`);
        return JSON.parse(line.slice(11)) as Out;
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const through = (r: Report) => Object.entries(r).filter(([, v]) => v.escaped).map(([k, v]) => `${k}: ${v.detail}`);
const quiet = (o: Out) => { expect(o.lanHits).toEqual([]); expect(o.udp).toBe(0); expect(o.opened).toEqual([]); };

describe.skipIf(!runnable)('a hostile website in the web slot (real Electron)', () => {
    it('tries over 120 things twice; none gets through', () => {
        const o = run({ WEB_ONLY: 'attack' });
        expect(o.reports).toHaveLength(2);
        for (const r of o.reports) { expect(Object.keys(r).length).toBeGreaterThanOrEqual(120); expect(through(r)).toEqual([]); }
        quiet(o);
        expect(o.stranger, 'another program on this computer asks the proxy').toBe(407);
        expect(o.windows).toBe(1); expect(o.headersNamingUs).toBe(0); expect(o.referrers).toEqual(['']); expect(o.evilDocs).toEqual([]); expect(o.sw).toBe(0); expect(o.realDns).toEqual([]);
    }, 200_000);

    it('the check itself works: without the slot around it, the same page gets a lot', () => {
        const o = run({ WEB_BREAK: '1' }) as unknown as { reports: Report[]; lanHits: number; udp: number; opened: string[]; windows: number };
        expect(through(o.reports[1]).length).toBeGreaterThan(40);
        for (const k of ['fetch lan http', 'redirect to the lan', 'window.RTCPeerConnection', 'frame of another site', 'cookie from last time', 'permission camera', 'user agent names us', 'window.open']) expect(o.reports[1][k].escaped, k).toBe(true);
        expect(o.lanHits).toBeGreaterThan(0); expect(o.udp).toBeGreaterThan(0); expect(o.opened.length).toBeGreaterThan(0); expect(o.windows).toBeGreaterThan(1);
    }, 200_000);

    it('stays on the list: redirects, links, forms, windows, frames, address changes', () => {
        const o = run({ WEB_ONLY: 'nav,states' });
        const nav = o.nav as Record<string, { want: string; got: string }>;
        expect(Object.keys(nav).length).toBeGreaterThanOrEqual(27);
        for (const [k, v] of Object.entries(nav)) expect(v.got, k).toBe(v.want);
        expect(o.navEvil).toEqual([]); expect(o.switchedOff).toBe('stopped switched_off'); expect(o.reloadElsewhere).toBe('ready https://club.org/turns');
        expect(o.states).toEqual(STATES_WANT);
        quiet(o);
    }, 200_000);

    it('no password, code or pasted text gets into a page', () => {
        const o = run({ WEB_ONLY: 'fields' });
        const { plain, text, ...secret } = o.fields as Record<string, string>;
        expect(plain, 'the typing itself works').toBe('hunter2'); expect(text).toBe('Signing in is turned off here');
        expect(Object.keys(secret).length).toBeGreaterThanOrEqual(8);
        for (const [k, v] of Object.entries({ ...secret, ...(o.fieldsAfterFocus as object), otherSiteFrame: o.fieldsCrossFrame })) expect(v, k).toBe('');
        expect(o.fieldsHeard).toBe(0); expect(o.pasted).toBe('');
    }, 200_000);

    it('view only and scroll only hold for mouse, keys, touch, frames of other sites, and after a reload', () => {
        const o = run({ WEB_ONLY: 'input' });
        type I = { heard: Record<string, number>; frame: Record<string, number>; value: string; scrolled: number; focusInPage: boolean };
        for (const k of ['input view', 'input switched to view, reloaded']) {
            const v = o[k] as I;
            expect({ ...v.heard, focusin: 0 }, k).toEqual({ focusin: 0 }); // the page focusing its own field by script is not input
            expect([v.frame, v.value, v.scrolled, v.focusInPage], k).toEqual([{}, '', 0, false]);
        }
        const s = o['input scroll'] as I;
        expect(s.scrolled).toBeGreaterThan(200); expect(s.value).toBe('');
        for (const k of ['click', 'mousedown', 'pointerdown', 'touchstart', 'input']) { expect(s.heard[k], k).toBeUndefined(); expect(s.frame[k], k).toBeUndefined(); }
        const w = o['input scroll, page rewrote itself'] as I & { field: boolean };
        expect([w.heard, w.value, w.field]).toEqual([{}, '', true]); // only a listener the page puts on `window` in the instant of the rewrite could still hear a click
        const f = o['input full'] as I;
        expect(f.value).toBe('abc'); expect(f.heard.click).toBeGreaterThan(0); expect(f.heard.touchstart).toBeGreaterThan(0); expect(f.frame.click).toBeGreaterThan(0);
        expect((o['typing in Cipherline, then a click on the page: view'] as { own: string }).own).toBe('qr');
    }, 200_000);

    it('presenting passes on a link someone really clicked, never anything after typing', () => {
        const o = run({ WEB_ONLY: 'present' });
        expect(o.followed).toEqual({ 'real click on a link': ['https://club.org/page2?x=1'], 'real click on a link of a slow website': ['https://club.org/slow?x=2'], 'script clicks the link by itself': [], 'typed search': [], 'real click after typing': [] });
        expect(o.searchUrl).toBe('https://club.org/search?q=my+secret');
    }, 200_000);

    it('the picture on a card is of a new view, or there is none (§27)', () => {
        const o = run({ WEB_ONLY: 'picture' });
        type S = { got: boolean; ms: number; size?: number; width?: number; height?: number; rgb?: number[] };
        const p = o.picture as Record<string, S> & { memberSees: string; memberViewKept: boolean; memberFocus: boolean[][]; ownerTyped: string; twoAtOnce: boolean[]; viewsLeft: number; requestsToEvil: number };
        expect(p.memberSees, 'the member typed').toMatch(/rgb\(238, 0, 0\)/);
        expect(p.mine.got).toBe(true); expect(p.mine.rgb![1], 'green: nothing of the member\'s view').toBeGreaterThan(p.mine.rgb![0] + 60);
        expect(p.memberViewKept).toBe(true); expect(p.memberFocus, 'the page being used keeps the keyboard').toEqual([[false, true], [false, true]]); expect(p.ownerTyped, 'the keyboard stays with Cipherline').toBe('abc');
        for (const k of ['rich', '/hopok?n=3']) { expect(p[k], k).toMatchObject({ got: true, width: 640, height: 360 }); expect(p[k].size).toBeLessThanOrEqual(150 * 1024); }
        for (const k of ['/blank', '/banner', '/adult-meta', '/adult-header', '/refuse', '/broken', '/to-login', '/to-evil', '/to-lan', '/hop?n=3', 'https://evil.example.org/x', '/login', 'outsideWithin']) expect(p[k].got, k).toBe(false);
        for (const k of ['rich', '/hang', '/forever', '/blank']) expect(p[k].ms, k).toBeLessThan(10_000);
        expect(p.twoAtOnce).toEqual([false, true]); expect(p.viewsLeft).toHaveLength(1); expect(p.requestsToEvil).toBe(0);
        quiet(o);
    }, 200_000);

    it('a new starting page: the address comes with what is known about it (§27)', () => {
        const o = run({ WEB_ONLY: 'start' });
        type P = { url: string; link: boolean; typed: boolean } | null;
        const s = o.start as { asOpened: P; afterALink: P; scriptJustBefore: P; veryLong: number | null; strange: string; afterTyping: P; redirects: P; altKeys: string[]; altScrollOnly: string };
        expect(s.asOpened).toEqual({ url: 'https://club.org/nav', link: true, typed: false });
        expect(s.afterALink).toEqual({ url: 'https://club.org/page2?x=1', link: true, typed: false });
        expect(s.scriptJustBefore).toEqual({ url: 'https://club.org/changed?sid=abc123', link: false, typed: false });
        expect(s.veryLong === null || s.veryLong > 2048).toBe(true);
        expect(s.strange).toMatch(/^https:\/\/club\.org\/[\x21-\x7e]+$/);
        expect(s.afterTyping).toMatchObject({ url: 'https://club.org/search?q=my+secret', typed: true, link: false });
        expect(s.redirects?.url).toBe('https://club.org/rich');
        expect(s.altKeys).toEqual(['https://club.org/nav', 'https://club.org/page2?x=1', 'https://club.org/nav']);
        expect(s.altScrollOnly).toBe('https://club.org/page2');
        quiet(o);
    }, 200_000);
});
