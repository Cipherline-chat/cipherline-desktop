/* eslint-disable -- harness, not shipped. Channel and member links in a bot message, real AppText. Served by apps-ui.vite.config.ts. */
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import '../src/components/apps/apps.css';
import { AppText } from '../src/components/apps/AppText';
const H = '11111111-1111-4111-8111-111111111111', S = '33333333-3333-4333-8333-333333333333';
const log: string[] = []; (window as any).log = log;
const names = {
    user: (id: string) => (id === S ? 'sam' : null), channel: (id: string) => (id === H ? 'help' : null),
    userId: (n: string) => (n.toLowerCase() === 'sam' ? S : null), onUser: () => { log.push('user'); },
    channels: [{ channel_id: H, server_id: 's', kind: 'text' as const, name: 'help', topic: null, position: 0, parent_category_id: null }],
    onChannel: (id: string) => { log.push('channel:' + id.slice(0, 4)); },
};
document.body.style.background = '#070B14';
createRoot(document.getElementById('root')!).render(
    <div style={{ padding: 16, width: 420 }}><AppText names={names} text={`Welcome <@${S}>! Ask in <#${H}> or #help, and ping @sam. Read the [docs](https://example.com) first.`} /></div>);
