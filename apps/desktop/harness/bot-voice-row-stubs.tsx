/* eslint-disable -- harness, not shipped. Audio / WebRTC / network hooks are no-ops; ParticipantCard, BotVoice, PopoverMenu and the CSS are the real ones. */
import React from 'react';
export const useParticipantAudio = () => {};
export const usePersistentVolume = (_id: string, _src: string): [number, (v: number) => void] => { const [v, setV] = React.useState(1); return [v, setV]; };
export const usePersistentNsEnabled = (_id: string): [boolean, (v: boolean) => void] => { const [v, setV] = React.useState(false); return [v, setV]; };
export const useFastIsSpeaking = (p: { speaking?: boolean }) => !!p.speaking;
export const useParticipantMetadata = () => null;
export const useParticipantTrackState = () => ({ hasActiveCamera: false, hasActiveScreenShare: false });
export const useIsMicMuted = () => false;
export const EncryptedAvatar = ({ userId, className }: { userId: string; className?: string }) => (
    <div className={className} style={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center', background: '#2a3350', color: '#cbd5ff', fontWeight: 700 }}>{(userId[0] ?? '?').toUpperCase()}</div>
);
