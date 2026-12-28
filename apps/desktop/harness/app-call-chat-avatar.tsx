/* eslint-disable -- harness, not shipped */
import React from 'react';
import { Portrait } from './calls-as-channels-avatar';
import { faceUrl } from './app-call-chat-call';
export const AVATAR_LOAD_AHEAD = '0px';
export const EncryptedAvatar: React.FC<any> = ({ userId, className }) => {
    const url = faceUrl(String(userId ?? ''));
    return <div className={className} style={{ overflow: 'hidden', borderRadius: '9999px' }}>{url ? <img src={url} alt="" style={{ width: '100%', height: '100%', display: 'block' }} /> : <Portrait id={String(userId ?? '')} />}</div>;
};
