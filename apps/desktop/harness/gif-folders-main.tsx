/* eslint-disable -- harness, not shipped */
/**
 * GIF / sticker / emoji pickers in the REAL ChatPane, for the GIF-folders work (2026-12-12):
 * folder rail, sections, move menu, Favorites-search → KLIPY fallback, and the shared picker shell.
 *   GIF_PORT=5393 npx vite --config harness/gif-folders.vite.config.ts
 *   node harness/gif-folders-shots.mjs
 * ?theme=light|dark   ?folders=0 (no folders seeded; also what a build without folders shows)
 */
import { createRoot } from 'react-dom/client';
import React from 'react';
import '../src/utils/clPhysics';
import '../src/styles/brand-fonts.css';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/styles/formatting.css';
import '../src/styles/theme-light-kit.css';
import '../src/styles/theme-light.css';
import * as engine from '../src/theme/engine';
import * as themes from '../src/theme/themes';
import ChatPane from '../src/components/ChatPane';
import { ToastProvider } from '../src/contexts/ToastContext';
import { useRetentionPolicy } from '../src/hooks/useRetentionPolicy';
import secureLocalStore from '../src/utils/secureLocalStore';
import { Permissions } from '@cipherline/shared';
import * as gifStore from '../src/utils/gifStorage';
import { updateGifSettings } from '../src/hooks/useGifSettings';

const qs = new URLSearchParams(location.search);
engine.applyTheme(themes.resolveTheme(qs.get('theme') === 'light' ? 'light' : 'dark'));

const ME = { user_id: 'a0000000-0000-4000-8000-000000000001', device_id: 'd0000000-0000-4000-8000-000000000001', token: 'harness', name: 'dawson' };
(window as any).__HARNESS = { importer: ME };
const SID = '50000000-0000-4000-8000-000000000001', CID = 'c0000000-0000-4000-8000-000000000001';
const channel = { channel_id: CID, server_id: SID, kind: 'text', name: 'general', topic: null, icon_emoji: null, icon_name: null, position: 0, parent_category_id: null,
    my_permissions: (Permissions.VIEW_CHANNEL | Permissions.READ_MESSAGE_HISTORY | Permissions.SEND_MESSAGES | Permissions.ATTACH_FILES).toString() };

const files = new Map<string, Uint8Array>();
(window as any).electronAPI = {
    platform: 'linux',
    getUserDataPath: async () => '/u', ensureDir: async () => {}, mkdir: async () => {},
    writeFile: async (p: string, b: Uint8Array) => { files.set(p, b); },
    readFile: async (p: string) => files.get(p)!.slice().buffer,
    deleteFile: async (p: string) => { files.delete(p); },
    getPathForFile: () => '',
    encryptChannelMessage: async (json: string) => ({ epoch: 1, nonce_b64: btoa('n'), ciphertext_b64: btoa(unescape(encodeURIComponent(json))), signature_b64: btoa('s') }),
};

const App: React.FC = () => {
    const retention = useRetentionPolicy(ME.user_id);
    const [rows, setRows] = React.useState<any[]>([{ id: 'hello', conversation_id: CID, sender_user_id: ME.user_id, sender_device_id: 'x', timestamp: '2026-12-08T10:00:00Z', content: { client_msg_id: 'hello', type: 'text', text: 'send me a gif' } }]);
    (window as any).__rows = rows;
    return (
        <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100vw', overflow: 'hidden', background: 'var(--cl-abyss)', color: 'var(--cl-text)' }}>
            <ChatPane
                bundleReady activeChat={{ id: CID, title: 'general' }} activeChannel={channel as any} emojisChangedEvent={null}
                serverChannels={[channel] as any} serverCategories={[]} onNavigateToChannel={() => {}}
                messages={rows} messagesFetching={false} onMessageSent={() => {}}
                onChannelMessageSent={(m: any) => setRows(r => (m.content?.type === 'delete' ? r.filter(x => x.id !== m.content.target_id) : [...r, m]))}
                onPatchSentMessage={(_k: any, _c: string, clientId: string, patch: any) => setRows(r => r.map(m => (m.id === clientId || m.content?.client_msg_id === clientId
                    ? { ...m, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } : m)))}
                typingUsers={new Set()} sendTypingEvent={() => {}} readReceipts={{}} sendReadReceipt={() => {}} showReadReceipts
                activeCall={null} onCallChange={() => {}} friendStatuses={{}} retention={retention}
                serverSavedIds={[]} pinnedMsgIds={[]} onPinMessage={() => {}} onUnpinMessage={() => {}}
                pinnedSidebarExpanded={false} onTogglePinnedSidebar={() => {}} onOpenPinnedCallOverlay={() => {}}
                pinnedSearchQuery="" avatarUpdatedEvent={null} memberRoleColors={{}} serverMemberNicknames={{ [ME.user_id]: 'dawson' }}
                convType="server" servers={[{ id: SID, server_id: SID, name: 'S', owner_id: ME.user_id } as any]} onInviteJoin={() => {}} onInviteCodeClick={() => {}}
                channelPermissions={BigInt(channel.my_permissions)} channelKeyMissing={false} channelKeyCoolingOff={false}
                historyGaps={[]} historyStart onFillHistoryGap={async () => ({ shown: 0, progressed: false })}
                onLoadMessageContext={async () => true} pendingReply={null} onPendingReplyChange={() => {}}
                pendingJump={null} onPendingJumpConsumed={() => {}} myUserId={ME.user_id}
            />
        </div>
    );
};

(async () => {
    try { await secureLocalStore.hydrate(); } catch { /* */ }
    secureLocalStore.setItem('cipherline_user_id', ME.user_id);
    try { await secureLocalStore.whenAccountReady(); } catch { /* */ }
    updateGifSettings({ klipyEnabled: qs.get('klipy') !== 'off' });
    const gs: any = gifStore;
    const names = ['dance party.gif', 'thumbs up.gif', 'facepalm.gif', 'mind blown.gif', 'coffee time.gif', 'ship it.gif', 'sleepy cat.gif', 'happy dog.gif'];
    const ids: string[] = [];
    for (let i = 0; i < names.length; i++) {
        const bytes = new Uint8Array(await (await fetch(`/hx-gifs/${i}.gif`)).arrayBuffer());
        const fav = await gs.addFavorite(new File([bytes], names[i], { type: 'image/gif' }), 'local', { label: names[i] });
        ids.push(fav.id);
    }
    const k1 = gs.addKlipyFavorite({ slug: 'cat-typing', title: 'cat typing', media: { url: 'https://static.klipy.com/hx/8.gif', width: 200, height: 150, mime: 'image/gif' } });
    const k2 = gs.addKlipyFavorite({ slug: 'yes-yes', title: 'yes yes yes', media: { url: 'https://static.klipy.com/hx/9.gif', width: 200, height: 150, mime: 'image/gif' } });
    if (qs.get('folders') !== '0' && typeof gs.createGifFolder === 'function') {
        gs.createGifFolder('Reactions', [ids[1], ids[2], ids[3], k2.id]);
        gs.createGifFolder('Cats & dogs', [ids[6], ids[7], k1.id]);
        gs.createGifFolder('Work memes', [ids[5]]);
        gs.createGifFolder('Holidays', []);
    }
    createRoot(document.getElementById('root')!).render(<ToastProvider><App /></ToastProvider>);
    (window as any).__booted = true;
})();
