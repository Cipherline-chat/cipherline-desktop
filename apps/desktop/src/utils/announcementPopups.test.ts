import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { decidePopup, parsePopups, popupParagraphs, popupVideoSrc, type PopupView } from './announcementPopups';

const p = (over: Partial<PopupView> = {}): PopupView => ({
    id: 'a', title: 'Hello', body: 'x', video: null, image_version: null, image_alt: null, buttons: [],
    color: 'info', icon: null, delay_seconds: 0, ends_at: null, ...over,
});

describe('decidePopup', () => {
    it('shows the first ready, not-closed pop-up in server order', () => {
        expect(decidePopup([p({ id: 'a' }), p({ id: 'b' })], [], 0)).toEqual({ kind: 'show', popup: p({ id: 'a' }) });
        expect(decidePopup([p({ id: 'a' }), p({ id: 'b' })], ['a'], 0)).toEqual({ kind: 'show', popup: p({ id: 'b' }) });
        expect(decidePopup([p({ id: 'a' })], new Set(['a']), 0)).toEqual({ kind: 'none' });
    });

    it('a new account waits delay_seconds of app time, and the wait does not block a ready one', () => {
        const delayed = p({ id: 'new', delay_seconds: 600 });
        expect(decidePopup([delayed], [], 0)).toEqual({ kind: 'wait', remainingMs: 600_000 });
        expect(decidePopup([delayed], [], 590_000)).toEqual({ kind: 'wait', remainingMs: 10_000 });
        expect(decidePopup([delayed], [], 600_000)).toEqual({ kind: 'show', popup: delayed });
        expect(decidePopup([delayed, p({ id: 'ready' })], [], 0)).toMatchObject({ kind: 'show', popup: { id: 'ready' } });
    });

    it('an ended pop-up is not shown even if the list is stale', () => {
        const now = Date.parse('2026-12-12T18:00:00Z');
        expect(decidePopup([p({ ends_at: '2026-12-12T17:59:59Z' })], [], 0, now)).toEqual({ kind: 'none' });
    });
});

describe('parsePopups (defensive)', () => {
    it('drops malformed entries and non-https buttons; rejects a bad video id', () => {
        const out = parsePopups({ popups: [
            { id: 'ok', title: 'T', video: { id: 'jNQXAC9IVRw', start: 3, short: true },
              buttons: [{ label: 'a', url: 'https://cipherline.chat' }, { label: 'b', url: 'javascript:alert(1)' }], delay_seconds: 600 },
            { id: 'bad-video', title: 'T', video: { id: '"><script>' } },
            { title: 'no id' },
            null,
        ] });
        expect(out.map((x) => x.id)).toEqual(['ok', 'bad-video']);
        expect(out[0].video).toEqual({ id: 'jNQXAC9IVRw', start: 3, short: true });
        expect(out[0].buttons).toEqual([{ label: 'a', url: 'https://cipherline.chat', style: 'secondary' }]);
        expect(out[0].delay_seconds).toBe(600);
        expect(out[1].video).toBeNull();
        expect(parsePopups(null)).toEqual([]);
        expect(parsePopups({ popups: 'x' })).toEqual([]);
    });
});

describe('content', () => {
    it('paragraphs split on blank lines; plain text only', () => {
        expect(popupParagraphs('one\ntwo\n\n\nthree')).toEqual(['one\ntwo', 'three']);
        expect(popupParagraphs(null)).toEqual([]);
    });

    it('the player is youtube-nocookie, built from the id only', () => {
        const u = new URL(popupVideoSrc({ id: 'jNQXAC9IVRw', start: 42, short: false }, 'http://127.0.0.1:42917'));
        expect(u.origin + u.pathname).toBe('https://www.youtube-nocookie.com/embed/jNQXAC9IVRw');
        expect(u.searchParams.get('start')).toBe('42');
        expect(u.searchParams.get('autoplay')).toBe('1');
    });

    it('the dialog renders text as text (no innerHTML) and mounts the player only after Play', () => {
        const src = fs.readFileSync(path.join(__dirname, '..', 'components', 'announcementPopup', 'AnnouncementPopupDialog.tsx'), 'utf8');
        expect(src).not.toMatch(/dangerouslySetInnerHTML/);
        expect(src).toMatch(/\{playing \? \(\s*<iframe/);
        expect(src).toMatch(/popupVideoSrc\(v, /);
    });

    it('the host is mounted in the signed-in app with the calm-moment gate', () => {
        const dash = fs.readFileSync(path.join(__dirname, '..', 'components', 'Dashboard.tsx'), 'utf8');
        const m = /<AnnouncementPopupHost[\s\S]*?\/>/.exec(dash);
        expect(m).not.toBeNull();
        for (const gate of ['appHydrated', '!screenLock.isLocked', '!activeCall', '!globalIncomingCall', '!onboarding.active', '!settingsOpen']) {
            expect(m![0]).toContain(gate);
        }
    });
});
