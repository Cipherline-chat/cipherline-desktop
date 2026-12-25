/** §40 Hand a message to an app: the member right-clicks a message and picks one of the app's entries. */
import { ACTION_ID_RE, APP_USER_ID_RE, OPAQUE_ID_RE } from '../ids';
import { s } from '../schema';
import { isPlainObject, refuseUnknownFields, type AbilityContract } from './types';

export const MessageLimits = {
    MESSAGE_ACTIONS_MAX: 3,
    MESSAGE_ACTION_LABEL_MAX: 40,
    MESSAGE_TEXT_MAX: 16_000,
    MESSAGE_ATTACHMENTS_MAX: 10,
    MESSAGE_LINK_MAX: 512,
    MESSAGE_READ_BYTES: 4 * 1024 * 1024,
    /** `message.done`'s note, shown by Cipherline after the app's name. */
    MESSAGE_NOTE_MAX: 80,
    MESSAGE_AUTHOR_NAME_MAX: 64,
    /** Attachment contents handed to one frame, together. */
    MESSAGE_HELD_BYTES: 200 * 1024 * 1024,
} as const;
export const MessageErrors = [] as const;

export interface MessageActionDecl {
    id: string;
    label: string;
    /** A declared action the member needs; absent = anyone who can use the app. */
    action?: string;
}

const h = s.str({ re: OPAQUE_ID_RE });
const handOver = s.str({ re: OPAQUE_ID_RE });
export const PickedMessageSchema = s.obj({
    text: s.str({ max: MessageLimits.MESSAGE_TEXT_MAX }),
    /** null: not somebody this app may know here. */
    author: s.any(s.nul, s.str({ re: APP_USER_ID_RE })),
    /** The name shown beside the message when the member handed it over. */
    author_name: s.str({ max: MessageLimits.MESSAGE_AUTHOR_NAME_MAX }),
    at_ms: s.int(0),
    /** A link that takes a member who may see the message to it. */
    link: s.str({ max: MessageLimits.MESSAGE_LINK_MAX }),
    /** `h` only for the ones whose contents the member ticked; read with `message.read`. */
    attachments: s.arr(s.obj({ name: s.str({ min: 1, max: 255 }), size: s.int(0), mime: s.str({ max: 127 }), h }, ['h']), { max: MessageLimits.MESSAGE_ATTACHMENTS_MAX }),
});

export const messageContract: AbilityContract = {
    name: 'message',
    capabilities: ['message.pick'],
    methods: {
        /** The app is ready for `message.picked`; one waiting from the press that opened it comes at once. */
        'message.listen': { needs: 'message.pick', params: s.empty, result: s.empty },
        /** The app's short answer to a hand-over, shown by Cipherline. `id` absent: the latest one. Once each. */
        'message.done': {
            needs: 'message.pick',
            params: s.obj({ id: handOver, ok: s.bool, note: s.str({ max: MessageLimits.MESSAGE_NOTE_MAX }) }, ['id', 'note']),
            result: s.empty,
        },
        /** Take the member to the message behind a `link` this app was given (a press). Says nothing back about it. */
        'message.show': { needs: 'message.pick', params: s.obj({ link: s.str({ min: 1, max: MessageLimits.MESSAGE_LINK_MAX }) }), result: s.empty },
        'message.read': {
            needs: 'message.pick',
            params: s.obj({ h, at: s.int(0), len: s.int(1, MessageLimits.MESSAGE_READ_BYTES) }),
            result: s.obj({ bytes: s.bytes(MessageLimits.MESSAGE_READ_BYTES), eof: s.bool }),
        },
    },
    events: { 'message.picked': s.obj({ id: handOver, action: s.str({ re: ACTION_ID_RE }), message: PickedMessageSchema }) },
    press: ['message.show'],
    person: [],
    features: ['message.pick'],
    manifestFields: ['message_actions'],
    checkManifest: ({ manifest, caps, actionIds, errs }) => {
        const has = caps.includes('message.pick');
        const list = manifest.message_actions;
        if (list === undefined) { if (has) errs.push('capabilities: "message.pick" requires message_actions'); return; }
        if (!has) errs.push('message_actions: requires the "message.pick" capability');
        if (!Array.isArray(list) || list.length < 1 || list.length > MessageLimits.MESSAGE_ACTIONS_MAX) {
            errs.push(`message_actions: 1-${MessageLimits.MESSAGE_ACTIONS_MAX} entries`);
            return;
        }
        const seen = new Set<string>();
        list.forEach((a, i) => {
            const w = `message_actions[${i}]`;
            if (!isPlainObject(a)) { errs.push(`${w}: expected object`); return; }
            refuseUnknownFields(a, ['id', 'label', 'action'], w, errs);
            if (typeof a.id !== 'string' || !ACTION_ID_RE.test(a.id)) errs.push(`${w}.id: bad id`);
            else if (seen.has(a.id)) errs.push(`${w}.id: duplicate "${a.id}"`);
            else seen.add(a.id);
            if (typeof a.label !== 'string' || a.label.length < 1 || a.label.length > MessageLimits.MESSAGE_ACTION_LABEL_MAX) errs.push(`${w}.label: 1-${MessageLimits.MESSAGE_ACTION_LABEL_MAX} characters`);
            if (a.action !== undefined && (typeof a.action !== 'string' || !actionIds.has(a.action))) errs.push(`${w}.action: must name a declared action`);
        });
    },
};
