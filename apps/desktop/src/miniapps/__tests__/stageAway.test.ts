import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The buttons in the app's pane ask the window about motion as they load.
vi.hoisted(() => { if (typeof window !== 'undefined') { window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList; Object.assign(window, { location: { href: 'http://localhost/', protocol: 'http:', host: 'localhost' } }); } });
import { MiniappChannelView } from '../ui/MiniappChannelView';
import { miniappsStore } from '../store';

const draw = (away: boolean) => renderToStaticMarkup(
    createElement(MiniappChannelView, { channel: null, serverId: 's1', token: 't', away, chat: createElement('div', null, 'the chat') }),
);

describe('an app is open and the member goes to Direct messages or Group chats', () => {
    afterEach(() => miniappsStore.closeStage());

    it('the pane shows what it shows with no app open', () => {
        const none = draw(true);
        miniappsStore.openStage({ installId: 'i1', serverId: 's1', channelId: 'c1', appId: 'cl.boardnight' });
        expect(draw(true)).toBe(none);
        // In the server itself the app still takes the pane.
        expect(draw(false)).not.toContain('the chat');
    });
});
