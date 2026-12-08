// Shared heuristics: what counts as user-visible copy, and how to turn source
// text into ICU message text. Used by the codemod (wrap.mjs), the extractor
// (extract.mjs) and the hardcoded-string test (src/i18n/hardcoded.test.ts).

/** Names that stay as they are in every language (docs/i18n.md). */
export const BRAND_WORDS = [
    'Cipherline', 'Cipherline Next', 'Cipherline Pro', 'Pro', 'Discord', 'Steam', 'Windows', 'macOS', 'Linux',
    'Google Drive', 'Google', 'Stripe', 'LiveKit', 'Klipy', 'KLIPY', 'GIPHY', 'Tenor', 'Spotify', 'Twitch',
    'YouTube', 'GitHub', 'Xbox', 'PlayStation', 'Epic Games', 'Battle.net', 'Apple', 'iOS', 'Android',
    'WebRTC', 'Signal', 'Wayland', 'X11', 'PipeWire', 'NVIDIA', 'AMD', 'Intel', 'DeepFilterNet', 'RNNoise',
    'H.264', 'H.265', 'HEVC', 'AV1', 'VP8', 'VP9', 'Opus', 'GIF', 'GIFs', 'PNG', 'JPEG', 'WebP', 'SVG', 'MP4',
    'PDF', 'CSV', 'JSON', 'URL', 'URLs', 'QR', 'TOTP', 'Ed25519', 'X25519', 'AES-256-GCM', 'HKDF', 'SHA-256',
    'E2EE', 'IP', 'OK',
];

const BRAND_RE = new RegExp(`^(?:${BRAND_WORDS.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`);

/** No letters, or only brand names / symbols / numbers. */
export function isNonText(s) {
    const t = s.trim();
    if (!/\p{L}/u.test(t)) return true;
    if (BRAND_RE.test(t)) return true;
    // "Cipherline · Pro", "Steam / Discord"
    const words = t.split(/[\s·•|/,+&()–—-]+/).filter(Boolean);
    if (words.length && words.every(w => BRAND_RE.test(w) || !/\p{L}/u.test(w))) return true;
    return false;
}

