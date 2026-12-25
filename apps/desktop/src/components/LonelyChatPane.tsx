import React, { useEffect, useState } from 'react';
import { Keys } from './mascot/Keys';
import { ClButton } from './ClButton';
import '../styles/lonely-chat.css';
import * as i18n from '../i18n';

const QUIP_MS = 6000;

/**
 * The chat area of the DMs / Groups tab when there is no conversation of that
 * kind to show: no message box, just Keys being a bit lonely about it.
 */
export const LonelyChatPane: React.FC<{ type: 'dm' | 'group'; onAction: () => void }> = ({ type, onAction }) => {
    const [quip, setQuip] = useState(0);
    useEffect(() => {
        const timer = window.setInterval(() => setQuip(q => q + 1), QUIP_MS);
        return () => window.clearInterval(timer);
    }, []);
    const quips = [
        i18n.t('So… it’s just you and me.'),
        i18n.t('Hello? …hello? …hello?'),
        i18n.t('All these arms and nobody to high-five.'),
        i18n.t('I’d wave at your friends, but…'),
    ];
    return (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center px-6 py-10 text-center">
            <span key={quip % quips.length} className="cl-lonely-quip" aria-hidden="true">{quips[quip % quips.length]}</span>
            <span className="cl-lonely-keys"><Keys size={120} wave lively /></span>
            <h2 className="text-lg font-medium mt-4" style={{ fontFamily: 'var(--cl-font-display)', color: 'var(--cl-text)' }}>
                {type === 'dm' ? i18n.t('No friends in here yet') : i18n.t('No group chats yet')}
            </h2>
            <p className="text-sm mt-2 mb-4" style={{ color: 'var(--cl-faint)', maxWidth: 320 }}>
                {type === 'dm' ? i18n.t('Add a friend and this place fills right up.') : i18n.t('Start a group and get the gang in here.')}
            </p>
            <ClButton size="sm" onClick={onAction}>
                {type === 'dm' ? i18n.t('Find friends') : i18n.t('New group')}
            </ClButton>
        </div>
    );
};
