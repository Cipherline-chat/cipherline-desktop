/**
 * Extra call servers (LiveKit) the renderer may connect to, by city. The API hands the app one `livekit_url` per
 * call; with multi-city call servers that can be any of these instead of rtc.cipherline.chat (St. Louis).
 * Exact hosts, never a wildcard: connect-src stays a real exfiltration boundary.
 *
 * MUST equal CALL_SERVER_HOSTS in src/utils/callServers.ts (renderer cannot import from electron/); the test
 * src/utils/callServers.test.ts pins that equality and that main.ts puts this string into connect-src.
 * TURN (turn-*.cipherline.chat) is reached by ICE, which connect-src does not govern.
 */
export const CALL_SERVER_CITY_HOSTS: Record<string, string> = {
    nyc: 'rtc-nyc.cipherline.chat',
    la: 'rtc-la.cipherline.chat',
    eu: 'rtc-eu.cipherline.chat',
    chi: 'rtc-chi.cipherline.chat',
};

export const CALL_SERVER_CSP_CONNECT: string = Object.values(CALL_SERVER_CITY_HOSTS)
    .map(h => `https://${h} wss://${h}`)
    .join(' ');
