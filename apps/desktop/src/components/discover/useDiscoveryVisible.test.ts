import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./discoveryApi', () => ({ getMeta: vi.fn() }));
import { getMeta } from './discoveryApi';
import { askDiscoveryVisible, resetDiscoveryVisibleCache } from './useDiscoveryVisible';

const meta = (over: object) => ({ categories: [], languages: [], report_types: [], limits: {}, ...over }) as never;

afterEach(() => { resetDiscoveryVisibleCache(); vi.mocked(getMeta).mockReset(); });

describe('askDiscoveryVisible', () => {
    it('follows the API: a tester sees Discover, anyone else does not', async () => {
        vi.mocked(getMeta).mockResolvedValueOnce(meta({ visible: true }));
        expect(await askDiscoveryVisible('tester')).toBe(true);
        vi.mocked(getMeta).mockResolvedValueOnce(meta({ visible: false }));
        expect(await askDiscoveryVisible('member')).toBe(false);
    });

    it('an older API with no `visible` field means visible', async () => {
        vi.mocked(getMeta).mockResolvedValueOnce(meta({}));
        expect(await askDiscoveryVisible('t')).toBe(true);
    });

    it('asks once per token', async () => {
        vi.mocked(getMeta).mockResolvedValue(meta({ visible: true }));
        await Promise.all([askDiscoveryVisible('t'), askDiscoveryVisible('t'), askDiscoveryVisible('t')]);
        expect(getMeta).toHaveBeenCalledTimes(1);
    });

    it('a failure means hidden, and is asked again next time', async () => {
        vi.mocked(getMeta).mockRejectedValueOnce(new Error('offline'));
        expect(await askDiscoveryVisible('x')).toBe(false);
        vi.mocked(getMeta).mockResolvedValueOnce(meta({ visible: true }));
        expect(await askDiscoveryVisible('x')).toBe(true);
    });
});
