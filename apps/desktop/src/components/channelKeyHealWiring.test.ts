import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Wiring guard (2026-12-03): the heal-after-install, ask-from-every-page and per-epoch
 * cool-off decisions live in utils/channelKeyHeal.ts and utils/channelKeyDistribution.ts
 * (unit-tested there); this pins that Dashboard actually calls them.
 */
const src = readFileSync(join(__dirname, 'Dashboard.tsx'), 'utf8');
function body(startMarker: string, endMarker: string): string {
    const a = src.indexOf(startMarker);
    expect(a).toBeGreaterThan(-1);
    const b = src.indexOf(endMarker, a);
    expect(b).toBeGreaterThan(a);
    return src.slice(a, b);
}

describe('channel-key heal wiring', () => {
    it('afterInstall heals the installed epochs of any channel', () => {
        const fn = body('afterInstall: (sid, installedChannels, installedEpochs) =>', 'keySweepLedger.invalidate(sid)');
        expect(fn).toContain('healAfterInstallRef.current(sid, installedEpochs)');
    });
    it('the placeholder heal pages through all candidates, not the newest 100', () => {
        const fn = body('const healChannelPlaceholders = useCallback', 'const healAfterInstall = useCallback');
        expect(fn).not.toContain('.slice(-HISTORY_PAGE_SIZE)');
        expect(fn).toContain('healCandidateIds(');
    });
    it('a gap fill, a by-id load and an around load each ask for their placeholders\' keys', () => {
        const byId = body('const loadChannelMessagesById = useCallback', 'const healChannelPlaceholders = useCallback');
        const fill = body('const fillChannelHistoryGap = useCallback', 'const loadChannelMessageContext = useCallback');
        const around = body('const loadChannelMessageContext = useCallback', 'const placeholdersRetriedRef');
        expect(byId).toContain('askForPageKeys(');
        expect(fill.match(/askForPageKeys\(/g)?.length).toBe(2);
        expect(around).toContain('askForPageKeys(');
        const helper = body('const askForPageKeys = useCallback', 'const loadChannelMessagesById = useCallback');
        expect(helper).toContain('askForRowEpochs(');
    });
    it('the give-up cool-off is keyed by (channel, epoch) and prepareKeyAsk strips only cooled epochs', () => {
        const prepare = body('const prepareKeyAsk = useCallback', 'const finishKeyAsk = useCallback');
        expect(prepare).toContain('coolingOffEpochs(channelKeyCoolOff, channelId');
        expect(prepare).toContain('stripCooledEpochs(');
        expect(prepare).not.toContain('isCoolingOff(channelKeyCoolOff[channelId]');
        expect(src).toContain('coolOff: (cid, epoch) =>');
    });
    it('"Ask again" names the epochs the rows on screen wait on', () => {
        const fn = body('onRetryChannelKeys={(serverId, channelId) =>', 'onReport={');
        expect(fn).toContain('placeholderEpochsWantingKey(');
    });
    it('the repair sweep passes the pinned epochs', () => {
        expect(src).toContain('computeMissingEpochsForChannel(serverEpochList, heldEpochs, Date.now(), pinnedEpochsRef.current.get(c.channel_id))');
    });
});
