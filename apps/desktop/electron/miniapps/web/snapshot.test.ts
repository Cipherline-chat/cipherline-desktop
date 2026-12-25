// Contract §27: what counts as no picture, what the window may ask for, and that the two channels are there.
import { describe, expect, it } from 'vitest';
import { registerWebSlotIpc, snapshotArg } from './ipc';
import { nearlyBlank } from './snapshot';

describe('the picture', () => {
    const px = (n: number, of: (i: number) => number) => new Uint8Array(Array.from({ length: n * 4 }, (_, i) => of(Math.floor(i / 4))));
    it('one color is no picture', () => {
        expect(nearlyBlank(px(1000, () => 255))).toBe(true);
        expect(nearlyBlank(px(1000, (i) => (i < 995 ? 255 : 0)))).toBe(true);
        expect(nearlyBlank(px(1000, (i) => (i < 900 ? 255 : 0)))).toBe(false);
    });
    it('the window may only ask for a listed-site shape of address', () => {
        const ok = { url: 'https://club.org/', sites: [{ host: 'club.org', subdomains: false }], dark: false };
        expect(snapshotArg(ok)).toEqual(ok);
        for (const bad of [{ ...ok, url: 'file:///etc/passwd' }, { ...ok, url: 'http://club.org/' }, { ...ok, sites: 'all' }, { ...ok, within: '../x' }, { ...ok, dark: 'no' }, null]) expect(() => snapshotArg(bad), JSON.stringify(bad)).toThrow();
    });
    it('the two new channels are registered', () => {
        const got: string[] = [];
        registerWebSlotIpc({ handle: (c: string) => { got.push(c); } }, {} as never);
        expect(got).toEqual(expect.arrayContaining(['miniapps:web-picked', 'miniapps:web-snapshot']));
    });
});
