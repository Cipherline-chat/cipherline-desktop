import React from 'react';
import { ShieldOff, Eye, MessageCircle, UserCheck, ExternalLink, ImageIcon, Smartphone, Search, Link2, LayoutTemplate } from 'lucide-react';
import { type PrivacySettingsHook, type ImageAutoLoadMode } from '../hooks/usePrivacySettings';
import type { ScreenLockHook } from '../hooks/useScreenLock';
import type { KeybindHook } from '../hooks/useKeybinds';
import { ClToggle, ClButton, ClSelect } from './cl';
import type { ClSelectOption } from './cl';
import { openExternalLink } from '../utils/openExternalLink';
import ScreenLockSettings from './ScreenLockSettings';
import TrustedWebsitesSettings from './TrustedWebsitesSettings';
import { useGifSettings } from '../hooks/useGifSettings';
import { klipyConfigured, KLIPY_NOTICE_TEXT } from '../utils/klipy';
import ExplicitBlurSettings from './explicit/ExplicitBlurSettings';

const IMAGE_AUTO_LOAD_OPTIONS: ClSelectOption<ImageAutoLoadMode>[] = [
    { value: 'known', label: 'Known hosts only (recommended)' },
    { value: 'always', label: 'Always' },
    { value: 'never', label: 'Never' },
];

/**
 * Midnight · Privacy & Safety — Descent redesign (phase 3): sd-card
 * sections with icon-tile rows. Same five switches, same behavior.
 */
interface PrivacySettingsProps {
    privacy: PrivacySettingsHook;
    screenLock: ScreenLockHook;
    keybinds: KeybindHook;
}

