// Owner 2026-12-13 (Calendar): posting an event answered "You're offline". An app row never selects its channel, and
// selecting a channel is what bootstraps its Sender Key, so an app channel nobody had opened had no key to seal under
// (records.ts latestEpoch -> MINIAPP_OFFLINE). Opening an app now runs the same bootstrap pass.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { channelCarriesSenderKeys } from '../../utils/channelKeyDistribution';

const dash = fs.readFileSync(path.join(__dirname, '../../components/Dashboard.tsx'), 'utf8');

describe('an open app has a channel key', () => {
    it('app channels carry Sender Keys', () => { expect(channelCarriesSenderKeys('app')).toBe(true); });
    it('Dashboard bootstraps the key of the open app\'s channel, without forwarding a possibly stale latest_epoch', () => {
        const i = dash.indexOf('const stageChannelId = miniappsUi.stage?.channelId');
        expect(i).toBeGreaterThan(0);
        const eff = dash.slice(i, i + 900);
        expect(eff).toContain('ensureChannelKeyBootstrap({ channel_id: chan.channel_id, server_id: chan.server_id, kind: chan.kind })');
        expect(eff).not.toContain('latest_epoch');
        expect(eff).toContain('[stageChannelId, stageServerId, serverChannels, ensureChannelKeyBootstrap]');
    });
    it('is declared after the pass it calls', () => {
        expect(dash.indexOf('const stageChannelId')).toBeGreaterThan(dash.indexOf('const ensureChannelKeyBootstrap = useCallback'));
    });
});
