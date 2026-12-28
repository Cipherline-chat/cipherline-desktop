import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    ABILITIES, ANNOUNCED_CAPABILITIES, APP_LINK_METHODS, BRIDGE_EVENTS, BRIDGE_METHODS, CAPABILITIES, CARD_DATA_FEATURE, CARD_KINDS, EMOJI_METHODS,
    EMOJI_TEXT_FEATURE, FACE_METHODS, LAYOUT_FEATURE, INBOX_DOC_FEATURE, EMAIL_WHY_FEATURE, MANIFEST_FIELDS, MINI_METHODS, NEWS_METHODS, OWN_NOTICE_METHODS, ROOM_FEATURES, ROOM_KEEP_FEATURES,
    ROOM_LIVE_METHODS, SESSION_FEATURES, SETTINGS_TAB_METHODS, WEB_FEATURES, YOUTUBE_METHODS, MEDIA_CUE_FEATURE,
} from '../index';

/**
 * What computers have, phones have too, or say why not (owner, 2026-12-24). The list is `vectors/phone-parity.json`; the phones' core checks
 * itself against its `phones` half, so nothing can be claimed there that is not built.
 */
const list = JSON.parse(readFileSync(join(__dirname, '../vectors/phone-parity.json'), 'utf8')) as {
    phones: Record<string, string[]>; missing: Record<string, Record<string, string>>;
};
const FEATURES = [...new Set<string>([
    'members.list', 'inbox.labels', 'ui.saveFile', EMAIL_WHY_FEATURE, ...SESSION_FEATURES, ...ANNOUNCED_CAPABILITIES, INBOX_DOC_FEATURE, CARD_DATA_FEATURE, EMOJI_TEXT_FEATURE,
    ...SETTINGS_TAB_METHODS, ...APP_LINK_METHODS, ...OWN_NOTICE_METHODS, ...NEWS_METHODS, ...ROOM_FEATURES, ...ROOM_KEEP_FEATURES, ...ROOM_LIVE_METHODS, ...FACE_METHODS, LAYOUT_FEATURE,
    ...YOUTUBE_METHODS, MEDIA_CUE_FEATURE, ...MINI_METHODS, ...EMOJI_METHODS, ...WEB_FEATURES, ...Object.values(ABILITIES).flatMap((a) => a.features),
])];
const desktop: Record<string, readonly string[]> = {
    methods: Object.keys(BRIDGE_METHODS), events: Object.keys(BRIDGE_EVENTS), features: FEATURES, capabilities: CAPABILITIES,
    manifest_fields: MANIFEST_FIELDS, card_kinds: CARD_KINDS,
};

describe('phones have what computers have, or say why not', () => {
    for (const [what, names] of Object.entries(desktop)) {
        it(what, () => {
            const has = list.phones[what], not = list.missing[what] ?? {};
            const unlisted = names.filter((n) => !has.includes(n) && !(n in not));
            expect(unlisted, `New on computers: build it on the phones, or list it under missing.${what} in vectors/phone-parity.json with why`).toEqual([]);
            expect(has.filter((n) => n in not), 'listed both as built and as missing').toEqual([]);
            expect([...has, ...Object.keys(not)].filter((n) => !names.includes(n)), 'listed for the phones, but computers no longer have it').toEqual([]);
            expect(Object.entries(not).filter(([, why]) => !why || why.trim().length < 12).map(([n]) => n), 'a missing one needs a real reason').toEqual([]);
        });
    }

    it('every feature word the computer host writes out is listed', () => {
        const src = readFileSync(join(__dirname, '../../../../apps/desktop/src/miniapps/runtime/handlers.ts'), 'utf8');
        const from = src.indexOf('const features = (): string[] =>');
        const block = src.slice(from, src.indexOf('const handlers', from));
        const written = [...block.matchAll(/'([a-z]+(?:\.[A-Za-z]+)+)'/g)].map((m) => m[1]);
        expect(from).toBeGreaterThan(0);
        expect(written.filter((w) => !FEATURES.includes(w) && !['rooms', 'members.look', 'ui.pickEmoji', 'web.cardPicture', 'chat.post_card', 'web.page', 'media.youtube', 'members.names'].includes(w))).toEqual([]);
    });
});
