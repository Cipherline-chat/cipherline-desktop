// Open-time bench: the REAL emoji picker through the app's lazy wrapper (what ChatPane renders), opened and
// closed repeatedly; plus the chat-search filter cost over a synthetic channel. Driven by emoji-open-bench.mjs.
import React from 'react';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import { createRoot } from 'react-dom/client';
import EmojiPickerPopover, { EmojiPickerHost } from '../src/components/emojiPickerLazy';
import { ToastProvider } from '../src/contexts/ToastContext';
import { emojiListCache } from '../src/utils/emojiListCache';
import { SERVERS, FIXTURE } from './other-server-emojis-fixture';
import ChatSearchBox from '../src/components/ChatSearchBox';
import { messageTextMatches } from '../src/utils/messagePreviewText';

const current = SERVERS[0].server_id;
emojiListCache.set(current, FIXTURE[current]);
const serverEmojis = FIXTURE[current];

function App() {
    const anchor = React.useRef<HTMLButtonElement>(null);
    const [open, setOpen] = React.useState(false);
    const [q, setQ] = React.useState('');
    (window as unknown as { __externalClear: () => void }).__externalClear = () => setQ('');
    (window as unknown as { __setOpen: (v: boolean) => void }).__setOpen = setOpen;
    return (
        <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'flex-end', padding: 16, boxSizing: 'border-box' }}>
            <ChatSearchBox id="cs" icon={null} value={q} onCommit={v => { ((window as unknown as { __commits: string[] }).__commits ??= []).push(v); setQ(v); }} />
            <button ref={anchor} style={{ padding: 8 }}>composer</button>
            {open && (
                <EmojiPickerPopover
                    anchorEl={anchor.current}
                    customEmojis={serverEmojis}
                    serverContext
                    token="t"
                    otherServers={SERVERS}
                    currentServerId={current}
                    onEmojiSelect={() => setOpen(false)}
                    onClose={() => setOpen(false)}
                />
            )}
        </div>
    );
}
createRoot(document.getElementById('root')!).render(<ToastProvider>{new URLSearchParams(location.search).get('host') !== '0' && <EmojiPickerHost />}<App /></ToastProvider>);

// Chat search filter: 2,000 messages, realistic mixed text, "the" matches most of them.
const words = 'the quick brown **fox** jumps over <@12345> lazy `dog` and then :smile: goes home with a https://cipherline.chat link'.split(' ');
const msgs = Array.from({ length: 2000 }, (_, i) => ({ id: 'm' + i, content: { type: 'text', text: Array.from({ length: 12 }, (_, j) => words[(i * 7 + j * 3) % words.length]).join(' ') } }));
(window as unknown as { __searchBench: (q: string) => number }).__searchBench = (q: string) => {
    const t = performance.now();
    let n = 0;
    for (const m of msgs) if (messageTextMatches(m.content.text, q)) n++;
    return Math.round((performance.now() - t) * 10) / 10 + n * 0;
};
