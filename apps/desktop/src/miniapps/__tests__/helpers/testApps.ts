import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Miniapps } from '@cipherline/shared';
import type { MiniappManifest } from '../../contract';
import type { Probe } from '../../../../../../packages/miniapps-test-apps/kit/probes';

const ROOT = join(__dirname, '../../../../../../packages/miniapps-test-apps');

export const TEST_APP_NAMES = ['state', 'cards', 'files', 'call', 'members', 'media', 'ui', 'nocaps', 'abilities'] as const;
export type TestApp = typeof TEST_APP_NAMES[number];

export function loadAppManifest(app: TestApp, patch: Partial<MiniappManifest> = {}): MiniappManifest {
    const r = Miniapps.validateManifest({ ...JSON.parse(readFileSync(join(ROOT, app, 'manifest.json'), 'utf8')), ...patch });
    if (!r.ok) throw new Error(`${app}: ${r.errors.join('; ')}`);
    return r.manifest;
}

type Mod = { probes: Probe[] };
export const probeModules: Record<TestApp, () => Promise<Probe[]>> = {
    state: async () => (await import('../../../../../../packages/miniapps-test-apps/state/src/probes') as Mod).probes,
    cards: async () => (await import('../../../../../../packages/miniapps-test-apps/cards/src/probes') as Mod).probes,
    files: async () => (await import('../../../../../../packages/miniapps-test-apps/files/src/probes') as Mod).probes,
    call: async () => (await import('../../../../../../packages/miniapps-test-apps/call/src/probes') as Mod).probes,
    members: async () => (await import('../../../../../../packages/miniapps-test-apps/members/src/probes') as Mod).probes,
    media: async () => (await import('../../../../../../packages/miniapps-test-apps/media/src/probes') as Mod).probes,
    ui: async () => (await import('../../../../../../packages/miniapps-test-apps/ui/src/probes') as Mod).probes,
    nocaps: async () => (await import('../../../../../../packages/miniapps-test-apps/nocaps/src/probes') as Mod).probes,
    abilities: async () => (await import('../../../../../../packages/miniapps-test-apps/abilities/src/probes') as Mod).probes,
};
