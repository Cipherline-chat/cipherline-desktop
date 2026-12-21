import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { BRIDGE_EVENTS, BRIDGE_METHODS, SETTING_TYPES } from '../index';
// @ts-expect-error plain JS, shared with the generator scripts beside it
import { bridgeShape } from '../vectors/bridge-shape.mjs';

const file = join(__dirname, '../vectors/bridge-shape.json');

it('bridge-shape.json is what the schemas say (the phones compare themselves with it)', () => {
    const now = `${JSON.stringify(bridgeShape(BRIDGE_METHODS, BRIDGE_EVENTS, SETTING_TYPES), null, 1)}\n`;
    if (process.env.UPDATE_VECTORS) writeFileSync(file, now);
    expect(readFileSync(file, 'utf8')).toBe(now);
    const { methods } = JSON.parse(now);
    expect(Object.keys(methods['inbox.mine'].params)).toEqual(['before?', 'box?', 'limit?']);
});
