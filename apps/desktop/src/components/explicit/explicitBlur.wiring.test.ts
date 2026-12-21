/**
 * Wiring (D3a, owner 2026-11-28: "it needs to be the person sending it, is when the check happens, not the viewer"). The SENDER classifies once,
 * at send / upload; viewers act only on the label inside the content. Source-scan tests, the same style as the repo's other *.wiring.test.ts.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const SRC = path.resolve(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const before = (src: string, a: string, b: string) => { expect(src.indexOf(a)).toBeGreaterThan(-1); expect(src.indexOf(b)).toBeGreaterThan(-1); expect(src.indexOf(a)).toBeLessThan(src.indexOf(b)); };

/** Every .ts/.tsx under src/ that is not a test, harness or the classifier's own folders. */
function renderSources(): string[] {
    const out: string[] = [];
    const walk = (dir: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
            if (/\.(ts|tsx)$/.test(e.name) && !/\.(test|spec)\.(ts|tsx)$/.test(e.name)) out.push(p);
        }
    };
    walk(SRC);
    return out;
}

describe('NOBODY classifies on the viewer\'s device (the model is loaded only by a sender, at send / upload)', () => {
    // The only places allowed to import the classifier client / worker: the classifier's own folder, and the three SENDER-side gates.
    const SENDER_SIDE = new Set([
        path.join('utils', 'explicitBlur', 'client.ts'),
        path.join('utils', 'explicitBlur', 'sharedAssetGate.ts'),
    ]);
    it('no render component, hook or view imports the classifier client or the worker', () => {
        const offenders: string[] = [];
        for (const f of renderSources()) {
            const rel = path.relative(SRC, f);
            if (SENDER_SIDE.has(rel) || rel.startsWith(path.join('utils', 'explicitBlur')) || rel.startsWith('workers')) continue;
            const src = fs.readFileSync(f, 'utf8');
            if (/from ['"][^'"]*explicitBlur\/client['"]|explicitImage\.worker|from ['"][^'"]*explicitBlur\/sharedAssetGate['"]/.test(src)) offenders.push(rel);
        }
        // The sender-side call sites (an upload / send path) are the ONLY other importers of the gate.
        const allowedGateUsers = [
            'components/ChatPane.tsx', 'components/CreateGroupModal.tsx', 'components/GroupSettingsModal.tsx', 'components/server/CreateServerModal.tsx',
            'components/server/ServerSettingsModal.tsx', 'components/stickers/ServerStickersTab.tsx', 'components/server/roles/RoleIconPicker.tsx',
            'components/explicit/useIdentityImageGate.ts', 'components/onboarding/OnboardingHost.tsx', 'components/onboarding/steps/ProfileStep.tsx',
            'utils/personalEmoji/service.ts',
            'utils/apps/appImageUpload.ts', // bot icon/banner upload only (contract 9.5.e); the viewer half is appImages.ts
        ].map(p => path.normalize(p));
        expect(offenders.filter(o => !allowedGateUsers.includes(o))).toEqual([]);
    });

    it('the verdict hook does no image work at all: no classifier, no decode, no pending state, only the sender\'s label', () => {
        const h = read('components/explicit/useExplicitVerdict.ts');
        expect(h).not.toMatch(/explicitClassifier|classify\w*\(|createImageBitmap|fetch\(|useEffect|useState/);
        expect(h).not.toMatch(/'pending'|'unchecked'/);
        expect(h).toMatch(/o\.label/);
    });

    it('avatars, banners, server icons, emojis and stickers render with NO explicit hook at all (they were refused at upload)', () => {
        for (const f of ['components/EncryptedAvatar.tsx', 'components/Banner.tsx', 'components/server/ServerIcon.tsx', 'components/server/EmojiImage.tsx', 'components/PersonalEmoji.tsx', 'components/stickers/StickerImage.tsx']) {
            expect(read(f)).not.toMatch(/useExplicitVerdict|useSharedAssetBlur|explicitClassifier|ExplicitGuard/);
        }
    });

    it('the model is not warmed at launch or on render: warm() has no caller outside the classifier folder', () => {
        const callers = renderSources().filter(f => /\.warm\(\)/.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative(SRC, f));
        expect(callers.filter(c => !c.startsWith(path.join('utils', 'explicitBlur')))).toEqual([]);
    });
});

describe('the ONE viewer-side check: bot pictures (owner 2026-12-11, "yes viewers should recheck")', () => {
    it('only the bot message body uses it; members\' pictures, avatars, stickers and GIFs stay sender-only', () => {
        const users = renderSources().map(f => path.relative(SRC, f))
            .filter(rel => !rel.startsWith(path.join('utils', 'explicitBlur')))
            .filter(rel => /from ['"][^'"]*explicitBlur\/botPictureCheck['"]/.test(fs.readFileSync(path.join(SRC, rel), 'utf8')));
        expect(users).toEqual([path.normalize('components/apps/AppMessageBody.tsx')]);
    });

    it('it runs only where the filter acts, uses the members\' frame model, and never weakens the bot\'s label', () => {
        const b = read('utils/explicitBlur/botPictureCheck.ts');
        expect(b).toMatch(/classifyFramesUrl\(url/);
        expect(b).toMatch(/labelFor\(/);
        expect(b).toMatch(/if \(!isLocalImageUrl\(url\)\) return null;/);
        expect(b).toMatch(/stricterLabel\(botLabel, mine\.label\)/);
        const a = read('components/apps/AppMessageBody.tsx');
        expect(a).toMatch(/useExplicitActsHere\('media'\)/);
        expect(a).toMatch(/useBotPictureLabel\(key, [^,]+, image\?\.explicit \?\? null, acts && !!image\)/);
        expect(a).toMatch(/<ExplicitGuard label=\{label\} pending=\{pending\}/);
    });
});

describe('viewers act on the sender\'s label', () => {
    it('attachments (images, GIFs), stickers and KLIPY GIFs are wrapped in the guard with the label read from the message content', () => {
        expect(read('components/FileViewer.tsx')).toMatch(/<ExplicitGuard label=\{explicitLabel\} cacheKey=/);
        expect(read('components/stickers/StickerMessage.tsx')).toMatch(/<ExplicitGuard label=\{explicitLabel\}/);
        const c = read('components/ChatPane.tsx');
        expect(c).toMatch(/explicitLabel=\{explicitLabelOf\(msg\.content\)\}/);
        expect(c).toMatch(/<ExplicitGuard label=\{explicitLabelOf\(msg\.content\)\}[^>]*><KlipyGifEmbed/);
    });

    it('the Dashboard provides the scope, the viewer\'s own id and the server\'s Blur / Block ask', () => {
        const d = read('components/Dashboard.tsx');
        expect(d).toMatch(/<ExplicitViewContext\.Provider value=\{explicitView\}>/);
        expect(d).toMatch(/serverForcesBlur: makeServerForcesBlur\(peekRuntime\)/);
        expect(d).toMatch(/serverBlocksExplicit: makeServerBlocksExplicit\(peekRuntime\)/);
        expect(d).toMatch(/useRulesRevision\(/);
    });

    it('the one-time "isn\'t working on this device" notice is mounted, and fired by a SENDER-side gate that got no verdict', () => {
        expect(read('components/Dashboard.tsx')).toContain('useExplicitUnavailableNotice();');
        expect(read('utils/explicitBlur/sharedAssetGate.ts')).toMatch(/reportClassifierUnavailable/);
    });
});

describe('the sender classifies once, before sending', () => {
    it('chat attachments carry the label (DM and channel, one instant-send path), computed before the content is built', () => {
        const c = read('components/ChatPane.tsx');
        // Library GIFs and every other attachment: labelled from the bytes in hand, inside the delivery job.
        expect((c.match(/const labelP = explicitLabelField\(file\);/g) ?? []).length).toBe(2);
        expect(c).toMatch(/\.\.\.\(await labelP\),\n {16}\} as ClientContent;/);
    });

    it('stickers and KLIPY GIFs are labelled by the sender too, and a Block server refuses an explicit one', () => {
        const c = read('components/ChatPane.tsx');
        expect(c).toContain("explicitLabelForKey(`sticker:${ref.source}:${ref.id}`");
        expect(c).toContain("explicitLabelForKey(`klipy:${clean.slug}`");
        expect((c.match(/=== 'explicit' && explicitSendBlocked\(\)/g) ?? []).length).toBe(2);
        // A GIF from the device library is refused before its bytes are uploaded.
        expect(c).toContain("if (explicitSendBlocked() && (await labelP).explicit === 'explicit') return refused();");
        expect(c).toMatch(/\.\.\.\(stickerLabel \? \{ explicit: stickerLabel \} : \{\}\)/);
        // Unlabelled returns the very same object, so the instantly-shown row is only patched when a label was added.
        expect(c).toMatch(/return stickerLabel \? \{ \.\.\.content, .*\} as ClientContent : content;/);
        expect(c).toMatch(/return label \? \{ \.\.\.content, explicit: label \} as ClientContent : content;/);
    });

    it('a Block server refuses a picture the sender\'s device labels explicit, before anything else in the send runs; there is no "Use anyway"', () => {
        const c = read('components/ChatPane.tsx');
        // Instant send: the check runs inside the file's own delivery job, BEFORE its encrypt + upload (nothing leaves the device).
        const fn = c.slice(c.indexOf('const sendAttachmentInstant = '), c.indexOf('     * Send a sticker (utils/stickers/wire.ts)'));
        before(fn, "if (explicitSendBlocked() && (await labelP).explicit === 'explicit') {", 'encryptAndUploadFile(file, target');
        expect(fn).toContain('return null;'); // refused: the shown row is taken back, nothing is sent
        expect(c).not.toMatch(/useExplicitUploadCheck|gateForcedUploads|checkBeforeUpload|uploadWarning/);
        expect(c).toMatch(/serverBlocksExplicit\?\.\(activeChannel\.server_id, activeChannel\.channel_id\)/);
    });

    it('every picture everyone sees is checked and REFUSED (no "Use anyway") before it is uploaded: avatar, banner, server icon / banner, group, role, onboarding, Discord import', () => {
        const pp = read('components/settings/panes/ProfilePane.tsx');
        before(pp, 'await identityImageAllowed(blob)', "void saveImage('avatar', blob)");
        const ss = read('components/server/ServerSettingsModal.tsx');
        before(ss, 'await identityImageAllowed(blob)', 'await uploadEncryptedFile(');
        before(read('components/CreateGroupModal.tsx'), 'await identityImageAllowed(blob)', 'setAvatarBlob(blob)');
        before(read('components/GroupSettingsModal.tsx'), 'await identityImageAllowed(blob)', 'setAvatarFile(blob)');
        expect((read('components/onboarding/OnboardingHost.tsx').match(/await assertIdentityImageAllowed\(blob\)/g) ?? []).length).toBe(2);
        before(read('components/server/CreateServerModal.tsx'), 'await assertIdentityImageAllowed(blob)', 'return rawUploadIcon(blob)');
        before(read('components/server/roles/RoleIconPicker.tsx'), 'await assertIdentityImageAllowed(file)', 'await uploadEncryptedFile(');
        before(read('utils/discordImport/runner.ts'), 'await deps.isExplicitAsset?.(prepared.blob)', 'await deps.upload(prepared.blob');
        expect(read('components/server/CreateServerModal.tsx')).toContain('isExplicitAsset: (blob) => sharedAssetLooksExplicit(blob)');
        expect(read('utils/explicitBlur/sharedAssetGate.ts')).not.toMatch(/loadExplicitBlurSettings|shouldCheckUpload/);
    });

    it('emojis and stickers: every upload path is gated (server: before the upload; personal: at the library add)', () => {
        const ms = read('components/server/ServerSettingsModal.tsx');
        expect((ms.match(/await assertSharedAssetAllowed\(/g) ?? []).length).toBe(2);
        const st = read('components/stickers/ServerStickersTab.tsx');
        expect((st.match(/await assertSharedAssetAllowed\(/g) ?? []).length).toBe(2);
        before(st, "await assertSharedAssetAllowed(pending.file, 'sticker')", 'await uploadEncryptedFile(');
        const svc = read('utils/personalEmoji/service.ts');
        before(svc, 'await this.gate(bytes, mime)', 'await this.store.put(id, bytes');
    });
});

describe('settings and the model', () => {
    it('Privacy & safety renders the setting', () => {
        expect(read('components/PrivacySettings.tsx')).toContain('<ExplicitBlurSettings />');
    });

    it('the model ships inside the app: bundled weights exist and nothing points at a CDN', () => {
        const pub = path.resolve(SRC, '..', 'public', 'nsfw');
        expect(fs.existsSync(path.join(pub, 'model.json'))).toBe(true);
        const manifest = JSON.parse(fs.readFileSync(path.join(pub, 'model.json'), 'utf8')).weightsManifest[0].paths as string[];
        for (const f of manifest) expect(fs.existsSync(path.join(pub, f))).toBe(true);
        expect(fs.statSync(path.join(pub, manifest[0])).size).toBeLessThan(4 * 1024 * 1024);
        const client = read('utils/explicitBlur/client.ts');
        expect(client).toContain("new URL('nsfw/model.json', document.baseURI)");
        expect(client + read('workers/explicitImage.worker.ts')).not.toMatch(/https?:\/\/[a-z]/i);
    });
});
