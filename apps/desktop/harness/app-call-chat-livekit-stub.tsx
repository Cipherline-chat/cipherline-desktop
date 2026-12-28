/* eslint-disable -- harness stub, not shipped */
// Stand-in for @livekit/components-react: people, tracks and the room come from window.__call (app-call-chat-call.ts).
import React from 'react';
const call = () => (window as any).__call;
function useCall() {
    const [, bump] = React.useState(0);
    React.useEffect(() => call().subscribe(() => bump((n: number) => n + 1)), []);
}
export const useParticipants = () => { useCall(); return call().participants; };
export const useLocalParticipant = () => { useCall(); return { localParticipant: call().local }; };
export const useIsSpeaking = (p: any) => { useCall(); return !!p && call().speaking.has(p.identity); };
export const useConnectionState = () => 'connected';
export const useRoomContext = () => call().room;
export const useMaybeRoomContext = () => call().room;
export const LiveKitRoom = ({ children }: any) => children;
export const RoomAudioRenderer = () => null;
export const useLiveKitRoom = () => ({ room: call().room, htmlProps: {} });
export const useTracks = () => [];
