// @vitest-environment jsdom
/** Bot platform report D7: `<t:...>` time codes are drawn, not shown as text. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { AppText, formatTimeCode } from './AppText';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const draw = (text: string) => {
    const el = document.createElement('div');
    const root = createRoot(el);
    act(() => root.render(<AppText text={text} />));
    const shown = el.textContent ?? '';
    act(() => root.unmount());
    return shown;
};

describe('time codes in a bot\'s text', () => {
    it('draws a date instead of the code', () => {
        const shown = draw('Starts <t:1767225600:D>, be there');
        expect(shown).not.toContain('<t:');
        expect(shown).toContain('202');
        expect(shown).toMatch(/^Starts .+, be there$/);
    });
    it('counts relative to now', () => {
        expect(formatTimeCode(7200, 'R', 0)).toContain('2');
    });
    it('leaves an impossible number and code in backticks alone', () => {
        expect(formatTimeCode(9e12)).toBeNull();
        expect(draw('`<t:1767225600>`')).toContain('<t:1767225600>');
    });
});
