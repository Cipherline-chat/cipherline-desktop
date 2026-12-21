/* eslint-disable -- harness, not shipped */
import { createRoot } from 'react-dom/client';
import React from 'react';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import SuggestionModal from '../src/components/suggestions/SuggestionModal';

(window as any).__uploads = [];
const App = () => (
    <SuggestionModal
        token="tok" username="dawson" onClose={() => {}}
        send={async () => ({ ok: true, id: 'abc' })}
        uploadImages={async (id, imgs) => { (window as any).__uploads.push({ id, n: imgs.length, types: imgs.map(i => i.blob.type) }); return { sent: imgs.length, failed: 0, message: null }; }}
    />
);
createRoot(document.getElementById('root')!).render(<App />);
(window as any).__booted = true;
