// @vitest-environment jsdom
/** The note about an automatic update says when the app gained or lost its chat. */
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UpdatedLine } from './autoUpdate';

const line = (chat?: 'added' | 'removed') => renderToStaticMarkup(React.createElement(UpdatedLine, {
    appName: 'Table Flip',
    last: { from: '1.0.0', version: '1.1.0', at: '2026-12-24T12:00:00Z', added: { capabilities: [], actions: [], domains: [], ...(chat ? { chat } : {}) } },
}));

describe('UpdatedLine and the app\'s chat', () => {
    it('says it in words, and nothing when the chat did not change', () => {
        expect(line('added')).toContain('It adds a chat.');
        expect(line('removed')).toContain('It removes its chat. Old messages are kept.');
        expect(line()).not.toMatch(/chat/i);
    });
});
