// @vitest-environment jsdom
/**
 * The Create a Server starter gallery (TemplateGallery, mode "create"): which tiles appear and in what order (the Discord starts first, owner 2026-12-05) where the job runner is off (the case the
 * owner sees: Friends hangout plus the two community templates), the chips the shared summariser gives them, and the two Discord tiles' copy, which must
 * not be confusable (a template LINK copies a layout; the import brings over a whole server you run).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BLUEPRINT_FEATURE_TAGS, RUNNER_BACKED_FEATURES, templateById, visibleTemplates } from '@cipherline/shared';
import { PICKER_TEMPLATE_IDS, pickerTemplates } from './pickerTemplates';
import { TemplateGallery } from './TemplateGallery';
import { DISCORD_IMPORT_SUB, DISCORD_TEMPLATE_SUB } from './galleryCopy';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const noRunner = BLUEPRINT_FEATURE_TAGS.filter((t) => !(RUNNER_BACKED_FEATURES as readonly string[]).includes(t));

const mount = (props: Partial<React.ComponentProps<typeof TemplateGallery>> = {}) => act(() => root.render(React.createElement(TemplateGallery, {
    templates: visibleTemplates(noRunner), mode: 'create', onChoose: vi.fn(), canImportDiscordTemplate: true, canImportDiscordGuild: true, ...props,
})));
const tiles = () => Array.from(document.querySelectorAll<HTMLButtonElement>('button.tpl-card'));
const tile = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
const part = (el: Element, cls: string) => el.querySelector(`.${cls}`)?.textContent ?? '';
const chips = (el: Element) => Array.from(el.querySelectorAll('.tpl-chip')).map((c) => c.textContent);

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

describe('Create a Server gallery', () => {
    it('without the job runner: the two Discord starts FIRST (import, then template link), then scratch, Friends hangout and the two community templates', () => {
        mount();
        expect(tiles().map((t) => t.dataset.testid)).toEqual(['import-discord-server', 'tpl-discord-template', 'tpl-blank', 'tpl-friends', 'tpl-community', 'tpl-private-community']);
        expect(tiles().map((t) => part(t, 'tpl-name'))).toEqual(['Import from Discord', 'Discord template', 'Start from scratch', 'Friends hangout', 'Large public community', 'Private community']);
        expect(Array.from(document.querySelectorAll('.tpl-section-label')).map((e) => e.textContent)).toEqual(['Move from Discord', 'Start fresh']);
        // four fresh starts go two to a row (no orphan); the Discord pair shares one row
        expect(tile('tpl-blank').classList.contains('tpl-span-3')).toBe(true);
        expect(tile('import-discord-server').classList.contains('tpl-span-3')).toBe(true);
    });

    it('with the job runner: only the short list is offered (pickerTemplates), six fresh starts three to a row', () => {
        mount({ templates: pickerTemplates(BLUEPRINT_FEATURE_TAGS) });
        expect(tiles().map((t) => t.dataset.testid)).toEqual(['import-discord-server', 'tpl-discord-template', 'tpl-blank', 'tpl-friends', 'tpl-gaming', 'tpl-community', 'tpl-private-community', 'tpl-business']);
        expect(tile('tpl-gaming').classList.contains('tpl-span-2')).toBe(true);
    });

    it('the short list keeps the runner-free three, and the cut templates still exist for the assistant and old servers', () => {
        expect(pickerTemplates(noRunner).map((t) => t.id)).toEqual(['friends', 'community', 'private-community']);
        expect(pickerTemplates([]).map((t) => t.id)).toEqual([]);
        for (const id of ['creator', 'open-source', 'esports', 'book-club', 'support', 'family', 'study']) {
            expect(PICKER_TEMPLATE_IDS as readonly string[]).not.toContain(id);
            expect(templateById(id)).toBeTruthy();
        }
    });

    it('with no Discord import offered there are no section labels, and scratch comes first', () => {
        mount({ canImportDiscordTemplate: false, canImportDiscordGuild: false });
        expect(document.querySelectorAll('.tpl-section-label')).toHaveLength(0);
        expect(tiles()[0].dataset.testid).toBe('tpl-blank');
    });

    it('the community tiles carry the same chip style as Friends hangout: protection level first, then the channel count', () => {
        mount();
        expect(chips(tile('tpl-friends'))).toEqual(['Light protection', '5 channels']);
        expect(chips(tile('tpl-community'))).toEqual(['Balanced protection', '15 channels', 'Role picker']);
        expect(chips(tile('tpl-private-community'))).toEqual(['Strict protection', '11 channels', '3 roles']);
        for (const id of ['tpl-friends', 'tpl-community', 'tpl-private-community']) expect(tile(id).querySelector('.tpl-chip')!.classList.contains('tpl-chip--lume')).toBe(true);
    });

    it('the two Discord tiles say different things: a link copies a layout; the import brings over your server, messages and AutoMod / moderation settings included', () => {
        mount();
        expect(part(tile('tpl-discord-template'), 'tpl-tag')).toBe(DISCORD_TEMPLATE_SUB);
        expect(part(tile('import-discord-server'), 'tpl-tag')).toBe(DISCORD_IMPORT_SUB);
        expect(DISCORD_TEMPLATE_SUB).toMatch(/discord\.new/);
        expect(DISCORD_TEMPLATE_SUB).toMatch(/just the layout/);
        expect(DISCORD_IMPORT_SUB).toBe('Bring over your server: recent messages, roles, channels, emojis, stickers, AutoMod and moderation settings.');
        for (const thing of ['recent messages', 'roles', 'channels', 'emojis', 'stickers', 'AutoMod', 'moderation settings']) expect(DISCORD_IMPORT_SUB).toContain(thing);
    });

    it('a running import shows its progress on the IMPORT tile (the one that reopens it), never on the template tile', () => {
        mount({ discordSub: 'Importing Old Place now (40%)' });
        expect(part(tile('import-discord-server'), 'tpl-tag')).toBe('Importing Old Place now (40%)');
        expect(part(tile('tpl-discord-template'), 'tpl-tag')).toBe(DISCORD_TEMPLATE_SUB);
    });

    it('picking a community tile asks for that template', () => {
        const onChoose = vi.fn();
        mount({ onChoose });
        act(() => { tile('tpl-private-community').click(); });
        expect(onChoose).toHaveBeenCalledWith({ kind: 'template', id: 'private-community' });
    });
});
