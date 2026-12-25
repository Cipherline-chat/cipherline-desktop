/**
 * Is a form card's form kept from this member? The server names the boxes it hides from them (`hidden`), and a form's
 * id is its box. Asked once per install per minute, however many cards there are; no answer means "not known", and
 * the form itself says so kindly when it is opened.
 */
import { useEffect, useState } from 'react';
import { docsApi } from '../dataApi';

const FRESH_MS = 60_000;
const asked = new Map<string, { at: number; hidden: Promise<ReadonlySet<string>> }>();

export function hiddenBoxes(token: string, installId: string, now = Date.now()): Promise<ReadonlySet<string>> {
    const key = `${installId}\n${token}`;
    const had = asked.get(key);
    if (had && now - had.at < FRESH_MS) return had.hidden;
    const hidden = docsApi.docs(token, installId, []).then(r => new Set(r.hidden) as ReadonlySet<string>)
        .catch(() => { asked.delete(key); return new Set<string>(); });
    asked.set(key, { at: now, hidden });
    return hidden;
}

/** The form a card's button opens (`{"form":"f123"}`), or null. */
export function formOfPayload(payload: string): string | null {
    try {
        const form = (JSON.parse(payload) as { form?: unknown } | null)?.form;
        return typeof form === 'string' ? form : null;
    } catch { return null; }
}

export function useNotForMe(token: string | null, installId: string, form: string | null): boolean {
    const [hidden, setHidden] = useState(false);
    useEffect(() => {
        setHidden(false);
        if (!token || !form) return;
        let live = true;
        void hiddenBoxes(token, installId).then(boxes => { if (live) setHidden(boxes.has(form)); });
        return () => { live = false; };
    }, [token, installId, form]);
    return hidden;
}
