import { afterEach, describe, expect, it } from 'vitest';
import { isValidElement } from 'react';
import { getLocale, PSEUDO_LOCALE, pseudoText, setActiveCatalog, subscribeLocale, t, tx } from './core';

afterEach(() => setActiveCatalog('en', null));

describe('t / tx', () => {
    it('English source is the fallback', () => {
        expect(t('Mute')).toBe('Mute');
        expect(t('{n, plural, one {# member} other {# members}}', { n: 3 })).toBe('3 members');
    });

    it('uses the active catalog and notifies subscribers', () => {
        let calls = 0;
        const off = subscribeLocale(() => { calls++; });
        setActiveCatalog('de', { Mute: 'Stummschalten', '{n, plural, one {# member} other {# members}}': '{n, plural, one {# Mitglied} other {# Mitglieder}}' });
        off();
        expect(calls).toBe(1);
        expect(getLocale()).toBe('de');
        expect(t('Mute')).toBe('Stummschalten');
        expect(t('{n, plural, one {# member} other {# members}}', { n: 1000 })).toBe('1.000 Mitglieder');
        expect(t('Untranslated')).toBe('Untranslated');
    });

    it('a malformed translation falls back to English instead of throwing', () => {
        setActiveCatalog('de', { 'Hi {name}': 'Hallo {name' });
        expect(t('Hi {name}', { name: 'A' })).toBe('Hi A');
    });

    it('tx renders tags through handlers', () => {
        const out = tx('Signed in as <b>{name}</b>', { name: 'Ana' }, { b: c => ({ type: 'strong', c }) as never });
        expect(isValidElement(out)).toBe(true);
        expect(tx('plain {x}', { x: 'y' })).toBe('plain y');
    });

    it('pseudo-locale accents, brackets and grows the text', () => {
        setActiveCatalog(PSEUDO_LOCALE, null);
        const out = t('Mute {name}', { name: 'Bob' });
        expect(out.startsWith('[')).toBe(true);
        expect(out.endsWith(']')).toBe(true);
        expect(out).toContain('Bob'); // values are not pseudo-localized
        expect(out).not.toContain('Mute');
        const long = 'Your messages are end-to-end encrypted';
        expect(pseudoText(long, long.length).length).toBeGreaterThanOrEqual(Math.floor(long.length * 1.3));
    });
});
