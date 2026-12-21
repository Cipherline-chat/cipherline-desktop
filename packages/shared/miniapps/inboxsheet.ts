// What the send sheet of the private inbox shows (contract §16.5): every value of the answer, in the words of the app.
// Shared by the hosts and the SDK harness, so an app's author sees exactly what a member will see.

/** An app's names for its own short ids: `fields` for keys of the body, `values` for strings in it. Never sealed or sent. */
export interface InboxLabels { fields?: Record<string, string>; values?: Record<string, string> }
export interface AnswerRows { values: Array<{ label: string; value: string }>; /** Values there was no room for. */ more: number }

export const INBOX_LABEL_CHARS = 160;
export const INBOX_LABEL_COUNT = 600;
/** Only something that looks like an id is replaced by a label; what a person typed is shown as they typed it. */
export const INBOX_LABEL_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ROWS = 300;
const VALUE_CHARS = 500;

/**
 * The answer as the member sees it before it is sent. Labels only rename: a value is never left out because of one. An app
 * can name things wrongly, just as it could encode what was typed; it sees everything anyway, and the sheet says so.
 */
export function describeAnswer(body: unknown, labels: InboxLabels = {}): AnswerRows {
    const out: AnswerRows = { values: [], more: 0 };
    const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, INBOX_LABEL_CHARS);
    const look = (m: Record<string, string> | undefined, k: string) => (m && INBOX_LABEL_KEY_RE.test(k) && Object.prototype.hasOwnProperty.call(m, k) ? clean(String(m[k])) : undefined);
    const clip = (s: string) => (s.length > VALUE_CHARS ? `${s.slice(0, VALUE_CHARS)}…` : s);
    const scalar = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
    const word = (v: unknown) => (typeof v === 'string' ? look(labels.values, v) || v : String(v ?? ''));
    const walk = (path: string[], v: unknown, depth: number) => {
        const put = (value: string) => {
            if (out.values.length >= ROWS) { out.more++; return; }
            // A key the app gave an empty name (a wrapper) is left out of the path, unless nothing would be left to say.
            const names = path.map((k) => look(labels.fields, k) ?? k).filter(Boolean);
            out.values.push({ label: (names.length ? names : path).join(' · '), value: clip(value) });
        };
        if (scalar(v)) put(word(v));
        else if (Array.isArray(v) && v.every(scalar)) put(v.map(word).join(', '));
        else if (depth > 4) put(JSON.stringify(v));
        else for (const [k, x] of Object.entries(v as object)) walk([...path, k], x, depth + 1);
    };
    walk([], body, 0);
    return out;
}
