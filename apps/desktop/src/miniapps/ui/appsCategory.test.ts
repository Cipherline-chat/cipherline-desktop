import { describe, expect, it } from 'vitest';
import { hideEmptyAppsCategories } from './appsCategory';

const cat = (id: string, name: string, parent: string | null = null) => ({ category_id: id, name, parent_category_id: parent });

describe('hideEmptyAppsCategories', () => {
    const cats = [cat('a', 'Apps'), cat('g', 'General'), cat('e', 'Empty')];
    it('drops an empty Apps category for a member who cannot manage', () => {
        expect(hideEmptyAppsCategories(cats, [], [], { canManage: false, appsUsable: true }).map(c => c.category_id)).toEqual(['g', 'e']);
    });
    it('drops it for a manager when apps are not usable (access off)', () => {
        expect(hideEmptyAppsCategories(cats, [], [], { canManage: true, appsUsable: false }).map(c => c.category_id)).toEqual(['g', 'e']);
    });
    it('keeps it for a manager who can use apps', () => {
        expect(hideEmptyAppsCategories(cats, [], [], { canManage: true, appsUsable: true })).toBe(cats);
    });
    it('keeps it when anything sits in it: a channel, a divider or a sub-category', () => {
        expect(hideEmptyAppsCategories(cats, [{ parent_category_id: 'a' }], [], { canManage: false, appsUsable: false })).toBe(cats);
        expect(hideEmptyAppsCategories(cats, [], [{ parent_category_id: 'a' }], { canManage: false, appsUsable: false })).toBe(cats);
        const withSub = [...cats, cat('s', 'x', 'a')];
        expect(hideEmptyAppsCategories(withSub, [], [], { canManage: false, appsUsable: false })).toBe(withSub);
    });
    it('never touches other empty categories or a nested category called Apps', () => {
        const nested = [cat('g', 'General'), cat('n', 'Apps', 'g'), cat('e', 'Empty')];
        expect(hideEmptyAppsCategories(nested, [], [], { canManage: false, appsUsable: false })).toBe(nested);
    });
});
