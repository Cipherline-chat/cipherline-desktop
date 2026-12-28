import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { nativeEndIsOwn, parseShareCaptureNotice, shareCaptureNoticeText } from './shareCaptureNotice';
import {
    __resetMediaSelfStopForTests, CAPTURE_FAILED_WINDOW_MS, classifyShareEnd, noteShareCaptureFailed, planShareAutoRestart, registerShareRestarter,
    shareCaptureFailedRecent, shareEndNotice, tryAutoRestartShare,
} from './mediaSelfStop';

const read = (p: string) => fs.readFileSync(path.join(__dirname, p), 'utf8');

describe('what the Windows host says about a capture', () => {
    it('knows its two codes and ignores anything else', () => {
        expect(parseShareCaptureNotice({ code: 'capture_fallback' })).toBe('capture_fallback');
        expect(parseShareCaptureNotice({ code: 'capture_failed' })).toBe('capture_failed');
        for (const x of [null, undefined, 'capture_failed', 7, {}, { code: 1 }, { code: 'something_newer' }]) expect(parseShareCaptureNotice(x)).toBeNull();
    });
    it('each is one plain text without technical words', () => {
        for (const c of ['capture_fallback', 'capture_failed'] as const) {
            const s = shareCaptureNoticeText(c);
            expect(s.length).toBeLessThan(140);
            expect(s).not.toMatch(/WGC|DXGI|GDI|D3D|encoder|frame|lock/i);
        }
        expect(shareEndNotice('capture_failed')).toBe(shareCaptureNoticeText('capture_failed'));
    });
});

describe('a share no capture method got a picture of', () => {
    beforeEach(__resetMediaSelfStopForTests);
    const ended = { roomConnected: true, deliberate: false, replacementPresent: false, sinceEndedMs: 3_000 };

    it('is not started again', () => {
        const restart = vi.fn();
        registerShareRestarter({ sourceId: () => 'screen:0:0', restart });
        noteShareCaptureFailed(1_000);
        const reason = classifyShareEnd({ ...ended, captureFailed: shareCaptureFailedRecent(4_000) });
        expect(reason).toBe('capture_failed');
        expect(planShareAutoRestart(reason, 'screen:0:0', [], 4_000)).toBe(false);
        expect(tryAutoRestartShare(reason, 4_000)).toBe(false);
        expect(restart).not.toHaveBeenCalled();
    });
    it('a capture Windows ended is still started again', () => {
        const restart = vi.fn();
        registerShareRestarter({ sourceId: () => 'screen:0:0', restart });
        const reason = classifyShareEnd({ ...ended, captureFailed: shareCaptureFailedRecent(4_000) });
        expect(reason).toBe('capture_ended');
        expect(tryAutoRestartShare(reason, 4_000)).toBe(true);
        expect(restart).toHaveBeenCalledTimes(1);
    });
    it('says nothing about a later share', () => {
        noteShareCaptureFailed(1_000);
        expect(shareCaptureFailedRecent(1_000 + CAPTURE_FAILED_WINDOW_MS)).toBe(false);
    });
    it('stopping, leaving or a new share is not a failure', () => {
        noteShareCaptureFailed(1_000);
        const captureFailed = shareCaptureFailedRecent(4_000);
        expect(classifyShareEnd({ ...ended, captureFailed, deliberate: true })).toBeNull();
        expect(classifyShareEnd({ ...ended, captureFailed, roomConnected: false })).toBeNull();
        expect(classifyShareEnd({ ...ended, captureFailed, replacementPresent: true })).toBeNull();
    });
});

describe('a hardware share that ends', () => {
    it('stays ended when its window closed or it was stopped, and goes the normal way otherwise', () => {
        for (const r of ['source_ended:source_closed', 'source_ended:', 'stopped']) expect(nativeEndIsOwn(r)).toBe(true);
        for (const r of ['source_ended:capture_failed', 'encoder_unavailable:encoder_open_timeout:nvenc_session', 'encoder_error:stalled', 'exit_1']) expect(nativeEndIsOwn(r)).toBe(false);
    });
});

describe('wiring', () => {
    const conf = read('../components/SidebarConference.tsx');
    it('the call listens for the host notice, shows it, and tells the guard', () => {
        expect(conf).toContain('window.electronAPI?.onShareCaptureNotice?.((raw) => {');
        expect(conf).toContain("if (code === 'capture_failed') noteShareCaptureFailed();");
        expect(conf).toContain('text: shareCaptureNoticeText(code)');
        expect(read('../components/call/LocalMediaStopGuard.tsx')).toContain('captureFailed: shareCaptureFailedRecent(now()),');
    });
    it('a failed hardware share asks the host again before the next one', () => {
        expect(conf).toContain('if (!ownEnd) forgetNextNativeShareAnswer();');
    });
    it('the shim passes it on, and the host sends the reason before the end', () => {
        expect(read('../../../desktop-host/shim/electron-api.js')).toContain("onShareCaptureNotice: on('cl:share-notice')");
        const host = read('../../../desktop-host/src/share_host.rs');
        const notice = host.indexOf('app2.emit("cl:share-notice"');
        expect(notice).toBeGreaterThan(0);
        expect(host.indexOf('app2.emit("cl:share-ended"')).toBeGreaterThan(notice);
    });
});
