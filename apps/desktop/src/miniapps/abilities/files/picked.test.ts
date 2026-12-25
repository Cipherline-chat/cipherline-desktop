/** `helper.sendFile`'s way to a picked file (§32 → §37): only the frame that was given the handle, while it is open. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFilesBridge } from '../../__tests__/helpers/filesBridge';
import { pickedReader } from '../helper/picked';
import { setAbilitiesOff } from '../off';
import type { AbilityDeps } from '../types';
import { filesAbility, readPickedFile } from './index';

const manifest = { id: 'cl.t', name: 'T', version: '1', kind: 'on_device', capabilities: ['files.pick', 'helper'] };
let n = 0;
const frame = (install: string) => ({
    owner: {}, emit: vi.fn(), manifest, me: { capabilities: ['files.pick'], actions: [] },
    view: { installId: install, releaseId: 'r1', serverId: 's1' }, newId: () => `frame-${++n}-xxxxxxxx`,
}) as unknown as AbilityDeps;
const pick = async (d: AbilityDeps) => ((await filesAbility.handlers(d)['files.pick']({})) as { files: Array<{ h: string }> }).files[0].h;

let remove: () => void;
beforeEach(() => { remove = installFilesBridge(manifest); });
afterEach(() => { setAbilitiesOff([]); remove(); });

describe('a picked file for the helper', () => {
    it('is wired to the helper ability', () => { expect(pickedReader).toBe(readPickedFile); });

    it('its own frame reads it, in any piece', async () => {
        const a = frame('i1');
        const h = await pick(a);
        const file = (await readPickedFile(a.owner, h))!;
        expect(file).toMatchObject({ name: 'notes.txt', size: 6, mime: 'text/plain' });
        expect(Buffer.from(await file.read(0, 100)).toString()).toBe('hello\n');
        expect(Buffer.from(await file.read(2, 3)).toString()).toBe('llo');
        expect((await file.read(6, 10)).length).toBe(0);
        filesAbility.dispose(a.owner);
    });

    it('another app\'s frame, a closed frame, an old or made-up handle and the switch get nothing', async () => {
        const a = frame('i1');
        const b = frame('i2');
        const h = await pick(a);
        await pick(b);
        expect(await readPickedFile(b.owner, h)).toBeNull();
        expect(await readPickedFile({}, h)).toBeNull();
        expect(await readPickedFile(a.owner, 'f-000000000000000000000000')).toBeNull();
        setAbilitiesOff(['files']);
        expect(await readPickedFile(a.owner, h)).toBeNull();
        setAbilitiesOff([]);
        const open = (await readPickedFile(a.owner, h))!;
        filesAbility.dispose(a.owner);
        expect(await readPickedFile(a.owner, h)).toBeNull();
        await expect(open.read(0, 6)).rejects.toMatchObject({ code: 'MINIAPP_BAD_HANDLE' }); // a reader held across the close
        // The same app opened again has nothing from before.
        const again = frame('i1');
        await pick(again);
        expect(await readPickedFile(again.owner, h)).toBeNull();
        filesAbility.dispose(again.owner);
        filesAbility.dispose(b.owner);
    });
});
