import { describe, it, expect, vi } from 'vitest';
import { newRunState, runStructureImport, type Progress, type RunInput, type RunnerDeps } from './runner';
import type { ModerationApplyDeps } from './moderationApply';
import type { GuildSnapshot } from './types';
import { buildSnapshot } from '../../../electron/discord-import/snapshot';
import { mockBans, mockChannels, mockGuild, mockMembers } from '../../../electron/discord-import/__fixtures__/mock-guild';
import { mockAutomodRules, mockModerationGuildFields } from '../../../electron/discord-import/__fixtures__/mock-automod';

const snap = (automod: unknown, over: Record<string, unknown> = {}): GuildSnapshot =>
    buildSnapshot({ ...mockGuild(), ...mockModerationGuildFields(), ...over } as never, mockChannels() as never, { members: mockMembers() as never, bans: mockBans() as never, automod: automod as never }).snapshot as unknown as GuildSnapshot;

const input = (snapshot: GuildSnapshot): RunInput => ({ snapshot, serverName: 'Pixel Farm', description: null, includeImages: false, includeEmojis: false, includeStickers: false });

function setup(over: Partial<RunnerDeps> = {}, mod: Partial<ModerationApplyDeps> = {}) {
    const log: string[] = [];
    const moderation: ModerationApplyDeps = {
        preflight: vi.fn(async () => []),
        publishRules: vi.fn(async () => { log.push('publish'); return { ok: true as const }; }),
        putSafety: vi.fn(async () => { log.push('safety'); return { ok: true as const }; }),
        ...mod,
    };
    const deps: RunnerDeps = {
        fetchImage: vi.fn(), prepareImage: vi.fn(), upload: vi.fn(),
        importGuild: vi.fn(async () => {
            log.push('import');
            return { server_id: 'srv-1', name: 'Pixel Farm', role_refs: { 'r:2': 'role-mod', 'r:3': 'role-owner' }, channel_refs: { 'c:4': 'chan-modchat', 'c:8': 'chan-general' } };
        }),
        listEmojiNames: vi.fn(async () => []), createEmoji: vi.fn(),
        moderationDeps: vi.fn((sid: string) => { log.push(`deps:${sid}`); return moderation; }),
        sleep: async () => undefined,
        ...over,
    };
    return { deps, log, moderation };
}
const run = (deps: RunnerDeps, snapshot: GuildSnapshot, state = newRunState(), progress: Progress[] = []) =>
    runStructureImport(deps, input(snapshot), state, p => progress.push(p), new AbortController().signal);

describe('runStructureImport: moderation step', () => {
    it('runs AFTER the server exists, with the new server\'s ids, and its lines land in the report', async () => {
        const { deps, log } = setup();
        const progress: Progress[] = [];
        const rep = await run(deps, snap(mockAutomodRules()), newRunState(), progress);
        expect(log).toEqual(['import', 'deps:srv-1', 'publish', 'safety']);
        expect(rep.moderation).toMatchObject({ rules: 'done', safety: 'done' });
        expect(rep.notes.join('\n')).toMatch(/signed on this device and published/);
        expect(progress.some(p => p.step === 'moderation')).toBe(true);
    });

    it('what did not come over is in the report, once each, not only in the preview', async () => {
        const { deps } = setup();
        const rep = await run(deps, snap(mockAutomodRules()));
        const notes = rep.notes.join('\n');
        expect(notes).toMatch(/Bad names.*member names.*moderator.s device/s);
        expect(notes).toMatch(/Two-factor sign-in for moderators/);
        expect(notes).toMatch(/Membership screening/);
        expect(new Set(rep.notes).size).toBe(rep.notes.length);
    });

    it('a host without the moderation wiring (an older host) says the settings were not copied', async () => {
        const { deps } = setup({ moderationDeps: undefined });
        const rep = await run(deps, snap(mockAutomodRules()));
        expect(rep.notes.join('\n')).toMatch(/moderation settings could not be copied by this version of Cipherline/);
        expect(rep.moderation).toBeUndefined();
    });

    it('AutoMod the bot could not read: the report says how to grant it, and the guild-level settings still come over', async () => {
        const { deps, log } = setup();
        const rep = await run(deps, snap('forbidden'));
        expect(rep.notes.join('\n')).toMatch(/AutoMod rules: .*Manage Server/);
        expect(log).toContain('publish'); // the explicit-image blur is still carried
        expect(rep.moderation?.rules).toBe('done');
    });

    it('a retry does not redo moderation that worked, and redoes only what failed', async () => {
        const state = newRunState();
        const first = setup({}, { publishRules: vi.fn(async () => ({ ok: false as const, message: 'Another moderator changed the rules.' })) });
        // The server is created on the first run, so the retry reuses it (state.serverId).
        const rep1 = await run(first.deps, snap(mockAutomodRules()), state);
        expect(rep1.moderation).toMatchObject({ rules: 'failed', safety: 'done' });
        const second = setup();
        const rep2 = await run(second.deps, snap(mockAutomodRules()), state);
        expect(second.deps.importGuild).not.toHaveBeenCalled();
        expect(second.log).toContain('publish');
        expect(rep2.moderation?.rules).toBe('done');
        const third = setup();
        await run(third.deps, snap(mockAutomodRules()), state);
        expect(third.deps.moderationDeps).not.toHaveBeenCalled();
    });

    it('a guild with no moderation setup makes no moderation calls and no moderation notes', async () => {
        const { deps, log } = setup();
        const rep = await run(deps, snap([], { verification_level: 0, explicit_content_filter: 0, mfa_level: 0, features: [], safety_alerts_channel_id: null }));
        expect(log).toEqual(['import']);
        expect(rep.moderation).toBeUndefined();
    });

    it('a cancelled import does not start the moderation step', async () => {
        const { deps, log } = setup();
        const ctl = new AbortController();
        ctl.abort();
        // Aborted before the server step: ImportAborted, nothing else ran.
        await expect(runStructureImport(deps, input(snap(mockAutomodRules())), newRunState(), () => undefined, ctl.signal)).rejects.toThrow();
        expect(log).toEqual([]);
    });
});
