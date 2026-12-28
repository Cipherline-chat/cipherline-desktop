import type { PaneId } from './SettingsScreen';
import { t } from '../../i18n';

/**
 * Search index for the Descent's gauge search — what makes it search
 * SETTINGS, not just the twelve tab names. Each pane lists the labels of the
 * settings it actually renders, plus synonyms people genuinely type ("autostart"
 * for Start with Windows, "ptt" for push-to-talk). Curated by hand because the
 * panes are separate components whose rows only exist once mounted — there is
 * no DOM to search until you've already navigated to the pane, which is the
 * exact chicken-and-egg this index solves.
 *
 * Keep entries in sync when adding a setting: the label a user SEES is the
 * minimum; add keywords for what they'd TYPE. settingsSearchIndex.test.ts
 * enforces that every pane has entries at all.
 */

export interface SettingsIndexEntry {
    /** The visible label of the setting (shown as the match hint). */
    label: string;
    /** Extra words that should find it — synonyms, jargon, old names. */
    keywords?: string[];
    /** Not there for somebody apps are not open to. */
    appsOnly?: boolean;
}

export const SETTINGS_INDEX: Record<PaneId, SettingsIndexEntry[]> = {
    profile: [
        { get label() { return t('Basics'); }, keywords: ['name', 'about me', 'bio', 'status'] },
        { get label() { return t('Preview as'); }, keywords: ['profile preview'] },
        { get label() { return t('Who can see this'); }, keywords: ['visibility', 'profile privacy', 'friends only'] },
        { get label() { return t('Customize per field'); }, keywords: ['visibility', 'per field'] },
        { get label() { return t('Sections on your card'); }, keywords: ['reorder', 'profile card', 'showcase'] },
        { get label() { return t('Interests'); }, keywords: ['hobbies', 'tags'] },
        { get label() { return t('Display name'); }, keywords: ['username', 'rename'] },
        { get label() { return t('Avatar'); }, keywords: ['profile picture', 'photo', 'pfp'] },
        { get label() { return t('Banner'); }, keywords: ['header image'] },
        // Steam lives ONLY under Profile > Showcase (owner, 2026-10-28) - ProfileSteamSection.
        { get label() { return t('Steam account'); }, keywords: ['steam', 'connect steam', 'verified steam', 'steam level', 'recently played', 'steam games', 'link steam', 'unlink steam', 'connections', 'connect accounts'] },
        { get label() { return t('Show Steam stats on my profile'); }, keywords: ['steam stats', 'steam achievements', 'hours played', 'steam library', 'hide steam'] },
    ],
    // Connections + Personalize, merged (owner, 2026-10-28). The old names stay findable as keywords.
    activityStyle: [
        { get label() { return t('Your imported messages'); }, keywords: ['discord', 'imported discord messages'] },
        { get label() { return t('Share what I’m listening to'); }, keywords: ['listening', 'music', 'now playing', 'spotify', 'apple music', 'song', 'listening status'] },
        { get label() { return t('Include my browser'); }, keywords: ['youtube', 'browser', 'web player'] },
        { get label() { return t('Also share what I’m watching'); }, keywords: ['watching', 'video', 'youtube', 'netflix', 'twitch', 'show', 'movie', 'watching status'] },
        { get label() { return t('Spotify showcase'); }, keywords: ['playlists', 'albums', 'spotify', 'playlist showcase', 'music', 'connections'] },
        { get label() { return t('Most played this week'); }, keywords: ['games', 'playtime', 'play time', 'activity', 'profile', 'friends'] },
        { get label() { return t('Show my most played games to friends'); }, keywords: ['most played', 'top games', 'hours played', 'share games', 'opt in'] },
        // Imported Discord messages (ProfileDiscordSection), moved here from Profile (owner, 2026-12-07).
        { get label() { return t('Imported Discord messages'); }, keywords: ['discord', 'discord import', 'old messages', 'claim', 'claim imported messages', 'link discord', 'unlink discord', 'delete imported messages', 'connections', 'connect accounts'] },
        { get label() { return t('Show my imported Discord messages as me automatically'); }, keywords: ['auto claim', 'automatic claiming', 'discord messages as me'] },
        { get label() { return t('My Emojis'); }, keywords: ['custom emoji', 'personal emoji', 'emojis', 'emoticons', 'add emoji', 'upload emoji', 'animated emoji', 'reactions', 'personalize', 'personalise'] },
        { get label() { return t('Add emoji'); }, keywords: ['upload picture', 'import emoji', 'gif emoji', 'crop', 'resize'] },
        { get label() { return t('Rename or reorder emojis'); }, keywords: ['sort', 'delete emoji', 'remove emoji', 'arrange'] },
        { get label() { return t('My stickers'); }, keywords: ['stickers', 'personal stickers', 'custom stickers', 'add sticker', 'upload sticker', 'animated sticker', 'sticker library'] },
        { get label() { return t('Add sticker'); }, keywords: ['sticker picture', 'import sticker', 'gif sticker'] },
        { get label() { return t('Speaking ring'); }, keywords: ['ring color', 'ring colour', 'speaking color', 'call ring', 'voice ring', 'personalize', 'style'] },
        { get label() { return t('Entrance sound'); }, keywords: ['join sound', 'call sound', 'custom entrance sound', 'intro sound', 'walk-on sound'] },
    ],
    appearance: [
        { get label() { return t('Your themes'); }, keywords: ['custom theme', 'saved themes'] },
        { get label() { return t('Startup & window'); }, keywords: ['startup', 'window', 'tray', 'autostart'] },
        { get label() { return t('Message styles'); }, keywords: ['card styles', 'fancy messages', 'styles'] },
        { get label() { return t('System language'); }, keywords: ['os language', 'windows language', 'display language', 'default language', 'follow system'] },
        { get label() { return t('App language'); }, keywords: ['language', 'languages', 'translate', 'translation', 'locale', 'english', 'español', 'português', 'français', 'deutsch', 'italiano', 'nederlands', 'polski', 'türkçe', 'indonesia', 'tiếng việt', 'русский', 'українська', 'हिन्दी', '日本語', '한국어', '中文', '简体中文', '繁體中文', 'idioma', 'sprache', 'langue', 'lingua', 'taal', 'język', 'dil', 'bahasa', 'ngôn ngữ', 'язык', 'мова', 'भाषा', '言語', '언어', '语言', '語言'] },
        { get label() { return t('Theme'); }, keywords: ['light mode', 'dark mode', 'light theme', 'dark theme', 'sync with system', 'system theme', 'follow system', 'colour scheme', 'color scheme', 'appearance', 'white', 'bright', 'night mode', 'midnight', 'black', 'pure black', 'oled', 'amoled', 'high contrast', 'contrast', 'accessibility'] },
        { get label() { return t('Custom themes'); }, keywords: ['create theme', 'custom theme', 'own colours', 'own colors', 'theme editor', 'import theme', 'share theme', 'theme code', 'accent colour', 'accent color', 'colours', 'colors', 'personalize', 'personalise'] },
        { get label() { return t('Start with Windows'); }, keywords: ['autostart', 'auto start', 'login', 'boot', 'startup', 'open at login', 'start on login', 'login items', 'launch at login'] },
        { get label() { return t('Start minimized'); }, keywords: ['taskbar', 'launch minimized'] },
        { get label() { return t('Minimize to tray'); }, keywords: ['system tray', 'close to tray', 'background'] },
        { get label() { return t('Compact embeds'); }, keywords: ['link previews', 'embeds', 'video embeds', 'youtube', 'medal', 'clips', 'small card', 'player size', 'compact', 'expanded'] },
    ],
    // Settings → Accessibility (panes/AccessibilityPane.tsx). Later slices (contrast, motion, themes) add theirs here.
    accessibility: [
        { get label() { return t('Focus and links'); }, keywords: ['focus outline', 'underline links', 'keyboard'] },
        { get label() { return t('Motion & effects'); }, keywords: ['animations', 'reduce motion', 'confetti'] },
        { get label() { return t('Notifications that stay'); }, keywords: ['pop-up duration', 'toasts'] },
        { get label() { return t('Reduce motion'); }, keywords: ['animation', 'animations', 'motion', 'reduced motion', 'vestibular', 'dizzy', 'motion sickness', 'stop moving', 'accessibility', 'a11y'] },
        { get label() { return t('Animated images'); }, keywords: ['gif', 'gifs', 'autoplay', 'auto play', 'animation', 'animated emoji', 'animated avatar', 'banner', 'flashing', 'photosensitive', 'seizure', 'play on hover', 'accessibility', 'a11y'] },
        { get label() { return t('Celebrations and effects'); }, keywords: ['confetti', 'effects', 'celebration', 'animation', 'gift', 'high five', 'mascot', 'pro welcome', 'accessibility', 'a11y'] },
        { get label() { return t('Home ambience'); }, keywords: ['motes', 'ambient motion', 'animations', 'bioluminescence', 'bubbles', 'particles'] },
        { get label() { return t('Interface size'); }, keywords: ['zoom', 'ui scale', 'scale', 'scaling', 'bigger', 'smaller', 'larger', 'magnify', 'dpi', 'app size', 'window size', 'ctrl +', 'ctrl -', 'accessibility', 'a11y', 'low vision'] },
        { get label() { return t('Message text size'); }, keywords: ['font size', 'text size', 'chat size', 'bigger text', 'larger text', 'small text', 'readability', 'message size', 'accessibility', 'a11y', 'low vision'] },
        { get label() { return t('Message spacing'); }, keywords: ['density', 'cozy', 'compact', 'tight', 'chat density', 'avatars', 'smaller avatars', 'more messages', 'accessibility', 'a11y'] },
        { get label() { return t('Space between message groups'); }, keywords: ['gap', 'group spacing', 'padding', 'message gap', 'density', 'accessibility', 'a11y'] },
        { get label() { return t('Font'); }, keywords: ['typeface', 'dyslexia', 'dyslexic', 'opendyslexic', 'lexend', 'atkinson', 'hyperlegible', 'readable font', 'nunito', 'reading', 'accessibility', 'a11y'] },
        { get label() { return t('Line spacing'); }, keywords: ['line height', 'leading', 'relaxed', 'spacing', 'reading', 'dyslexia', 'accessibility', 'a11y'] },
        { get label() { return t('Letter spacing'); }, keywords: ['tracking', 'wide', 'character spacing', 'word spacing', 'reading', 'dyslexia', 'accessibility', 'a11y'] },
        { get label() { return t('Time format'); }, keywords: ['12-hour', '24-hour', '12 hour', '24 hour', 'clock', 'am pm', 'military time', 'timestamps', 'time', 'accessibility', 'a11y'] },
        { get label() { return t('Always show focus outline'); }, keywords: ['focus ring', 'focus', 'outline', 'keyboard', 'tab', 'cursor', 'highlight', 'accessibility', 'a11y', 'low vision'] },
        { get label() { return t('Underline links'); }, keywords: ['links', 'underline', 'hyperlinks', 'colour blind', 'color blind', 'accessibility', 'a11y'] },
        { get label() { return t('Pop-up duration'); }, keywords: ['toast', 'notifications', 'notification duration', 'pop-ups', 'popups', 'banner', 'stay', 'until i close', 'timeout', 'accessibility', 'a11y'] },
    ],
    devices: [
        { get label() { return t('Account security'); }, keywords: ['password', 'two-factor', 'recovery key', '2fa'] },
        { get label() { return t('Two-factor authentication'); }, keywords: ['2fa', 'totp', 'authenticator', 'security'] },
        { get label() { return t('Recovery key'); }, keywords: ['backup key', 'account recovery', 'security'] },
        { get label() { return t('Change password'); }, keywords: ['security', 'credentials'] },
        { get label() { return t('Your devices'); }, keywords: ['sessions', 'linked devices', 'this device'] },
        { get label() { return t('Revoke device'); }, keywords: ['sign out other devices', 'remove device', 'kick'] },
        { get label() { return t('Sign out everywhere else'); }, keywords: ['revoke others', 'log out all', 'sign out other devices'] },
        { get label() { return t('Device history sync'); }, keywords: ['transfer history', 'new device'] },
    ],
    voice: [
        { get label() { return t('Microphone'); }, keywords: ['input device', 'mic'] },
        { get label() { return t('Input volume'); }, keywords: ['microphone level', 'mic volume', 'gain'] },
        { get label() { return t('Mic test'); }, keywords: ['listen to mic', 'hear myself', 'level meter', 'test mic', 'microphone level'] },
        { get label() { return t('Noise suppression'); }, keywords: ['deepfilternet', 'background noise', 'ns', 'strong', 'light', 'latency', 'delay', 'noise suppression engine'] },
        { get label() { return t('Noise gate'); }, keywords: ['voice gate', 'gate', 'threshold', 'sensitivity', 'cut quiet sounds'] },
        { get label() { return t('Push to talk'); }, keywords: ['ptt', 'hold to talk'] },
        { get label() { return t('Echo cancellation'); }, keywords: ['echo', 'aec', 'feedback', 'speakers'] },
        { get label() { return t('Auto gain control'); }, keywords: ['agc', 'auto gain', 'volume normalization', 'loudness'] },
        { get label() { return t('Mic EQ'); }, keywords: ['equalizer', 'eq', 'bass', 'treble'] },
        { get label() { return t('Audio health'); }, keywords: ['audio diagnostics', 'mic problems'] },
        { get label() { return t('Speakers'); }, keywords: ['output device', 'headphones', 'audio output'] },
        { get label() { return t('Output volume'); }, keywords: ['speaker volume', 'test speakers', 'master volume'] },
        { get label() { return t('Normalize voice volume'); }, keywords: ['loud people', 'quiet people', 'incoming volume'] },
        { get label() { return t('Your audio devices'); }, keywords: ['per device', 'remembered devices', 'headphones settings', 'headset', 'forget device', 'device profiles', 'audio devices'] },
        { get label() { return t('Camera'); }, keywords: ['webcam', 'video device', 'preview'] },
        { get label() { return t('Picture adjustments'); }, keywords: ['brightness', 'contrast', 'saturation', 'camera adjustments'] },
        { get label() { return t('Prioritize calls and screen share while gaming'); }, keywords: ['game', 'gaming', 'freeze', 'frozen', 'stutter', 'fps', 'camera freezes', 'screen share', 'screen share freezes', 'priority'] },
        { get label() { return t('Camera quality'); }, keywords: ['resolution', '1080p', '1440p', '720p', 'hd', 'webcam quality', 'sharpness'] },
        { get label() { return t('Incoming video quality'); }, keywords: ['data saver', 'reduced', 'bandwidth', 'metered', 'other cameras', 'lag', 'slow'] },
    ],
    notifications: [
        { get label() { return t('Desktop notifications'); }, keywords: ['popups', 'toasts'] },
        { get label() { return t('Notification sounds'); }, keywords: ['volume', 'mute sounds', 'audio cues'] },
        { get label() { return t('Message preview'); }, keywords: ['show content', 'privacy', 'hide message text'] },
        { get label() { return t('Idle timeout'); }, keywords: ['away', 'idle', 'inactive', 'afk', 'phone notifications', 'auto away', 'away timer'] },
        { get label() { return t('Show profile pictures'); }, keywords: ['avatar', 'notification icon', 'sender picture', 'profile photo'] },
        { get label() { return t('Quick reply'); }, keywords: ['inline reply'] },
        { get label() { return t('Getting-started tips'); }, keywords: ['nudges', 'hints', 'first week', 'tips', 'onboarding'] },
        { get label() { return t('Keyword alerts'); }, keywords: ['highlight words', 'watchwords'] },
        { get label() { return t('Do Not Disturb'); }, keywords: ['dnd', 'quiet hours', 'silence'] },
        { get label() { return t('DND schedule'); }, keywords: ['night mode', 'sleep hours'] },
        { get label() { return t('Flash taskbar'); }, keywords: ['blink', 'attention'] },
        { get label() { return t('Suppress when chat is open'); }, keywords: ['focused', 'foreground', 'mute while reading'] },
        { get label() { return t('Badge count'); }, keywords: ['unread count', 'dock badge'] },
        { get label() { return t('Ringtone volume'); }, keywords: ['incoming calls', 'call sound', 'ringtone', 'ring volume', 'how loud'] },
    ],
    keybinds: [
        { get label() { return t('Keyboard shortcuts'); }, keywords: ['hotkeys', 'bindings'] },
        { get label() { return t('Mute keybind'); }, keywords: ['push to talk', 'ptt', 'toggle mute'] },
        { get label() { return t('Push to talk key'); }, keywords: ['ptt', 'hold to talk', 'push to talk keybind'] },
        { get label() { return t('Global shortcuts'); }, keywords: ['background keybinds', 'system wide'] },
        { get label() { return t('Lock screen keybind'); }, keywords: ['screen lock hotkey'] },
        { get label() { return t('Drawing request keybinds'); }, keywords: ['annotation', 'annotate', 'allow drawing', 'approve request', 'decline request'] },
    ],
    activity: [
        { get label() { return t('Show game activity'); }, keywords: ['rich presence', 'playing status', 'now playing'] },
        { get label() { return t('Detected game'); }, keywords: ['currently playing', 'running now'] },
        { get label() { return t('Ignored games'); }, keywords: ['ignore process', 'hide game'] },
        { get label() { return t('Custom games'); }, keywords: ['add game', 'tag executable'] },
        { get label() { return t('Running now'); }, keywords: ['processes', 'running processes', 'exe'] },
    ],
    privacy: [
        { get label() { return t('Reachability'); }, keywords: ['who can message', 'friend requests', 'dms from'] },
        { get label() { return t('Screen Lock'); }, keywords: ['pin', 'lock app', 'inactivity lock'] },
        { get label() { return t('Generate link previews'); }, keywords: ['embeds', 'url preview', 'link previews', 'unfurl'] },
        { get label() { return t('Show embeds'); }, keywords: ['embeds', 'link previews', 'images from links', 'ip address', 'links only'] },
        { get label() { return t('Screen capture warning'); }, keywords: ['recording detection', 'screenshot'] },
        { get label() { return t('Safety numbers'); }, keywords: ['verify', 'identity verification', 'fingerprint'] },
        { appsOnly: true, get label() { return t('Connections'); }, keywords: ['apps', 'allowed', 'take back', 'linked account', 'permissions'] },
        { get label() { return t('Privacy Policy'); }, keywords: ['policy', 'legal', 'gdpr', 'google drive data'] },
        { get label() { return t('Terms of Service'); }, keywords: ['terms', 'legal', 'agreement', 'tos'] },
    ],
    storage: [
        { get label() { return t('Where your data is kept'); }, keywords: ['data folder', 'location', 'disk', 'move data'] },
        { get label() { return t('Encrypted backups'); }, keywords: ['auto backup', 'backup folder', 'google drive', 'restore'] },
        { get label() { return t('Message retention'); }, keywords: ['auto delete', 'expiry', 'disappearing'] },
        { get label() { return t('Clear history'); }, keywords: ['purge', 'delete messages', 'free space'] },
        { get label() { return t('Server storage'); }, keywords: ['server history', 'purge server', 'channel history', 'free space'] },
        { get label() { return t('Orphaned chats'); }, keywords: ['leftover data'] },
    ],
    billing: [
        { get label() { return t('Your plan'); }, keywords: ['subscription', 'pro', 'upgrade', 'premium'] },
        { get label() { return t('Payment method'); }, keywords: ['card', 'billing portal', 'invoice'] },
        { get label() { return t('Trial'); }, keywords: ['free trial', 'extend'] },
        { get label() { return t('Refer a friend'); }, keywords: ['referral', 'invite reward'] },
    ],
    advanced: [
        { get label() { return t('Network proxy'); }, keywords: ['proxy', 'socks', 'vpn', 'firewall', 'connection'] },
        { get label() { return t('Update channel'); }, keywords: ['staging', 'stable', 'beta', 'version'] },
        { get label() { return t('Use from ChatGPT or Claude on the web'); }, keywords: ['ai', 'assistant', 'claude', 'mcp', 'chatgpt', 'llm', 'connector', 'ai access'] },
        { get label() { return t('Report a problem'); }, keywords: ['bug', 'bug report', 'feedback', 'support', 'help', 'crash', 'issue', 'diagnostics', 'fps', 'lag'] },
        { get label() { return t('Automatically send crash reports'); }, keywords: ['crash reports', 'telemetry', 'auto send'] },
        { get label() { return t('Delivery diagnostics'); }, keywords: ['debug', 'message delivery', 'logs'] },
        { get label() { return t('Build info'); }, keywords: ['version number', 'about'] },
        { get label() { return t('Show stream stats'); }, keywords: ['hud', 'overlay', 'stats', 'bitrate'] },
        { get label() { return t('Screen share encoder'); }, keywords: ['codec', 'h264', 'h.264', 'h265', 'h.265', 'hevc', 'vp8', 'vp9', 'encoder'] },
        { get label() { return t('Performance log'); }, keywords: ['freeze', 'freezes', 'stall', 'hang', 'not responding'] },
    ],
    danger: [
        { get label() { return t('Sign out'); }, keywords: ['log out', 'logout'] },
        { get label() { return t('Delete account'); }, keywords: ['erase', 'close account', 'gdpr', 'remove account'] },
    ],
};

/** Panes whose indexed settings match `q`, with the matched labels (for the
 *  hint line under the nav item). A pane whose own tab label matches is the
 *  caller's business — this only searches the settings themselves. */
export function searchSettingsIndex(q: string, appsClosed = false): Partial<Record<PaneId, string[]>> {
    const needle = q.trim().toLowerCase();
    if (!needle) return {};
    const out: Partial<Record<PaneId, string[]>> = {};
    for (const pane of Object.keys(SETTINGS_INDEX) as PaneId[]) {
        const hits = SETTINGS_INDEX[pane]
            .filter(e => !(e.appsOnly && appsClosed))
            .filter(e =>
                e.label.toLowerCase().includes(needle) ||
                (e.keywords ?? []).some(k => k.includes(needle)))
            .map(e => e.label);
        if (hits.length) out[pane] = hits;
    }
    return out;
}
