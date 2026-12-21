import React from 'react';
import * as i18n from '../i18n';
import { useTypingUsers } from '../utils/liveEventStore';

/** DM list row second line: "Typing..." while the other side types, else the
 *  preview. Subscribes to ONE conversation, so a typing change re-renders this
 *  line only, not Dashboard (speed audit 2026-12-18 #4). */
export const DmTypingOrPreview: React.FC<{ conversationId: string; preview: React.ReactNode }> = React.memo(({ conversationId, preview }) => {
    const typing = useTypingUsers(conversationId);
    if (typing.size > 0) {
        return <span className="text-cl-lume-text italic animate-pulse font-medium">{i18n.t('Typing...')}</span>;
    }
    return <>{preview}</>;
});
