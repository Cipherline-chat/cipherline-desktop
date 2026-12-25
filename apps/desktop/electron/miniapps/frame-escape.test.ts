/** Full screen can always be left (contract §9.4): Esc typed into a frame is told to the window by the main process. */
import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';

vi.mock('electron', () => ({ app: {}, BrowserWindow: { fromWebContents: () => null }, ipcMain: {}, net: {}, protocol: {}, session: {}, webContents: {}, WebContentsView: class {} }));

import { installMemberSignals } from './register';

function press(focused: { parent: object | null; url: string } | null, key = 'Escape', open = true, extra: object = {}): string[] {
    const sent: string[] = [];
    const wc = Object.assign(new EventEmitter(), { focusedFrame: focused, send: (c: string) => { sent.push(c); } });
    installMemberSignals(wc as never, () => open);
    wc.emit('before-input-event', {}, { type: 'keyDown', key, ...extra });
    return sent;
}
const app = { parent: {}, url: 'clapp://abc/index.html' };
const player = { parent: {}, url: 'https://www.youtube-nocookie.com/embed/x' };

describe('miniapps:frame-escape', () => {
    it('is sent for an app (ours or an outside one) and for the video player', () => {
        expect(press(app)).toContain('miniapps:frame-escape');
        expect(press(player)).toContain('miniapps:frame-escape');
    });
    it('is not sent when the window itself has the keyboard, for another key, a held key, or with no app open', () => {
        expect(press({ parent: null, url: 'http://localhost/' })).not.toContain('miniapps:frame-escape');
        expect(press(app, 'a')).not.toContain('miniapps:frame-escape');
        expect(press(app, 'Escape', true, { isAutoRepeat: true })).not.toContain('miniapps:frame-escape');
        expect(press(app, 'Escape', false)).not.toContain('miniapps:frame-escape');
    });
});
