# Translating Cipherline

The app's copy lives in `src/i18n/messages.json` (English, written by `extract.mjs`).
Each language is `src/i18n/locales/<code>.json`: `{ "<English message>": "<translation>" }`.
The Rust host (Cipherline Next: tray, native dialogs, toasts) has its own small catalogs in
`apps/desktop-host/i18n/<code>.json`, same format.

## Workflow

```bash
node scripts/i18n/extract.mjs                    # refresh messages.json, print coverage per language
node scripts/i18n/translate-prep.mjs de          # write untranslated messages as chunks: i18n-work/de/in-NN.json
#   … translate: write i18n-work/de/out-NN.json ({ "<n>": "<translation>" }) for each in-NN.json …
node scripts/i18n/merge.mjs de                   # validate + merge into src/i18n/locales/de.json, list rejects
node scripts/i18n/extract.mjs --check            # release gate: every language complete and valid
```

`i18n-work/` is scratch (gitignored). `merge.mjs` never writes an entry that fails validation.

## Rules (every language)

1. **Message syntax is ICU MessageFormat.** Keep every `{placeholder}` exactly (same name, never translated),
   every `<tag>…</tag>` and `<tag/>` (translate the text inside, keep the tag; you may move it), and `#` inside
   plurals. Never add a placeholder that is not in the English.
2. **Plurals:** `{n, plural, one {…} other {…}}` — give the branches YOUR language needs: Polish/Russian/Ukrainian
   `one few many other`; Japanese/Korean/Chinese/Vietnamese/Indonesian only `other`; French/Spanish/Italian/
   Portuguese/German/Dutch/Turkish/Hindi `one other` (French/Spanish/Italian/Portuguese also accept `many`, not
   required). Keep `=0`/`=1` exact branches if the English has them. English-only plural tricks (`{noun}s`) may
   be rephrased so the sentence is grammatical.
3. **Apostrophes:** an ASCII `'` directly before `{` or `<` starts an ICU quote and breaks the message. Use the
   typographic `’` (U+2019) for elisions: `l’{name}`, `dell’{app}`.
4. **Keep these as they are:** Cipherline, Cipherline Next, Pro, Discord, Steam, Windows, macOS, Linux, Google
   Drive, KLIPY, GIPHY, Spotify, Twitch, YouTube, Xbox, PlayStation, file formats (GIF, PNG, PDF…), codecs,
   `@mentions`, `#channel`, keyboard keys in `<kbd>` (translate the key name only where the OS does: Ctrl→Strg
   in German).
5. **Security words must stay exact.** Use the terms Signal and WhatsApp use in your language:
   end-to-end encrypted, encryption key, recovery key, safety number, verify, device, backup, two-factor
   authentication, sign in / sign out. Never soften a warning ("cannot be undone", "anyone who has it can read
   your messages") and never add a promise the English does not make.
6. **Tone:** short, friendly, plain. Informal address where chat apps use it: German *du*, French *tu*, Spanish
   *tú*, Portuguese (Brazil) *você*, Italian *tu*, Dutch *je*, Polish *ty*, Turkish *sen*, Russian *ты*,
   Ukrainian *ти*, Indonesian *kamu*, Vietnamese *bạn*; Japanese です/ます; Korean 해요체; Chinese 你; Hindi आप.
7. **Length:** UI labels (buttons, menu items, tabs) should be about as short as the English. Prefer the
   shorter of two correct options. Don't add trailing punctuation the English lacks.
8. **Playful lines** (easter eggs, loading quips) — translate the joke, not the words; keep it short.
9. Legal text (terms, privacy policy) is NOT in these catalogs and is never machine-translated without the
   owner's go-ahead.
