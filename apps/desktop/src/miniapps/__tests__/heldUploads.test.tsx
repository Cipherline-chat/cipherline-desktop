import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HeldUploads } from '../ui/HeldUploads';

const html = (bytes: number | undefined) => renderToStaticMarkup(<HeldUploads bytes={bytes} disabled={false} onFree={() => {}} />);

describe('room held by unfinished uploads', () => {
    it('is named with a way to free it', () => {
        expect(html(5 * 1024 * 1024)).toContain('Free it');
        expect(html(5 * 1024 * 1024)).toContain('5.0 MB');
    });
    it('shows nothing when none is held, or an older server does not say', () => {
        expect(html(0)).toBe('');
        expect(html(undefined)).toBe('');
    });
});
