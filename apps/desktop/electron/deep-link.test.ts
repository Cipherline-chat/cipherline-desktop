import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseInviteUrl, parseInviteSecretFromUrl, parseReferralUrl, parseThemeDeepLink, parseDiscoverUrl, extractDeepLinkFromArgv, externalUrlToOpen, THEME_DEEP_LINK_CODE_MAX } from './deep-link';

describe('deep links (E-11)', () => {
    it('refuses codes outside the invite charset, oversized links and decorated URLs', () => {
        for (const bad of [
            'cipherline://invite/', 'cipherline://invite/ab', 'cipherline://invite/<script>', 'cipherline://invite/a%20b',
            'cipherline://invite/abc/def', 'cipherline://invite/abcd?x=1', 'cipherline://invite/abcd#x',
            `cipherline://invite/${'a'.repeat(65)}`, `cipherline://invite/${'a'.repeat(600)}`,
            'cipherline://invite/..%2F..%2Fx', 'https://cipherline.chat/invite/abcd', 'cipherline://other/abcd',
            'cipherline://user:pw@invite/abcd', null, 42,
        ]) {
            expect(parseInviteUrl(bad), String(bad)).toBeNull();
        }
        expect(parseReferralUrl('cipherline://ref/ab"cd')).toBeNull();
    });

    it('positive control: real invite and referral links still parse', () => {
        expect(parseInviteUrl('cipherline://invite/Ab3_-xY9zQk')).toBe('Ab3_-xY9zQk');
        expect(parseInviteUrl('cipherline://invite/Ab3_-xY9zQk/')).toBe('Ab3_-xY9zQk');
        expect(parseReferralUrl('cipherline://ref/a1b2c3d4')).toBe('A1B2C3D4');
    });

    it('argv: only a clean URL argument is taken; switches are never interpreted', () => {
        expect(extractDeepLinkFromArgv(['Cipherline.exe', '--', 'cipherline://invite/abcd'])).toBe('cipherline://invite/abcd');
        expect(extractDeepLinkFromArgv(['Cipherline.exe', 'cipherline://invite/ab" --gpu-launcher="x'])).toBeNull();
        expect(extractDeepLinkFromArgv(['Cipherline.exe', '--gpu-launcher=cipherline://x'])).toBeNull();
        expect(extractDeepLinkFromArgv(['Cipherline.exe'])).toBeNull();
    });

    it('open-external launches the parsed href, https/mailto only', () => {
        expect(externalUrlToOpen('https://cipherline.chat/a b')).toBe('https://cipherline.chat/a%20b');
        expect(externalUrlToOpen('HTTPS://Cipherline.Chat/x')).toBe('https://cipherline.chat/x');
        expect(externalUrlToOpen('mailto:support@cipherline.chat')).toBe('mailto:support@cipherline.chat');
        for (const bad of ['http://cipherline.chat', 'file:///etc/passwd', 'javascript:alert(1)', 'ms-settings:', 'https://u:p@evil.example/', '', 3]) {
            expect(externalUrlToOpen(bad), String(bad)).toBeNull();
        }
    });

    it('main.ts uses these helpers and opens the parsed href', () => {
        const main = fs.readFileSync(path.join(__dirname, 'main.ts'), 'utf8');
        expect(main).toContain("from './deep-link'");
        expect(main).not.toMatch(/^function parseInviteUrl/m);
        const i = main.indexOf("ipcMain.handle('shell:open-external'");
        const body = main.slice(i, i + 250);
        expect(body).toContain('externalUrlToOpen(url)');
        expect(body).toContain('shell.openExternal(href)');
    });

    it('theme links: shape only (prefix, base64url, length); main never decodes a theme', () => {
        const code = 'clth1.eyJ2IjoxLCJuYW1lIjoiT2NlYW4ifQ';
        expect(parseThemeDeepLink(`cipherline://theme#${code}`)).toBe(code);
        expect(parseThemeDeepLink(`cipherline://theme/#${code}`)).toBe(code);
        for (const bad of [
            'cipherline://theme#', 'cipherline://theme#clth1.', 'cipherline://theme#clth2.abcd', 'cipherline://theme#CLTH1.abcd',
            `cipherline://theme#${code}?x=1`, `cipherline://theme#${code} --x`, `cipherline://theme#${code}"`,
            `cipherline://theme?c=${code}`, `cipherline://invite#${code}`, `https://cipherline.chat/theme#${code}`,
            `cipherline://theme#clth1.${'A'.repeat(THEME_DEEP_LINK_CODE_MAX)}`, null, 7,
        ]) expect(parseThemeDeepLink(bad), String(bad)).toBeNull();
        // A theme link is not an invite / referral.
        expect(parseInviteUrl(`cipherline://theme#${code}`)).toBeNull();
    });

    it('argv: a theme link longer than the invite cap is still taken, an oversized one is not', () => {
        const long = `cipherline://theme#clth1.${'A'.repeat(600)}`;
        expect(extractDeepLinkFromArgv(['Cipherline.exe', long])).toBe(long);
        expect(extractDeepLinkFromArgv(['Cipherline.exe', `cipherline://theme#clth1.${'A'.repeat(1100)}`])).toBeNull();
        expect(extractDeepLinkFromArgv(['Cipherline.exe', `cipherline://invite/${'a'.repeat(600)}`])).toBeNull();
    });

    it('main.ts routes theme links in all four places (cold start, open-url, second instance, handoff)', () => {
        const main = fs.readFileSync(path.join(__dirname, 'main.ts'), 'utf8');
        expect(main.match(/parseThemeDeepLink\(/g)?.length).toBeGreaterThanOrEqual(4);
        expect(main).toContain("ipcMain.handle('deep-link:get-pending-theme'");
        expect(main).toContain("webContents.send('deep-link:theme', code)");
    });

    it('discover links: only a real page name reaches the renderer', () => {
        expect(parseDiscoverUrl('cipherline://discover/retro-games')).toBe('retro-games');
        expect(parseDiscoverUrl('cipherline://discover/abc/')).toBe('abc');
        for (const bad of [
            'cipherline://discover/', 'cipherline://discover/ab', 'cipherline://discover/Retro', 'cipherline://discover/-abc',
            'cipherline://discover/abc-', 'cipherline://discover/a_b_c', 'cipherline://discover/abc?x=1', 'cipherline://discover/abc#k=1',
            'cipherline://discover/abc/def', `cipherline://discover/${'a'.repeat(33)}`, 'cipherline://invite/abcd', 'https://cipherline.chat/s/abc',
            'cipherline://user:pw@discover/abc', null, 1,
        ]) expect(parseDiscoverUrl(bad), String(bad)).toBeNull();
    });

    it('invite links may carry exactly one strictly formed #k= secret (review S2)', () => {
        const k = 'MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM';
        expect(parseInviteUrl(`cipherline://invite/abcd1234#k=${k}`)).toBe('abcd1234');
        expect(parseInviteSecretFromUrl(`cipherline://invite/abcd1234#k=${k}`)).toBe(k);
        expect(parseInviteSecretFromUrl('cipherline://invite/abcd1234')).toBeNull();
        for (const bad of [`#k=${k}x`, `#k=${k.slice(1)}`, `#k=${k}=`, `#x=1`, `#k=${k}&a=1`, '#k=']) {
            expect(parseInviteUrl(`cipherline://invite/abcd1234${bad}`), bad).toBeNull();
            expect(parseInviteSecretFromUrl(`cipherline://invite/abcd1234${bad}`), bad).toBeNull();
        }
        // referral links still take no fragment at all
        expect(parseReferralUrl(`cipherline://ref/abcd1234#k=${k}`)).toBeNull();
    });
});
