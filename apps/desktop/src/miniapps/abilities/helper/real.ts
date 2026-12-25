/** The real surroundings of `core.ts`: the API, the key directory, the system's windows. Loaded on first use. */
import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';
import { MiniappsApiError } from '../../api';
import { storageFetch } from '../../runtime/apiErrors';
import { devicePub, latestEpoch, miniappsIdentity, toAppUserIds } from '../../runtime/records';
import { askRisky, openManage } from './asks';
import { nativeFiles } from '../files/native';
import type { SaveFrom } from '../files/save';
import type { HelperEnv } from './env';
import { pickedReader } from './picked';

export const helperEnv = (): HelperEnv => ({
    rest: (token, installId) => ({
        async send<T>(method: 'get' | 'post' | 'put' | 'delete', path: string, data?: unknown): Promise<T> {
            const [route, query] = path.split('?');
            try {
                const res = await axios.request<T>({ method, url: `${apiUrl`/miniapps/installs/${installId}`}/${route}${query ? `?${query}` : ''}`, data, headers: { Authorization: `Bearer ${token}` } });
                return res.data;
            } catch (e) {
                const r = (e as { response?: { status?: number; data?: { code?: unknown } } }).response;
                throw new MiniappsApiError(typeof r?.data?.code === 'string' ? r.data.code : r ? 'ERROR' : 'OFFLINE', r?.status ?? null);
            }
        },
    }),
    identity: miniappsIdentity,
    authorKey: devicePub,
    appUserIds: toAppUserIds,
    epoch: latestEpoch,
    confirm: askRisky,
    manage: openManage,
    // the upload link signs the content type: storage refuses a PUT that does not say it
    async put(url, bytes) { await storageFetch(url, 'upload', { method: 'PUT', body: new Uint8Array(bytes), credentials: 'omit', referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/octet-stream' } }); },
    async get(url) { return new Uint8Array(await (await storageFetch(url, 'download', { credentials: 'omit', referrerPolicy: 'no-referrer' })).arrayBuffer()); },
    ...(nativeFiles() ? { save: async (from: SaveFrom, name: string, bytes: Uint8Array) => (await import('../files/save')).saveFromApp(from, name, bytes) } : {}),
    ...(pickedReader ? { picked: pickedReader } : {}),
});
