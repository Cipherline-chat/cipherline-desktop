/** Runs in the harness window of store-safety.electron.test.ts, with the app's own storage code. Made-up data only. */
import { secureLocalStore } from '../../src/utils/secureLocalStore';
import * as store from '../../src/utils/messageStore';
import { putEncryptedAttachment } from '../../src/utils/attachmentCache';
import { storeSafetyInfo, storeVerdict } from '../../src/utils/storeSafety';

const ME = '11111111-1111-4111-8111-111111111111';
const pad = (n: number) => String(n).padStart(12, '0');
const chatId = (i: number) => `22222222-2222-4222-8222-${pad(i)}`;
/** Text that doesn't compress, so the store gets the file sizes a real one has. Same result for the same number. */
const noise = (seed: number, len: number) => { let a = (seed * 2654435761) >>> 0; let s = ''; while (s.length < len) { a = (Math.imul(a ^ (a >>> 15), 2246822519) + 0x9e3779b9) >>> 0; s += a.toString(36); } return s.slice(0, len); };
const message = (chat: number, j: number, len: number) => ({ id: `33333333-${pad(chat).slice(-4)}-4333-8333-${pad(j)}`, conversation_id: chatId(chat), sender_user_id: ME, sender_device_id: '', timestamp: new Date(1.76e12 + j * 1000).toISOString(), content: { type: 'text', text: noise(chat * 100003 + j, len) } });

async function signIn(): Promise<void> {
    if (secureLocalStore.getItem('cipherline_user_id') !== ME) secureLocalStore.setItem('cipherline_user_id', ME);
    await secureLocalStore.whenAccountReady();
    await secureLocalStore.hydrateMessages();
}
async function saveChats(from: number, to: number, count: number, len: number): Promise<void> {
    for (let i = from; i < to; i++) {
        await store.saveThreadsSliced('dm', ME, [[chatId(i), Array.from({ length: count }, (_, j) => message(i, j, len)) as never[]]]);
        if (i % 25 === 24) { await secureLocalStore.flushNow(); store._resetForTest(); }
    }
    await secureLocalStore.flushNow();
    store._resetForTest();
}
/** Short chats live inside the database files, long ones each in a file of their own. */
async function fill(small: number, big: number): Promise<unknown> {
    await secureLocalStore.hydrate();
    await signIn();
    secureLocalStore.setItem(`cl_hx_${ME}`, '1');
    await saveChats(0, small, 40, 700);
    await saveChats(10_000, 10_000 + big, 400, 700);
    for (let i = 0; i < 5; i++) await putEncryptedAttachment(`44444444-4444-4444-8444-${pad(i)}`, new Blob([noise(i, 200_000)]));
    return look();
}
/** What the app has after a start, in the words the test compares. */
async function look(): Promise<Record<string, unknown>> {
    const h = secureLocalStore.loadHealth();
    const keys = secureLocalStore.keysWithPrefix('cipherline_msgs_');
    let bytes = 0;
    for (const k of keys) bytes += secureLocalStore.getItem(k)?.length ?? 0;
    return { verdict: storeVerdict(), notice: storeSafetyInfo()?.notice?.kind ?? null, damaged: secureLocalStore.damagedRecordCount(), status: h.status, failure: h.lastFailure?.name ?? null, unreadable: h.unreadableRecords, chats: keys.length, bytes, signedIn: secureLocalStore.getItem('cipherline_user_id') !== null };
}
async function start(): Promise<unknown> { await secureLocalStore.hydrate(); await secureLocalStore.hydrateMessages(); return look(); }

(window as unknown as { run: unknown }).run = async (what: string, a: number, b: number) => {
    try {
        if (what === 'fill') return await fill(a, b);
        if (what === 'more') { await start(); await saveChats(a, a + b, 40, 700); return await look(); }
        return await start();
    } catch (e) { return { error: `${(e as Error).name}: ${(e as Error).message}` }; }
};
