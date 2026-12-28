/** The `message` ability on this host (contract §40): the frame's side. The member's side is menu.ts and HandOverSheet.tsx. */
import { t } from '../../../i18n';
import { MiniappError } from '../../contract';
import type { DesktopAbility } from '../types';
import { answer, cleanNote, drop, fileOf, listen } from './handover';
import { parseMessageLink, requestShowMessage } from './link';

export const messageAbility: DesktopAbility = {
    name: 'message',
    methods: ['message.listen', 'message.read', 'message.done', 'message.show'],
    features: (d) => (d.manifest.capabilities.includes('message.pick') && d.surface !== 'settings' ? ['message.pick'] : []),
    handlers: (d) => ({
        'message.listen': async () => {
            if (d.surface === 'settings') throw new MiniappError('MINIAPP_NOT_ALLOWED', 'messages are handed to the app, not to its settings', 'not_here');
            listen(d.owner, d.view.installId, (h) => d.emit('message.picked', { id: h.id, action: h.action, message: h.message }));
        },
        'message.read': async (p) => {
            const file = fileOf(d.owner, p.h as string);
            if (!file) throw new MiniappError('MINIAPP_NOT_FOUND', 'no such file');
            const at = p.at as number, len = p.len as number;
            const bytes = await file.read(at, len);
            return { bytes, eof: at + bytes.byteLength >= file.size };
        },
        'message.done': async (p) => {
            if (!answer(d.owner, p.id as string | undefined)) throw new MiniappError('MINIAPP_NOT_FOUND', 'nothing to answer');
            const note = cleanNote(p.note);
            // The toast carries the app's name as its title, so the app's words are never taken for Cipherline's.
            d.ui.toast(note || (p.ok ? t('Added to {app}', { app: d.manifest.name }) : t('{app} could not use that message', { app: d.manifest.name })));
        },
        'message.show': async (p) => {
            const to = parseMessageLink(p.link);
            if (!to) throw new MiniappError('MINIAPP_BAD_REQUEST', 'not a message link');
            requestShowMessage({ serverId: d.view.serverId, ...to });
        },
    }),
    dispose: drop,
};
