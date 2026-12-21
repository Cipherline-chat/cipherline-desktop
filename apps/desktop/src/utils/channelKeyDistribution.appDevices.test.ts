import { describe, expect, it } from 'vitest';
import { withoutAppDevices } from './channelKeyDistribution';

describe('withoutAppDevices (bots invariant I1(c))', () => {
    it('drops recipients that are app users or app devices, keeps everyone else', () => {
        const member = { user_id: 'aaaaaaaa-0000-4000-8000-000000000001', device_id: 'dddddddd-0000-4000-8000-000000000001' };
        const botByUser = { user_id: 'BBBBBBBB-0000-4000-8000-000000000002', device_id: 'dddddddd-0000-4000-8000-000000000002' };
        const botByDevice = { user_id: 'cccccccc-0000-4000-8000-000000000003', device_id: 'DDDDDDDD-0000-4000-8000-000000000003' };
        const r = withoutAppDevices([member, botByUser, botByDevice], new Set(['bbbbbbbb-0000-4000-8000-000000000002']), new Set(['dddddddd-0000-4000-8000-000000000003']));
        expect(r.keep).toEqual([member]);
        expect(r.refused).toEqual([botByUser, botByDevice]);
        expect(withoutAppDevices([member], new Set()).keep).toEqual([member]);
    });
});
