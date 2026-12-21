import React, { useEffect, useRef, useState } from 'react';
import { ClSearch } from './cl/ClInput';

/** How long typing pauses before the query reaches the chat (ms). Clearing the box is immediate. */
export const CHAT_SEARCH_DEBOUNCE_MS = 150;

type Props = Omit<React.ComponentProps<typeof ClSearch>, 'value' | 'onChange'> & {
    /** The query the chat is currently showing. */
    value: string;
    /** Called with the new query after typing pauses (or at once when the box is cleared). */
    onCommit: (query: string) => void;
};

/**
 * The chat-search input. What is typed lives HERE; only a settled query is handed up, so a keystroke re-renders
 * this box and not the whole Dashboard + chat (the search used to redraw everything per keystroke). A change of
 * `value` from outside (a chat switch clears it) replaces the text.
 */
const ChatSearchBox: React.FC<Props> = ({ value, onCommit, ...rest }) => {
    const [text, setText] = useState(value);
    const committed = useRef(value);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const commitRef = useRef(onCommit);
    useEffect(() => { commitRef.current = onCommit; });

    useEffect(() => {
        if (value !== committed.current) {
            committed.current = value;
            if (timer.current) { clearTimeout(timer.current); timer.current = null; }
            setText(value);
        }
    }, [value]);
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    const publish = (q: string) => {
        timer.current = null;
        if (q === committed.current) return;
        committed.current = q;
        commitRef.current(q);
    };

    return (
        <ClSearch
            {...rest}
            value={text}
            onChange={e => {
                const q = e.target.value;
                setText(q);
                if (timer.current) clearTimeout(timer.current);
                if (!q.trim()) publish(q);
                else timer.current = setTimeout(() => publish(q), CHAT_SEARCH_DEBOUNCE_MS);
            }}
        />
    );
};

export default ChatSearchBox;
