import axios from 'axios';
import { API_BASE } from '../constants';
import { KeyFastPaths } from './keyFastPaths';
import { fetchOfficialServer } from './signupAttribution';

/**
 * One KeyFastPaths per signed-in token (utils/keyFastPaths.ts). Paths are
 * built from server-issued ids and invite codes; anything else is refused
 * rather than sent.
 */
const SAFE_PATH = /^\/[A-Za-z0-9_\-/]+$/;
let current: { token: string; kfp: KeyFastPaths } | null = null;
let official: { at: number; v: { invite_code: string; key_secret?: string } } | null = null;

export function keyFastPathsFor(token: string): KeyFastPaths {
    if (current?.token === token) return current.kfp;
    const headers = { Authorization: `Bearer ${token}` };
    const url = (p: string) => {
        if (!SAFE_PATH.test(p)) throw new Error('bad path');
        return API_BASE + p;
    };
    const api = window.electronAPI;
    const kfp = new KeyFastPaths({
        get: async (p) => (await axios.get(url(p), { headers, timeout: 10_000 })).data as unknown,
        put: async (p, body) => (await axios.put(url(p), body, { headers, timeout: 10_000 })).data as unknown,
        keys: {
            listFingerprints: (cid) => api?.listChannelEpochFingerprints(cid) ?? Promise.resolve({}),
            makeHistoryLink: api?.makeHistoryLink,
            openHistoryLink: api?.openHistoryLink,
            makeInviteCopy: api?.makeInviteCopy,
            openInviteCopy: api?.openInviteCopy,
            deriveInstall: api?.serverKeyDeriveInstall,
            mintDerived: api?.serverKeyMint,
            makeInviteAnchor: api?.makeInviteAnchor,
            openInviteAnchor: api?.openInviteAnchor,
            newInviteSecret: api?.newInviteSecret,
        },
        official: async () => {
            if (official && Date.now() - official.at < 3600_000) return official.v;
            const v = await fetchOfficialServer();
            official = { at: Date.now(), v };
            return v;
        },
        log: (m) => console.warn(m),
    });
    current = { token, kfp };
    return kfp;
}
