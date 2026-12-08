import React from 'react';
import { CalendarClock } from 'lucide-react';
import { ClModal } from '../../../cl';
import { DialogHeader } from '../../../dialog/DialogFrame';
import { secureLocalStore } from '../../../../utils/secureLocalStore';
import { blankCard } from '../../../messageCard/infoCardModel';
import type { ChannelLite } from '../automationsModel';
import type { ServerRef } from '../communityParts';
import { CardBuilder } from './CardBuilder';
import { draftsKey, parseSaved, serializeSaved, upsertSaved } from './messagesModel';
import '../../../../styles/mod-automations-builder.css';
import * as i18n from '../../../../i18n';

/**
 * "Write a message to schedule": the message builder in a dialog, opened from an automation step that posts a scheduled message. A draft saved here
 * lands in the same list on this device as one saved from the Messages tab.
 */
export const NewScheduledDialog: React.FC<{
    server: ServerRef; token: string | null; userId: string | null; channels: ChannelLite[];
    /** Closed without scheduling (null) or after scheduling (the new scheduled message's id when known). */
    onClose: (scheduledId: string | null) => void;
}> = ({ server, token, userId, channels, onClose }) => (
    <ClModal open onClose={() => onClose(null)} width={980} label={i18n.t('Write a message to schedule')} cardClassName="dlg-card mab-newsched-card">
        <div className="dlg-form" data-testid="mab-new-scheduled">
            <DialogHeader icon={<CalendarClock size={18} />} title={i18n.t('Write a message to schedule')} />
            <CardBuilder inDialog server={server} token={token} userId={userId} channels={channels} initial={null} startDraft={blankCard()}
                onSave={card => {
                    if (!userId) return false;
                    try {
                        const r = upsertSaved(parseSaved(secureLocalStore.getItem(draftsKey(userId))), card);
                        if (r.full) return false;
                        secureLocalStore.setItem(draftsKey(userId), serializeSaved(r.list));
                        return true;
                    } catch { return false; }
                }}
                onClose={() => onClose(null)} onScheduled={id => onClose(id ?? null)} />
        </div>
    </ClModal>
);

export default NewScheduledDialog;
