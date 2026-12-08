/* eslint-disable -- harness, not shipped */
import { createRoot } from 'react-dom/client';
import React from 'react';
import '../src/utils/clPhysics';
import { loadWebFonts } from '../src/utils/webFonts';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import { endingFor } from '../src/components/near/OwnTransferHost';
import { OutcomeDialog } from '../src/components/near/TransferParts';

// The REAL OutcomeDialog fed by the REAL endingFor, state forced by ?case=.  ?broken=1 injects a deliberately overflowing child.
loadWebFonts();
const q = new URLSearchParams(location.search);
const DEV = 'Alex’s Galaxy S23 Ultra with a long name';
const base = { role: 'own_receiver', state: 'refused', error: { code: 'no_proximity', message: 'x' } };
const CASES: Record<string, any> = {
    wired: { ...base, diag: { cause: 'different_network', offerShape: 'other_subnet', adapters: { wifi: 0, ethernet: 1 } } },
    capped: { ...base, diag: { cause: 'different_network', offerShape: 'capped', adapters: { wifi: 1, ethernet: 0 } } },
    isolated: { ...base, diag: { cause: 'not_found', sameSubnet: true, lanResult: 'unreachable' } },
    generic: { ...base, diag: { cause: 'different_network' } },
};
const e = endingFor(CASES[q.get('case') ?? 'wired'], DEV)!;
const App = () => (
    <>
        <OutcomeDialog {...e} onClose={() => {}} onRetry={() => {}} />
        {q.get('broken') && <div data-testid="broken" style={{ position: 'fixed', top: 10, left: -200, width: 3000, height: 20, background: 'red', zIndex: 99999 }}>broken</div>}
    </>
);
createRoot(document.getElementById('root')!).render(<App />);
setTimeout(() => { (window as any).__booted = true; }, 500);
