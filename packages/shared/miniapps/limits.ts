/** Numeric limits from contract §3, §4.4, §7.4-7.6, §8, §9. One place, so hosts and API cannot drift. */

import { ABILITY_LIMITS } from './abilities';

export const MINIAPP_BRIDGE_VERSION = 1;
export const MINIAPP_MANIFEST_VERSION = 1;

export const MiniappLimits = {
    // §3.1 bundle
    BUNDLE_MAX_FILES: 2000,
    BUNDLE_MAX_BYTES: 200 * 1024 * 1024,
    BUNDLE_PATH_MAX: 128,
    // §3.4 cache
    CACHE_DEFAULT_BYTES: 200 * 1024 * 1024,
    CACHE_MIN_BYTES: 50 * 1024 * 1024,
    CACHE_MAX_BYTES: 2 * 1024 * 1024 * 1024,
    CACHE_UNUSED_DAYS: 30,
    // §4.4 frame
    BRIDGE_MESSAGE_BYTES: 256 * 1024,      // the JSON part of one message; binary fields are counted separately
    BRIDGE_BINARY_BYTES: 25 * 1024 * 1024,  // all ArrayBuffer/typed-array fields of one request together (= FILE_UPLOAD_INPUT_BYTES)
    BRIDGE_REQUESTS_PER_SECOND: 100,
    BRIDGE_REQUEST_BURST: 200,
    FRAME_MEMORY_WARN_BYTES: 1536 * 1024 * 1024, // the member is told, nothing closes
    FRAME_MEMORY_BYTES: 4 * 1024 * 1024 * 1024, // a runaway: closed so the PC and Cipherline stay usable
    FRAME_CPU_VISIBLE_PERCENT: 90,
    FRAME_CPU_VISIBLE_SECONDS: 20,
    FRAME_CPU_HIDDEN_PERCENT: 10,
    FRAME_CPU_HIDDEN_SECONDS: 60,
    HIDDEN_UNLOAD_SECONDS: 60,
    CONCURRENT_FRAMES: 4,
    HELLO_TIMEOUT_MS: 10_000,
    // §7 state
    EVENT_PLAINTEXT_BYTES: 16 * 1024,
    EVENT_SEALED_BYTES: 22 * 1024,
    EVENTS_PER_SECOND: 20,
    EVENT_BURST: 40,
    SNAPSHOT_BYTES: 1024 * 1024,
    SNAPSHOT_MIN_EVENTS: 200,
    SNAPSHOT_MIN_EVENT_BYTES: 1024 * 1024,
    SESSION_LIVE_EVENTS: 10_000,
    PRIVATE_SESSIONS_PER_MEMBER: 20,
    PRIVATE_SESSION_IDLE_DAYS: 30,
    PREFS_BYTES: 16 * 1024,
    // §19 rooms: a session people join, leave and invite others to
    ROOM_MEMBERS_MAX: 1000,
    ROOMS_PER_MEMBER: 10,
    ROOMS_PER_INSTALL: 10_000,
    ROOM_LIST_PAGE: 50,
    ROOM_MEMBER_PAGE: 200,
    ROOM_FACES: 6,
    /** The room's card (title, one line, the app's own data) as JSON. */
    ROOM_CARD_BYTES: 1024,
    ROOM_TITLE_MAX: 80,
    ROOM_SUBTITLE_MAX: 120,
    ROOM_IDLE_DAYS: 14,
    /** §20 who has a session open now: people named in one `session.here` (the count is exact). */
    HERE_USERS_MAX: 200,
    // §8 shelf
    FILE_MAX_BYTES_FREE: 10 * 1024 * 1024,
    FILE_MAX_BYTES_PRO: 100 * 1024 * 1024,
    // files.upload input, BEFORE the host re-encodes (§8.2). The stored file is the encoder's output and is what max_bytes
    // caps. The encoder applies its own tighter per-class input caps (audio 8 MB, image 25 MB).
    FILE_UPLOAD_INPUT_BYTES: 25 * 1024 * 1024,
    FILE_NAME_MAX: 128,
    FILE_LABELS_MAX: 8,
    FILE_LABEL_MAX: 64,
    // §9
    CARD_PAYLOAD_BYTES: 1024,
    CARD_MIN_INTERVAL_MS: 10_000,
    CARD_ACTIVATION_WINDOW_MS: 5_000,
    // §9.5 app links (2026-12-15): the title after `#t=`; the payload after `#o=` is CARD_PAYLOAD_BYTES
    APP_LINK_TITLE_MAX: 80,
    APP_LINK_URL_MAX: 4096,
    FULLSCREEN_ACTIVATION_WINDOW_MS: 1_000,
    SOUND_MIN_INTERVAL_MS: 200,
    SETTING_TEXT_MAX: 200,
    // §17.1 app notifications (the counts are enforced by the API)
    NOTIFY_TO_MAX: 50,
    NOTIFY_TEXT_MAX: 120,
    NOTIFY_OPEN_BYTES: 1024,
    NOTIFY_SENDS_PER_MINUTE: 10,
    /** §25.2 `notify.news`: per member per app, and for the whole app. */
    NEWS_PER_MINUTE: 3,
    NEWS_PER_HOUR: 20,
    NEWS_INSTALL_PER_HOUR: 60,
    /** Kept per app; older ones are dropped (the channel list says 99+ anyway). */
    NEWS_KEEP: 100,
    NEWS_KEEP_DAYS: 30,
    NOTIFY_SENDS_PER_HOUR: 60,
    NOTIFY_RECIPIENTS_PER_SENDER_HOUR: 200,
    NOTIFY_PER_RECIPIENT_HOUR: 30,
    NOTIFY_INSTALL_SENDS_PER_HOUR: 600,
    NOTIFY_KEEP_DAYS: 3,
    /** `notify.mine` (§17.1): reminders one member keeps of one app on one device, and all of them together as JSON. */
    NOTIFY_MINE_MAX: 50,
    NOTIFY_MINE_BYTES: 16_384,
    /** §17.2 / §17.3 host sheets need a fresh click. */
    SHEET_ACTIVATION_WINDOW_MS: 5_000,
    // §16.2 topics
    TOPICS_PER_INSTALL: 20_000,
    TOPIC_EVENTS: 10_000,
    TOPICS_PER_MEMBER_PER_DAY: 100,
    TOPIC_APPENDS_PER_MEMBER_PER_DAY: 2_000,
    TOPIC_LIST_PAGE: 100,
    TOPIC_EVENT_PAGE: 200,
    TOPIC_LIST_IDS: 50,
    TOPIC_REDACT_SEQS: 50,
    TOPIC_SLOW_MODE_MAX_S: 3600,
    // §16.3-16.7 inbox
    INBOX_BODY_BYTES: 64 * 1024,
    INBOX_PAD_BYTES: 4096,
    INBOX_REASON_BYTES: 1024,
    INBOX_FILES: 5,
    INBOX_FILE_BYTES: 10 * 1024 * 1024,
    INBOX_READERS: 50,
    INBOX_READER_DEVICES: 200,
    INBOX_PER_BOX: 5_000,
    INBOX_ROWS_PER_MEMBER: 50,
    /** Holders of the inbox's `read_action`: they also keep notes and keys there. */
    INBOX_ROWS_PER_READER: 2_000,
    /** A page of topics, posts or answers also ends here, whatever `limit` says. */
    PAGE_SEALED_BYTES: 3 * 1024 * 1024,
    INBOX_SUBMITS_PER_MEMBER_PER_DAY: 200,
    INBOX_PAGE: 100,
    INBOX_BULK: 100,
    INBOX_COUNT_BOXES: 100,
    // §26 "who can see this form": the definition as the app hands it over (sealed it fits inboxDocCtMax), and the lists.
    INBOX_DOC_BYTES: 370 * 1024,
    INBOX_DOC_ROLES: 100,
    INBOX_DOC_MEMBERS: 500,
    INBOX_DOC_FILES: 220,
    // §9.8 saving a file to the member's computer
    SAVE_FILE_BYTES: 20 * 1024 * 1024,
    SAVE_FILE_NAME: 80,
    // §16.9 bridge message caps (the JSON part); everything not listed stays at BRIDGE_MESSAGE_BYTES
    BRIDGE_SNAPSHOT_MESSAGE_BYTES: 1152 * 1024,
    BRIDGE_STATE_LOAD_BYTES: 32 * 1024 * 1024,
    BRIDGE_PAGE_BYTES: 4 * 1024 * 1024,
    // §32-§42 (abilities/)
    ...ABILITY_LIMITS,
} as const;