/** Looks like code, not copy: identifiers, class lists, URLs, CSS, keys. */
export function looksLikeCode(s) {
    const t = s.trim();
    if (/^(https?:|mailto:|data:|blob:|wss?:|file:|cipherline:|\/\/)/i.test(t)) return true;
    if (/^[.#/~]?[\w-]+(\/[\w.-]+)+$/.test(t)) return true; // paths
    if (/^(var\(|rgba?\(|hsla?\(|calc\(|url\(|linear-gradient|radial-gradient|#[0-9a-f]{3,8}$)/i.test(t)) return true;
    if (/^[a-z0-9_.:@$#\/-]+$/.test(t)) return true; // lower-case identifier-ish, no spaces
    if (/^[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+$/.test(t)) return true; // camelCase
    if (/^[A-Z0-9_]{2,}$/.test(t) && t.includes('_')) return true; // CONST_CASE
    if (/^[a-z0-9-]+(\s+[a-z0-9-]+)*$/.test(t) && /-/.test(t)) return true; // css class list "cl-btn is-on"
    if (/^[\w-]+=/.test(t)) return true;
    if (/[{}<>]/.test(t) && /[;=]/.test(t)) return true;
    if (/^\s*[\w-]+\s*:\s*[^:]+;/.test(t)) return true; // css declaration
    // Tailwind / class lists: "text-[10px] font-mono uppercase", "dock-card rounded-[14px] p-4"
    const toks = t.split(/\s+/);
    if (toks.length > 1 && /^[\x00-\x7F]+$/.test(t) && !/[A-Z]/.test(t.replace(/\[[^\]]*\]/g, ''))
        && toks.filter(w => /[a-z][-:\[\]\/]|[-:\[\]\/][a-z0-9]/.test(w)).length >= toks.length / 2) return true;
    if (/^[a-z-]+\[[^\]]+\]/.test(t)) return true;
    return false;
}

/**
 * Prose-ish: worth translating in a weak context (a ternary, a return, a
 * variable). Strong contexts (JSX text, text attributes) use isNonText only.
 */
export function isProse(s) {
    const t = s.trim();
    if (isNonText(t) || looksLikeCode(t)) return false;
    if (/\s/.test(t) && /\p{L}{2,}/u.test(t)) return true; // two+ words
    if (/^\p{Lu}\p{Ll}+[.!?…]?$/u.test(t)) return true; // "Online", "Muted."
    if (/^\p{Lu}\p{Ll}+(-\p{Ll}+)+[.!?…]?$/u.test(t)) return true; // "Sub-category"
    if (/[^\x00-\x7F]/.test(t) && /\p{L}/u.test(t) && !/^[\p{Ll}\d_-]+$/u.test(t)) return true;
    return false;
}

/** JSX attributes whose string value is shown to people. */
export const TEXT_ATTRS = new Set([
    'title', 'placeholder', 'alt', 'label', 'aria-label', 'aria-description', 'aria-roledescription',
    'aria-valuetext', 'aria-placeholder', 'tooltip', 'description', 'hint', 'subtitle', 'heading', 'helperText',
    'emptyText', 'emptyLabel', 'confirmLabel', 'cancelLabel', 'confirmText', 'cancelText', 'message', 'caption',
    'sublabel', 'subLabel', 'prompt', 'header', 'body', 'text', 'detail', 'details', 'note', 'tip', 'eyebrow',
    'kicker', 'lede', 'blurb', 'summary', 'question', 'actionLabel', 'buttonLabel', 'ctaLabel', 'primaryLabel',
    'secondaryLabel', 'okLabel', 'doneLabel', 'saveLabel', 'busyLabel', 'loadingLabel', 'errorText', 'error',
    'warning', 'info', 'successText', 'badge', 'badgeLabel', 'chip', 'tag', 'name', 'displayName', 'value',
    'srLabel', 'ariaLabel', 'labelOn', 'labelOff', 'onLabel', 'offLabel', 'titleText', 'headline', 'subhead',
    'subheading', 'explanation', 'reason', 'legend', 'unit', 'suffix', 'prefix', 'status', 'statusText',
]);

/** Attributes that are text only when the value reads as prose (they are often ids/enums). */
export const WEAK_TEXT_ATTRS = new Set(['name', 'value', 'tag', 'status', 'unit', 'suffix', 'prefix', 'error', 'warning', 'info', 'chip', 'badge', 'text']);

/** Object-literal keys whose string value is shown to people. */
export const TEXT_PROPS = new Set([
    'label', 'title', 'description', 'desc', 'placeholder', 'message', 'hint', 'tooltip', 'subtitle', 'heading',
    'body', 'text', 'caption', 'confirmLabel', 'cancelLabel', 'confirmText', 'cancelText', 'emptyText', 'ariaLabel',
    'detail', 'details', 'summary', 'help', 'helpText', 'note', 'blurb', 'tip', 'eyebrow', 'sublabel', 'subLabel',
    'actionLabel', 'buttonLabel', 'cta', 'ctaLabel', 'prompt', 'question', 'answer', 'explanation', 'lede',
    'kicker', 'headline', 'name', 'short', 'long', 'shortLabel', 'longLabel', 'verb', 'noun', 'past', 'present',
    'status', 'statusText', 'reason', 'warning', 'error', 'info', 'success', 'legend', 'header', 'footer', 'quote',
    'whatItDoes', 'tagline', 'sub', 'lead', 'copy', 'line', 'line1', 'line2', 'hintText',
    'okLabel', 'doneLabel', 'saveLabel', 'busyLabel', 'loadingLabel', 'primary', 'secondary', 'srLabel', 'badge',
    'tone', 'unit', 'empty', 'emptyLabel', 'none', 'notice', 'onLabel', 'offLabel', 'aria', 'alt',
]);

/** Object keys that are prose-only (often enum-valued). */
export const WEAK_TEXT_PROPS = new Set(['name', 'status', 'tone', 'unit', 'primary', 'secondary', 'short', 'long', 'line', 'sub', 'none', 'empty', 'error', 'info', 'success', 'warning', 'aria', 'copy', 'past', 'present']);

/** Setter / call names whose string argument is shown to people. */
export const TEXT_CALL_RE = /^(set(?:[A-Z]\w*?)?(Error|Err|Status|Message|Msg|Notice|Hint|Label|Text|Title|Warning|Warn|Info|Toast|Banner|Caption|Placeholder|Desc|Description|Reason|Feedback|Result|Note|Copy|Prompt|Problem|Detail|Details|Summary|Announce|Announcement|Headline|Subtitle|Heading|Tip|Live)|alert|confirm|announce|announcePolite|announceAssertive|showToast|toast|notify|pushToast|flash|showError|showWarning|showInfo|showSuccess|reportError|fail|warnUser|setAria)$/;

/** Variable names whose string initializer is copy. */
export const TEXT_VAR_RE = /(label|text|title|desc|description|message|msg|caption|hint|tooltip|heading|placeholder|subtitle|prompt|copy|verb|noun|word|headline|blurb|summary|notice|reason|lede|kicker|eyebrow|cta|aria|status|line|tip|question|empty|word)s?$/i;

/** Function names whose returned strings are copy. */
export const TEXT_FN_RE = /(label|text|title|desc|description|message|msg|caption|hint|tooltip|heading|placeholder|subtitle|prompt|copy|summary|reason|status|phrase|word|words|name|describe|explain|wording|blurb|line|headline|verb|noun|ago|relative|pretty|human|friendly|display|format\w*|fmt\w*|plural\w*|says?|tell|announce\w*|note|notice|tip|help|empty)$/i;

// ── JSX whitespace (React/Babel cleanJSXElementLiteralChild) ────────────────

/** The text a JsxText renders, exactly as React would. */
export function jsxTextValue(raw) {
    const lines = raw.split(/\r\n|\n|\r/);
    let last = 0;
    for (let i = 0; i < lines.length; i++) if (/[^ \t]/.test(lines[i])) last = i;
    let str = '';
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const first = i === 0;
        const isLast = i === lines.length - 1;
        const nonEmptyLast = i === last;
        let trimmed = line.replace(/\t/g, ' ');
        if (!first) trimmed = trimmed.replace(/^[ ]+/, '');
        if (!isLast) trimmed = trimmed.replace(/[ ]+$/, '');
        if (trimmed) {
            if (!nonEmptyLast) trimmed += ' ';
            str += trimmed;
        }
    }
    return decodeEntities(str);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', middot: '·', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bull: '•', times: '×', copy: '©', rarr: '→', larr: '←', thinsp: ' ', zwj: '‍', zwnj: '‌' };
export function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
        if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
        return ENTITIES[e] ?? m;
    });
}

// ── ICU escaping ─────────────────────────────────────────────────────────────

/** Literal text → ICU message text (DOUBLE_OPTIONAL apostrophes). */
export function icuEscape(text, inPlural = false) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        const next = text[i + 1];
        if (c === "'") {
            out += (next === '{' || next === '}' || next === "'" || next === '<' || (inPlural && next === '#') || next === undefined && false) ? "''" : "'";
        } else if (c === '{' || c === '}') {
            out += `'${c}'`;
        } else if (c === '<' && next !== undefined && /[A-Za-z0-9_/-]/.test(next)) {
            out += "'<'";
        } else if (c === '#' && inPlural) {
            out += "'#'";
        } else {
            out += c;
        }
    }
    return out;
}

/** A JS string literal for `s` (single quotes, like the codebase). */
export function jsString(s) {
    return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}'`;
}
