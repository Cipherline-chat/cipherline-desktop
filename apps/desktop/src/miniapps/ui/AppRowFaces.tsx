/**
 * The people in an app's rooms, on the right of its row in the channel list (contract §22): up to three small
 * overlapping pictures, then "+4". Pictures and fallback colors are the member list's own (EncryptedAvatar). The row's label says the same in words, so this is hidden from
 * screen readers; hovering it shows the names. A narrow list shows fewer faces (miniapps.css).
 */
import React from 'react';
import { EncryptedAvatar } from '../../components/EncryptedAvatar';
import { t } from '../../i18n';
import { faceNeeds, facesShown, type AppFaces } from '../runtime/roomFaces';

/** "alicia, bobby and 2 others are in it". */
export function inRoomsSentence(f: AppFaces): string {
    const names = f.people.map((p) => p.name || t('Someone'));
    const [a, b, c] = names;
    if (f.count <= 1) return t('{name} is in it', { name: a });
    if (f.count === 2 && b) return t('{a} and {b} are in it', { a, b });
    if (f.count === 3 && c) return t('{a}, {b} and {c} are in it', { a, b, c });
    if (!b) return t('{name} and {count, plural, one {# other} other {# others}} are in it', { name: a, count: f.count - 1 });
    return t('{a}, {b} and {count, plural, one {# other} other {# others}} are in it', { a, b, count: f.count - 2 });
}

/** The sentence, then what the app says about them (`faces.set` label), one line for each different one. */
export function facesTitle(f: AppFaces): string {
    const labelled = f.people.filter((p) => p.label).map((p) => `${p.name || t('Someone')}: ${p.label}`);
    return [inRoomsSentence(f), ...labelled].join('\n');
}

export const AppRowFaces: React.FC<{ faces: AppFaces; token: string | null }> = ({ faces, token }) => (
    <span className="mapp-faces" aria-hidden="true" title={facesTitle(faces)} data-testid="app-row-faces">
        <span className="mapp-faces-stack">
            {faces.people.map((p, i) => (
                <span key={p.userId} className="mapp-face" data-room={faceNeeds(i + 1, faces)}>
                    <EncryptedAvatar userId={p.userId} token={token} attachmentId={p.avatarId} className="w-full h-full" fallbackSize={9} disableClickProfile bypassFriendGate />
                </span>
            ))}
        </span>
        {/* One "+N" for each number of faces a row may have room for; the style sheet picks. */}
        {[1, 2, 3].map((room) => {
            const rest = faces.count - facesShown(room, faces);
            return rest > 0 ? <span key={room} className="mapp-faces-more" data-shown={room}>+{rest > 999 ? '999' : rest}</span> : null;
        })}
    </span>
);
