import React, { useState } from 'react';
import { X } from 'lucide-react';
import * as i18n from '../../i18n';
import { finishSayHi, sayHiDone } from '../../utils/sayHi';

/** A row of first lines above the message box for someone new to a server (utils/sayHi.ts). */
export const SayHiStarters: React.FC<{ userId: string; onPick: (text: string) => void }> = ({ userId, onPick }) => {
    const [gone, setGone] = useState(() => sayHiDone(userId));
    if (gone) return null;
    const finish = () => { finishSayHi(userId); setGone(true); };
    const lines = [i18n.t('👋 Hey everyone!'), i18n.t('Just joined. What’s up?'), i18n.t('Hi! What do people do here?')];
    return (
        <div className="mx-2 mb-1 flex items-center gap-2 rounded-2xl border border-cl-border bg-cl-surface px-3 py-2" role="group" aria-label={i18n.t('Say hi')} data-testid="say-hi">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[11.5px] font-semibold text-cl-muted">{i18n.t('Say hi')}</span>
                {lines.map(line => (
                    <button key={line} type="button" onClick={() => { finish(); onPick(line); }} className="max-w-full truncate rounded-full border border-cl-border px-2.5 py-1 text-[12px] text-cl-text hover:border-cl-glow focus-visible:border-cl-glow">
                        {line}
                    </button>
                ))}
            </div>
            <button type="button" onClick={finish} aria-label={i18n.t('Dismiss')} className="shrink-0 rounded-full p-1 text-cl-muted hover:text-cl-text">
                <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
        </div>
    );
};
