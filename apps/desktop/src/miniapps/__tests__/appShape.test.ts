import { describe, expect, it } from 'vitest';
import { appShapeChosen, switchableLayouts } from '../stage';

const both = { layouts: ['center', 'right_panel'] };

describe('an app that can be full view or side panel', () => {
    it('offers the switch only when the app lists both', () => {
        expect(switchableLayouts(both)).toEqual(['center', 'right_panel']);
        expect(switchableLayouts({ layouts: ['center'] })).toEqual(['center']);
        expect(switchableLayouts({ layouts: ['right_panel'] })).toEqual(['center']);
    });
    it('keeps what the member chose', () => {
        expect(appShapeChosen(both, undefined)).toBe('text');
        expect(appShapeChosen(both, 'right_panel')).toBe('panel');
        expect(appShapeChosen({ ...both, shape: 'full' }, 'center')).toBe('full');
        expect(appShapeChosen({ layouts: ['right_panel', 'center'] }, undefined)).toBe('panel');
        expect(appShapeChosen({ layouts: ['right_panel', 'center'] }, 'center')).toBe('text');
    });
    it('ignores a choice the app does not offer', () => {
        expect(appShapeChosen({ layouts: ['center'] }, 'right_panel')).toBe('text');
        expect(appShapeChosen({ layouts: ['right_panel'] }, 'center')).toBe('panel');
    });
});
