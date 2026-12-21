// ?ctx=dm (no current server) | ?ctx=server (opened in Cipherline HQ). The log shows what onEmojiSelect received.
import React from 'react';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import { createRoot } from 'react-dom/client';
import EmojiPickerPopover from '../src/components/EmojiPicker';
import { ToastProvider } from '../src/contexts/ToastContext';
import { emojiListCache } from '../src/utils/emojiListCache';
import { SERVERS, FIXTURE } from './other-server-emojis-fixture';

const dm = new URLSearchParams(location.search).get('ctx') === 'dm';
const current = dm ? null : SERVERS[0].server_id;
if (current) emojiListCache.set(current, FIXTURE[current]);

function App() {
    const anchor = React.useRef<HTMLButtonElement>(null);
    const [ready, setReady] = React.useState(false);
    const [log, setLog] = React.useState<string[]>([]);
    React.useEffect(() => setReady(true), []);
    return (
        <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'flex-end', padding: 16, boxSizing: 'border-box' }}>
            <pre id="log" style={{ position: 'fixed', top: 8, left: 8, margin: 0 }}>{log.join('\n')}</pre>
            <button ref={anchor} style={{ padding: 8 }}>{dm ? 'DM composer' : 'Cipherline HQ composer'}</button>
            {ready && (
                <EmojiPickerPopover
                    anchorEl={anchor.current}
                    customEmojis={current ? FIXTURE[current] : []}
                    serverContext={!!current}
                    token="t"
                    otherServers={SERVERS}
                    currentServerId={current}
                    onEmojiSelect={e => setLog(l => [...l, `picked ${e.native ?? `<:${e.name}:${e.id}>`}`])}
                    onClose={() => {}}
                />
            )}
        </div>
    );
}
createRoot(document.getElementById('root')!).render(<ToastProvider><App /></ToastProvider>);
