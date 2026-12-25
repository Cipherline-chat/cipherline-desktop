/** §31: Cipherline's own question for status and proximity, drawn by the host outside any frame. */
import React, { useSyncExternalStore } from 'react';
import { MemberConsentSheet } from '../../ui/consent';
import { answerAsk, askQueue, subscribeAsk } from './ask';

export const AbilityAskHost: React.FC = () => {
    const q = useSyncExternalStore(subscribeAsk, askQueue, askQueue);
    const cur = q[0];
    if (!cur) return null;
    return <MemberConsentSheet key={cur.key} open appId={cur.appId} app={cur.app} title={cur.title} body={cur.body} yes={cur.yes} onAnswer={answerAsk} />;
};