const PrivacySettings: React.FC<PrivacySettingsProps> = ({ privacy, screenLock, keybinds }) => {
    const {
        settings,
        setScreenCaptureProtection,
        setShowReadReceipts,
        setShowTypingIndicators,
        setAllowFriendRequests,
        setImageAutoLoad,
        setShowMobilePresence,
        setGenerateLinkPreviews,
        setShowEmbeds,
    } = privacy;
    // Standalone instance — useGifSettings keeps every mounted instance in
    // sync through its change event, so no prop plumbing is needed.
    const gif = useGifSettings();
    const klipyAvailable = klipyConfigured();

    return (
        <>
            <ScreenLockSettings screenLock={screenLock} keybinds={keybinds} />

            {/* Messaging + reachability */}
            <div className="sd-card">
                <h3>What others see</h3>
                <p className="sd-sub">Typing and read receipts pass through our server as live signals: it sees which chat and when, never what was said. It stores only where you have read up to in each chat, for your other devices; nobody else sees that.</p>
                <div className="sd-row" style={{ borderTop: 'none' }}>
                    <span className={`sd-tile${settings.showReadReceipts ? '' : ' sd-tile--dim'}`}><Eye size={16} /></span>
                    <div className="sd-rl">
                        <b>Send read receipts</b>
                        <span>Let others know when you’ve read their messages. When off, you also won’t see theirs.</span>
                    </div>
                    <div className="sd-rc">
                        <ClToggle checked={settings.showReadReceipts} onChange={setShowReadReceipts} />
                    </div>
                </div>
                <div className="sd-row">
                    <span className={`sd-tile${settings.showTypingIndicators ? '' : ' sd-tile--dim'}`}><MessageCircle size={16} /></span>
                    <div className="sd-rl">
                        <b>Show typing indicators</b>
                        <span>When off, others won’t see when you’re composing a message.</span>
                    </div>
                    <div className="sd-rc">
                        <ClToggle checked={settings.showTypingIndicators} onChange={setShowTypingIndicators} />
                    </div>
                </div>
                {/* Reachability (was its own card): who can find you sits with
                    what you reveal, one card for "what other people see". */}
                <div className="sd-row" data-labels="Reachability">
                    <span className={`sd-tile${settings.allowFriendRequests ? '' : ' sd-tile--dim'}`}><UserCheck size={16} /></span>
                    <div className="sd-rl">
                        <b>Allow friend requests</b>
                        <span>When off, nobody can send you one. Existing friends are unaffected.</span>
                    </div>
                    <div className="sd-rc">
                        <ClToggle checked={settings.allowFriendRequests} onChange={setAllowFriendRequests} />
                    </div>
                </div>
                <div className="sd-row">
                    <span className={`sd-tile${settings.showMobilePresence ? '' : ' sd-tile--dim'}`}><Smartphone size={16} /></span>
                    <div className="sd-rl">
                        <b>Show when you’re on mobile</b>
                        <span>When the only place you’re online is your phone, people who can see your status see a small phone instead of the dot. It never says which phone, or how many devices you have. Appear Offline hides it along with everything else.</span>
                    </div>
                    <div className="sd-rc">
                        <ClToggle checked={settings.showMobilePresence} onChange={setShowMobilePresence} />
                    </div>
                </div>
            </div>

            {/* Media */}
            <div className="sd-card">
                <h3>Images &amp; GIFs</h3>
                <p className="sd-sub">
                    A linked image is never fetched automatically from a host that could be the sender's own
                    server — that would hand them a read receipt and your IP the moment the message renders.
                    Well-known media CDNs (Giphy, Tenor, Imgur, Discord, Twitter/X) aren't the sender and can't
                    exploit that, so they're safe to auto-display by default.
                </p>
                <div className="sd-row" style={{ borderTop: 'none' }}>
                    <span className="sd-tile"><ImageIcon size={16} /></span>
                    <div className="sd-rl">
                        <b>Automatically display linked images</b>
                        <span>Every other host still shows a "Load image" placeholder until you click it.</span>
                    </div>
                    <div className="sd-rc">
                        <ClSelect<ImageAutoLoadMode>
                            value={settings.imageAutoLoad}
                            onChange={setImageAutoLoad}
                            options={IMAGE_AUTO_LOAD_OPTIONS}
                            ariaLabel="Automatically display linked images"
                            style={{ width: 220 }}
                        />
                    </div>
                </div>
                <div className="sd-row">
                    <span className={`sd-tile${settings.generateLinkPreviews ? '' : ' sd-tile--dim'}`}><Link2 size={16} /></span>
                    <div className="sd-rl">
                        <b>Generate link previews</b>
                        <span>
                            When you type or paste a link, your device visits it to build a preview that travels inside
                            the encrypted message, so the people you send it to see it without contacting the site.
                        </span>
                        <span data-setting-note="page-snapshots" style={{ marginTop: 6 }}>
                            For a page with no preview picture, your device loads the page in a locked-down hidden
                            window to take a snapshot of it. The site's scripts run there for a few seconds.
                            For a video with no good picture, your device reads a few seconds of the video to use
                            one of its frames.
                        </span>
                    </div>
                    <div className="sd-rc">
                        <ClToggle
                            checked={settings.generateLinkPreviews !== false}
                            onChange={setGenerateLinkPreviews}
                            aria-label="Generate link previews"
                        />
                    </div>
                </div>
                <div className="sd-row" data-setting="show-embeds">
                    <span className={`sd-tile${settings.showEmbeds !== false ? '' : ' sd-tile--dim'}`}><LayoutTemplate size={16} /></span>
                    <div className="sd-rl">
                        <b>Show embeds</b>
                        <span>
                            Previews others send don't contact the site. Directly linked images and GIFs load from the
                            site, and videos and players connect when you press play, which shares your IP address with
                            that site. Turn this off to show links only.
                        </span>
                    </div>
                    <div className="sd-rc">
                        <ClToggle
                            checked={settings.showEmbeds !== false}
                            onChange={setShowEmbeds}
                            aria-label="Show embeds"
                        />
                    </div>
                </div>
                <div className="sd-row">
                    <span className={`sd-tile${gif.settings.klipyEnabled && klipyAvailable ? '' : ' sd-tile--dim'}`}><Search size={16} /></span>
                    <div className="sd-rl">
                        <b>GIF search (KLIPY)</b>
                        <span>
                            {KLIPY_NOTICE_TEXT} GIFs from KLIPY in your chats also load from KLIPY's servers while
                            this is on. When it's off, nothing is sent to KLIPY: the picker shows only your favorite
                            GIFs and a KLIPY GIF someone sends you waits for a tap before it loads.
                            {!klipyAvailable && <> GIF search isn't available in this build.</>}
                        </span>
                    </div>
                    <div className="sd-rc">
                        <ClToggle
                            checked={gif.settings.klipyEnabled}
                            onChange={gif.setKlipyEnabled}
                            aria-label="GIF search (KLIPY)"
                        />
                    </div>
                </div>
            </div>

            {/* On-device comfort filter: blur explicit images until tapped. Nothing is ever reported. */}
            <ExplicitBlurSettings />

            <TrustedWebsitesSettings />

            {/* App security */}
            <div className="sd-card">
                <h3>This window</h3>
                <div className="sd-row" style={{ borderTop: 'none' }}>
                    <span className={`sd-tile${settings.screenCaptureProtection ? '' : ' sd-tile--dim'}`}><ShieldOff size={16} /></span>
                    <div className="sd-rl">
                        <b>Hide from screenshots &amp; recordings</b>
                        <span>
                            Cipherline appears blank in OS screenshots and screen recorders. Fully effective
                            on Windows; on macOS this blocks screenshots but not recordings (platform limitation).
                        </span>
                    </div>
                    <div className="sd-rc">
                        <ClToggle checked={settings.screenCaptureProtection} onChange={setScreenCaptureProtection} />
                    </div>
                </div>
            </div>

            {/* Policies — the privacy policy and terms, one click from the app
                (Google's app-verification bar: "prominently displayed in your
                app interface"). Opened through the validated external-link path.
                A quiet footer rather than a card of rows: two links, one line. */}
            <div className="sd-card sd-card--bare" data-labels="Policies">
                <div className="flex items-center justify-between gap-4 flex-wrap">
                    <p className="sd-sub" style={{ margin: 0, maxWidth: '44ch' }}>What we can see, what we can’t, and what you agreed to. The same text as on cipherline.chat.</p>
                    <div className="sx-links">
                        <ClButton size="sm" variant="ghost" onClick={() => { openExternalLink('https://cipherline.chat/privacy'); }}>
                            <ExternalLink size={13} /> Privacy Policy
                        </ClButton>
                        <ClButton size="sm" variant="ghost" onClick={() => { openExternalLink('https://cipherline.chat/terms'); }}>
                            <ExternalLink size={13} /> Terms of Service
                        </ClButton>
                    </div>
                </div>
            </div>
        </>
    );
};

export default PrivacySettings;
