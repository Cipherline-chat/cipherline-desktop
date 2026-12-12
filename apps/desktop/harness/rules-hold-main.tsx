/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import { loadWebFonts } from '../src/utils/webFonts';
import React from 'react';
import { ComposerRulesNote } from '../src/components/server/ComposerRulesNote';
import { GETTING_RULES, RULES_STUCK, UPDATE_TO_CHAT } from '../src/utils/rules/rulesCopy';

/**
 * The three hold notes stacked above a composer-shaped box, inside a column as wide as the chat pane at the given window size
 * (channel list 240 + member list 240 + server rail 72 at the 1000 px minimum = ~448 px chat pane). ?broken=1 adds a deliberately
 * unwrappable line so the shots script proves its overflow check fails when something does overflow.
 */
loadWebFonts();
const broken = new URLSearchParams(location.search).get('broken') === '1';
const chatPaneWidth = Math.max(320, innerWidth - 72 - 240 - 240);

const App = () => {
    const [retrying, setRetrying] = React.useState(false);
    return (
        <div style={{ display: 'flex', minHeight: '100vh', background: '#0B0F1E', color: '#F4F7FF', fontFamily: 'Nunito, sans-serif' }}>
            <div style={{ width: 72, background: '#070a14' }} />
            <div style={{ width: 240, background: '#0d1226' }} />
            <div data-testid="chat-pane" style={{ width: chatPaneWidth, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 10, padding: '16px 0', overflow: 'hidden' }}>
                <ComposerRulesNote note={{ kind: 'lists', text: GETTING_RULES, spans: [] }} onRetry={() => {}} />
                <ComposerRulesNote note={{ kind: 'lists', slow: true, text: RULES_STUCK, spans: [] }} onRetry={() => { setRetrying(true); setTimeout(() => setRetrying(false), 1500); }} retrying={retrying} />
                <ComposerRulesNote note={{ kind: 'update', text: UPDATE_TO_CHAT, spans: [] }} />
                {broken && <div data-testid="broken" style={{ whiteSpace: 'nowrap' }}>{'x'.repeat(400)}</div>}
                <div style={{ margin: '0 8px', height: 44, borderRadius: 14, background: '#161d38', border: '1px solid #26305a' }} />
            </div>
            <div style={{ width: 240, background: '#0d1226' }} />
        </div>
    );
};
createRoot(document.getElementById('root')!).render(<App />);
