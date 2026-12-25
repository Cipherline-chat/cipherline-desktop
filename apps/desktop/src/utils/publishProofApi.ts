import axios from 'axios';
import { apiUrl } from './apiPath';

/** POST /v1/calls/publish-ready: "my frame encryption is on, you may let me publish" (see utils/publishProof.ts). */
export async function postPublishReady(apiToken: string, roomName: string): Promise<{ released: boolean }> {
    const res = await axios.post(apiUrl`/calls/publish-ready`, { room: roomName }, {
        headers: { Authorization: `Bearer ${apiToken}` },
        timeout: 15000,
    });
    return { released: res.data?.released === true };
}
