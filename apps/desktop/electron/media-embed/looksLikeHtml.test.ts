import { describe, it, expect } from 'vitest';
import { looksLikeHtml } from './pinned-fetch';

describe('looksLikeHtml', () => {
    it('accepts an HTML document, with or without leading comments and whitespace', () => {
        expect(looksLikeHtml('<!DOCTYPE html><html>')).toBe(true);
        expect(looksLikeHtml('  \n<html lang="en">')).toBe(true);
        expect(looksLikeHtml('<head>')).toBe(true);
        expect(looksLikeHtml('<!-- a --> <!-- b -->\n<!doctype html>')).toBe(true);
    });
    it('rejects what is not an HTML document', () => {
        expect(looksLikeHtml('{"type":"video"}')).toBe(false);
        expect(looksLikeHtml('<!-- never closed <html>')).toBe(false);
        expect(looksLikeHtml('<div>')).toBe(false);
        expect(looksLikeHtml('<htmlx>')).toBe(false);
    });
    it('answers at once on the CodeQL js/redos input ("<!--" + many "--><!--")', () => {
        const evil = '<!--' + '--><!--'.repeat(300);
        const t = performance.now();
        expect(looksLikeHtml(evil)).toBe(false);
        expect(performance.now() - t).toBeLessThan(50);
    });
});
