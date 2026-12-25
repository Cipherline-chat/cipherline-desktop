// App links read cleanly in chat (2026-12-15, contract §9.5): a message that is only app links shows only the chips;
// an app link inside words reads `cipherline.chat/app/…`, stays a link, and a click opens the app like the chip's
// Open (never the browser, never by itself). Ctrl+C still gives the whole link.
// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { Miniapps } from '@cipherline/shared';
import { stripBareCardLinks } from '../../utils/formatting/inviteLinks';
import { APP_LINK_SHORT, appLinkInText, expandCopiedLinks, shortenLinkText, shortLinkAnchorProps } from '../../utils/formatting/linkDisplay';
import { embedUrlsOf } from '../../utils/formatting/plainText';
import { embedKindOf } from '../../utils/formatting/embedKind';

// jsdom has no matchMedia; the chip's tile imports the motion module, which reads it at load.
vi.hoisted(() => {
    if (typeof window !== 'undefined' && !window.matchMedia) {
        (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} });
    }
});
const loadInstall = vi.fn();
vi.mock('../runtime/installData', () => ({ loadInstall: (...a: unknown[]) => loadInstall(...a) }));
const pushToast = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push: pushToast, dismiss: () => {} }) }));

import { AppLinkText } from '../cards/AppLinkChip';
import { _forgetMoveForTests } from '../cards/cardPress';
import { openAppLink } from '../cards/openAppLink';
import { registerMentionsLinks } from '../mentions/host';
import { registerMiniappNavigator } from '../cards/MiniappCardView';

const INSTALL = '3f1c2b9e-1111-4222-8333-444455556666';
const link = Miniapps.buildAppLink(INSTALL, 'Sign-up for Saturday', { form: 'f12' });
const other = Miniapps.buildAppLink('3f1c2b9e-1111-4222-8333-444455556667', 'Map vote', { form: 'f7' });
// Its title's base64url ends in `_`, which the URL grammar used to cut off as markup.
const underscore = Miniapps.buildAppLink(INSTALL, 'What should we play on Friday?', { form: 'f1' });

describe('a message that is only app links', () => {
    it('shows no text: the chip is the message', () => {
        expect(stripBareCardLinks(link)).toBe('');
        expect(stripBareCardLinks(`  ${link}\n`)).toBe('');
    });
    it('two app links on their own lines show two chips and no text', () => {
        expect(stripBareCardLinks(`${link}\n${other}`)).toBe('');
        expect(embedUrlsOf(`${link}\n${other}`).map(embedKindOf)).toEqual(['applink', 'applink']);
    });
    it('with an invite link too, both cards and no text', () => {
        expect(stripBareCardLinks(`https://cipherline.chat/invite/abc123 ${link}`)).toBe('');
    });
    it('a title ending in base64url `_` is read whole: one chip, no text', () => {
        expect(underscore.endsWith('_')).toBe(true);
        expect(embedUrlsOf(underscore)).toEqual([underscore]);
        expect(embedKindOf(embedUrlsOf(underscore)[0])).toBe('applink');
        expect(stripBareCardLinks(underscore)).toBe('');
        // Inside words too, and an ordinary link still loses a trailing `_` (positive control).
        expect(embedUrlsOf(`look ${underscore} now`)).toEqual([underscore]);
        expect(embedUrlsOf('see https://news.example/a_')).toEqual(['https://news.example/a']);
    });
});

describe('an app link that keeps its text', () => {
    it('inside words: the text stays (shown short when drawn)', () => {
        const t = `Fill this in by Friday: ${link}`;
        expect(stripBareCardLinks(t)).toBe(t);
    });
    it('in code, a spoiler, `<url>` or a quote: no chip, text stays', () => {
        for (const t of ['`' + link + '`', `||${link}||`, `<${link}>`, `> ${link}`]) {
            expect(stripBareCardLinks(t), t).toBe(t);
        }
    });
    it('a link with sentence punctuation after it is not a lone link', () => {
        expect(stripBareCardLinks(`${link}.`)).toBe(`${link}.`);
    });
    it('past the three-chip cap: the text stays, so nothing is lost', () => {
        const four = [link, other, underscore, Miniapps.buildAppLink(INSTALL, 'Fourth', { n: 4 })].join('\n');
        expect(stripBareCardLinks(four)).toBe(four);
    });
    it('a broken app link is an ordinary link and keeps its text', () => {
        const broken = `https://cipherline.chat/app/${INSTALL}#o=AA`;
        expect(stripBareCardLinks(broken)).toBe(broken);
        expect(shortenLinkText(broken).text).not.toBe(APP_LINK_SHORT);
    });
});

