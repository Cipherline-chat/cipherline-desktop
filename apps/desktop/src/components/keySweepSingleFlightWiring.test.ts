import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(__dirname, 'Dashboard.tsx'), 'utf8');

describe('the channel-key sweep is single-flight per server', () => {
    const start = src.indexOf('const requestMissingChannelKeys = useCallback');
    const end = src.indexOf('const refreshProtectedEpochs = useCallback');
    const fn = src.slice(start, end);
    it('every trigger goes through ONE in-flight run per server, with a trailing rerun', () => {
        expect(fn).toContain('keySweepFlight.run(serverId, !!callOpts?.background');
        expect(src).toContain('const [keySweepFlight] = useState(() => new KeyedSingleFlight());');
        expect(src).toMatch(/useEffect\(\(\) => \{ keySweepFlight\.clear\(\);[^}]*\}, \[userId, keySweepFlight/);
    });
    it('the planner skips a channel whose ask is queued OR in flight', () => {
        expect(fn).toContain('isQueued: (cid) => keyAskQueue.has(cid),');
    });
});
