import React, { useState } from 'react';
import { AgeDeclarePromptView } from './AgeDeclarePrompt';
import { ageDeclareError } from '../utils/ageDeclare';

/** Dev-only (App.tsx, `?age-harness`): the prompt open over an empty screen, for screenshots.
 *  `&err=1` shows it with an error line; `&dob=1990-05-20` pre-fills the date. */
export const AgeDeclarePromptHarness: React.FC = () => {
    const q = new URLSearchParams(window.location.search);
    const [dob, setDob] = useState(q.get('dob') ?? '');
    return (
        <div className="bg-cl-deep" style={{ minHeight: '100vh' }}>
            <AgeDeclarePromptView
                open
                busy={false}
                error={q.has('err') ? ageDeclareError({ response: { status: 409, data: { code: 'AGE_CHANGE_NEEDS_SUPPORT' } } }) : null}
                dob={dob}
                onDob={setDob}
                onSubmit={() => {}}
                onLater={() => {}}
            />
        </div>
    );
};