describe('how an app link reads in text', () => {
    it('reads cipherline.chat/app/… whatever its length; the title is never the link text', () => {
        expect(link.length).toBeGreaterThan(100);
        const r = shortenLinkText(link);
        expect(r).toEqual({ text: 'cipherline.chat/app/…', shortened: true, host: 'cipherline.chat' });
        expect(r.text).not.toContain('Sign-up');
    });
    it('sentence punctuation the URL grammar kept stays visible after the ellipsis', () => {
        expect(shortenLinkText(`${link}.`).text).toBe('cipherline.chat/app/….');
        expect(shortenLinkText(`${link}),`).text).toBe('cipherline.chat/app/…),');
        expect(appLinkInText(`${link}!?`)?.link.installId).toBe(INSTALL);
        expect(appLinkInText(`${link}*x`)).toBeNull();
        expect(appLinkInText('https://example.com/app/x')).toBeNull();
    });
    it('hover and screen readers get the title and the site, never base64; the full link rides for Ctrl+C', () => {
        const props = shortLinkAnchorProps(link, shortenLinkText(link));
        expect(props.title).toBe('Sign-up for Saturday · cipherline.chat');
        expect(props['aria-label']).toBe('Sign-up for Saturday · cipherline.chat');
        expect(props['data-full-url']).toBe(link);
    });
    it('a title cannot reorder the site name with bidi controls', () => {
        const sneaky = Miniapps.buildAppLink(INSTALL, 'Pay here ‮moc.live', { f: 1 });
        expect(shortLinkAnchorProps(sneaky, shortenLinkText(sneaky)).title).toBe('Pay here moc.live · cipherline.chat');
    });
    it('copying the short text gives the whole link back', () => {
        const shown = `Fill this in: ${shortenLinkText(link).text} thanks`;
        expect(expandCopiedLinks(shown, [{ full: link, fullySelected: true }])).toBe(`Fill this in: ${link} thanks`);
    });
});

describe('clicking an app link in text', () => {
    let el: HTMLElement; let root: Root;
    const opened: Array<{ serverId: string; installId: string }> = [];
    beforeEach(() => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        loadInstall.mockReset(); pushToast.mockReset(); opened.length = 0;
        registerMentionsLinks({
            channels: () => [], openChannel: () => false, openProfile: () => {},
            findApp: (id) => (id === INSTALL ? { serverId: 's1', serverName: 'Fusion', channelId: 'c1', appId: 'cl.forms', name: 'Forms' } : null),
        });
        registerMiniappNavigator((serverId, installId) => { opened.push({ serverId, installId }); return true; });
        el = document.createElement('div'); document.body.appendChild(el); root = createRoot(el);
    });
    afterEach(() => { _forgetMoveForTests(); act(() => root.unmount()); el.remove(); registerMentionsLinks(null); registerMiniappNavigator(null); });

    const click = async () => { await act(async () => { (el.querySelector('[role=link]') as HTMLElement).click(); }); };

    it('draws the short text as a focusable link, and nothing opens until it is clicked', () => {
        act(() => root.render(React.createElement(AppLinkText, { url: link, token: 'jwt' })));
        const a = el.querySelector('[role=link]') as HTMLElement;
        expect(a.textContent).toBe('cipherline.chat/app/…');
        expect(a.tabIndex).toBe(0);
        expect(a.getAttribute('data-full-url')).toBe(link);
        expect(loadInstall).not.toHaveBeenCalled();
        expect(opened).toEqual([]);
    });
    it('a click asks the API first, then opens the app with the link (like the chip)', async () => {
        loadInstall.mockResolvedValue({});
        act(() => root.render(React.createElement(AppLinkText, { url: link, token: 'jwt' })));
        await click();
        expect(loadInstall).toHaveBeenCalledWith('jwt', INSTALL);
        expect(opened).toEqual([{ serverId: 's1', installId: INSTALL }]);
        expect(pushToast).not.toHaveBeenCalled();
    });
    it('Enter opens it too (keyboard)', async () => {
        loadInstall.mockResolvedValue({});
        act(() => root.render(React.createElement(AppLinkText, { url: link, token: 'jwt' })));
        await act(async () => { (el.querySelector('[role=link]') as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
        expect(opened).toHaveLength(1);
    });
    it('pressed twice while the server was being shown: the second press, on a card that was drawn just then, does nothing', async () => {
        loadInstall.mockResolvedValue({});
        const draw = (key: string) => act(() => root.render(React.createElement(AppLinkText, { key, url: link, token: 'jwt' })));
        draw('in the DM');
        await click();
        expect(opened).toHaveLength(1);
        draw('in the server');
        await click();
        expect(opened).toHaveLength(1);
        // Once there was time to see it, it works.
        const now = performance.now();
        const clock = vi.spyOn(performance, 'now').mockReturnValue(now + 800);
        await click();
        clock.mockRestore();
        expect(opened).toHaveLength(2);
    });
    it('a refusal says "You can\'t open this app" and opens nothing', async () => {
        loadInstall.mockRejectedValue(new Error('403'));
        act(() => root.render(React.createElement(AppLinkText, { url: link, token: 'jwt' })));
        await click();
        expect(opened).toEqual([]);
        expect(pushToast).toHaveBeenCalledWith(expect.objectContaining({ message: 'You can\'t open this app' }));
    });
    it('an app in a server this member does not have: no request, the same notice', async () => {
        act(() => root.render(React.createElement(AppLinkText, { url: other, token: 'jwt' })));
        await click();
        expect(loadInstall).not.toHaveBeenCalled();
        expect(pushToast).toHaveBeenCalledTimes(1);
    });
    it('openAppLink without a session refuses', async () => {
        expect(await openAppLink(Miniapps.parseAppLink(link)!, null)).toBe(false);
        expect(loadInstall).not.toHaveBeenCalled();
    });
});
