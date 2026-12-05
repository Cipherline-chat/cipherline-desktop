/**
 * The member context menu's "Moderate" section (SPEC 1.3) and the call sites of the one dialog, asserted from
 * source: ServerContextPanel is far too large to mount in a unit test.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8');
const panel = read('ServerContextPanel.tsx');
const settings = read('ServerSettingsModal.tsx');
const members = read('members/ServerMembersPage.tsx');
const moderation = read('ServerModerationTab.tsx');

describe('Moderate section of the member menu', () => {
    it('has a section header and Warn, Time out, Kick, Ban and Mod history, in that order', () => {
        const at = panel.indexOf('// ── Moderate: one section');
        expect(at).toBeGreaterThan(-1);
        const block = panel.slice(at, at + 3600);
        const order = ["className=\"mk-menu-label\"", "label: 'Warn…'", "label: 'Time out…'", 'Kick ${displayName}…', 'Ban ${displayName}…', "label: 'Mod history'"].map(t => block.indexOf(t));
        expect(order.every(i => i > -1)).toBe(true);
        expect([...order].sort((a, b) => a - b)).toEqual(order);
    });

    it('Kick and Ban stay danger rows, every item opens the SAME dialog, and none posts by itself', () => {
        const block = panel.slice(panel.indexOf('// ── Moderate: one section'), panel.indexOf('// ── Moderate: one section') + 3600);
        expect((block.match(/setMemberAction\(/g) ?? []).length).toBe(4);
        expect(block).not.toMatch(/axios\.post/);
        expect(block.match(/danger: true/g)?.length).toBe(2);
    });

    it('is only for moderators acting on someone else who is not the owner', () => {
        expect(panel).toMatch(/\(canKick \|\| canBan \|\| canTimeout\) && !isSelf && !isOwner/);
    });
});

describe('one dialog everywhere', () => {
    it('the member menu, the Members tab and the report rows all open ModerateMemberDialog; the old dialog is gone', () => {
        for (const src of [panel, members, moderation]) expect(src).toContain('<ModerateMemberDialog');
        for (const src of [panel, members, settings, moderation]) expect(src).not.toContain('MemberActionDialog');
    });

    it('the Members tab no longer has the inline "Mute" minutes box', () => {
        for (const src of [settings, members]) {
            expect(src).not.toContain('muteMins');
            expect(src).not.toContain('>Mute</ClButton>');
        }
        // The row menu names each action instead of one "Moderate…" button.
        for (const label of ['>Warn…<', "'Time out…'", '>Kick…<', '>Ban…<']) expect(members).toContain(label);
    });
});

describe('End timeout and the timed-out member (closeout)', () => {
    const chat = readFileSync(join(__dirname, '..', '..', 'ChatPane.tsx'), 'utf8');
    it('the Members tab offers End timeout only to a MUTE_MEMBERS holder, only while muted_until is in the future, and opens the dialog on the confirmation', () => {
        expect(members).toContain('const tOut = timedOutUntil(m, now) !== null;');
        expect(members).toMatch(/\{act && tOut && canEndTimeout\(myPermissions, isOwner\) && <ClMenuItem[\s\S]{0,80}?onSelect=\{\(\) => \{ close\(\); setMemberAction\(\{ action: 'timeout', member: m, endTimeout: true \}\)/);
        expect(members).toContain('endTimeoutFirst={memberAction.endTimeout}');
        expect(members).toContain('timedOutUntil={memberAction.member.muted_until}');
    });
    it('the chat keeps Delete on your own messages during a timeout and hides Edit (the server is authoritative)', () => {
        // Your own message, or an imported one you claimed (claude/discord-import-own-delete-2026-12-03).
        expect(chat).toMatch(/earlyComposerState\.kind === 'timeout' && \(isMe \|\| isClaimantRow\) && \(\s*<MsgBarBtn\s+icon=\{<Trash2 \/>\}/);
        expect(chat).toContain("timedOut: earlyComposerState.kind === 'timeout'");
    });
});
