/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/settings-descent.css';
import React from 'react';
import { StorageLocationCard } from '../src/components/settings/StorageLocationCard';

/**
 * Renders the REAL StorageLocationCard (Settings -> Storage -> "Where your data is kept")
 * against a mocked storageLocation bridge. The shots script opens the move dialog and
 * walks it to the recovery-key step and the network-share review step (both carry the
 * acknowledgement checkbox).
 */
const info = {
    current: 'C:\\Users\\mira\\AppData\\Roaming\\Cipherline',
    defaultDir: 'C:\\Users\\mira\\AppData\\Roaming\\Cipherline',
    isDefault: true, kind: 'local', fsType: 'NTFS', reachable: true,
    keyProtection: 'os_keystore', sizeBytes: 412_000_000,
};
const pf = {
    token: 't1', picked: '\\\\nas\\home\\mira\\Cipherline', target: '\\\\nas\\home\\mira\\Cipherline\\Cipherline Data',
    toDefault: false, problem: null, kind: 'network', fsType: 'SMB', writeMBps: 38, slow: false,
    neededBytes: 412_000_000, freeBytes: 1_900_000_000_000, keyProtection: 'os_keystore',
};
(window as any).electronAPI = {
    storageLocation: {
        get: async () => info,
        choose: async () => pf,
        preflightDefault: async () => ({ ...pf, toDefault: true, kind: 'local' }),
        startMove: async () => ({ ok: true }),
        recheck: async () => ({ reachable: true, check: 'ok' }),
        restart: async () => {},
        onStatus: () => () => {},
        onMoveAborted: () => () => {},
    },
};

createRoot(document.getElementById('root')!).render(
    <div style={{ padding: 32, maxWidth: 760 }}>
        <StorageLocationCard />
    </div>,
);
