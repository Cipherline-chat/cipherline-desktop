/* eslint-disable -- visual harness, not shipped */
import { createRoot } from 'react-dom/client';
import '../src/index.css';
import '../src/styles/cl-kit.css';
import '../src/styles/cl-kit-fallback.css';
import '../src/styles/cl-kit-ext.css';
import '../src/utils/clPhysics';
import { loadWebFonts } from '../src/utils/webFonts';
import React from 'react';
import { ClaimImportDialog } from '../src/components/server/discordImport/ClaimImportDialog';
import type { ClaimableAuthor, ImportedGrantRole } from '../src/utils/discordClaims';

/** ?scene=single | many | nonick | nonadmin | claim | messages | banned */
loadWebFonts();
const scene = new URLSearchParams(location.search).get('scene') ?? 'single';

const role = (id: string, name: string, color: number, administrator = false): ImportedGrantRole =>
    ({ role_id: id, name, color, position: 1, administrator, state: 'given' } as ImportedGrantRole);
const by = { user_id: 'u1', username: 'Shinobi', discriminator: 1 };
const base = (over: Partial<ClaimableAuthor['grants'] & object> = {}, a: Partial<ClaimableAuthor> = {}): ClaimableAuthor => ({
    author_id: 'a1', server_id: 's1', server_name: 'Fusion', claimed: true, claim_source: 'auto', claimed_at: '2026-12-05T00:00:00Z',
    message_count: 0, imports: [], member: true,
    grants: {
        roles: [role('r1', 'Admin', 0xef4444, true)], overrides: 0, nickname: 'FSN_Shinobi', banned: false,
        granted_by: by, granted_at: '2026-12-05T15:00:00Z', given: true, member_since: '2022-03-13', ...over,
    },
    ...a,
});

const many = [
    role('r1', 'Admin', 0xef4444, true), role('r2', 'Moderator', 0x3b82f6), role('r3', 'Event Host', 0xf59e0b),
    role('r4', 'Server Booster', 0xf472b6), role('r5', 'Veteran (2019 crew)', 0x22c55e), role('r6', 'Minecraft', 0x84cc16),
    role('r7', 'Valorant', 0xf43f5e), role('r8', 'Art Club', 0xa855f7), role('r9', 'Night Owls', 0x6366f1),
    role('r10', 'Announcements Ping', 0x14b8a6), role('r11', 'A very long role name somebody typed on Discord years ago', 0x0ea5e9),
    role('r12', 'he/him', 0x94a3b8), role('r13', 'Level 50', 0xeab308), role('r14', 'no colour', 0),
];

const authors: Record<string, ClaimableAuthor> = {
    single: base(),
    many: base({ roles: many, overrides: 6 }),
    nonick: base({ roles: [role('r2', 'Moderator', 0x3b82f6, true), role('r3', 'Event Host', 0xf59e0b)], nickname: null }),
    nonadmin: base({ roles: [role('r2', 'Moderator', 0x3b82f6), role('r5', 'Veteran', 0x22c55e)] }),
    claim: base({ given: false, roles: [role('r2', 'Moderator', 0x3b82f6), role('r5', 'Veteran', 0x22c55e)], overrides: 2 }, { claimed: false, claim_source: null }),
    messages: base({ roles: [role('r2', 'Moderator', 0x3b82f6)] }, { message_count: 1234, imports: [{ import_id: 'i1', imported_at: '2026-12-05T15:00:00Z', importer: by }] as ClaimableAuthor['imports'] }),
    banned: base({ roles: [], nickname: null, member_since: null, banned: true }),
};
const mode = scene === 'claim' ? 'claim' : 'auto';

const Backdrop: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div style={{ position: 'relative', minHeight: '100vh', background: 'linear-gradient(180deg,#10162b,#0B0F1E)', color: '#F4F7FF', fontFamily: 'Nunito, sans-serif' }}>
        <div style={{ padding: 24, opacity: .6 }}>
            <div style={{ fontWeight: 700, fontSize: 15 }}># general · Fusion</div>
        </div>
        {children}
    </div>
);
createRoot(document.getElementById('root')!).render(
    <Backdrop>
        <ClaimImportDialog open mode={mode} author={authors[scene]} token="jwt" onClose={() => {}} />
    </Backdrop>,
);
