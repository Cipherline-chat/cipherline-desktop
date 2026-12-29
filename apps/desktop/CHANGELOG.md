# Changelog

User-facing changes of Cipherline Desktop, newest first. Format: [Keep a Changelog](https://keepachangelog.com/).

Every stable release has a section headed `## [X.Y.Z] - YYYY-MM-DD` with a `### Security` subsection that either
lists the publicly known vulnerabilities fixed in it (GHSA / CVE ids) or says, verbatim,
`No publicly known vulnerabilities fixed in this release.` The release is refused (`scripts/release/check-changelog.mjs`,
run by `scripts/release/promote-stable.sh`) if the section for the version being released is missing, empty, still
contains a `TODO`, or has no such Security statement. The release workflow publishes this section as the body of the
GitHub Release. How to fill it in: `docs/stable-release-pipeline.md`, "Release notes".

Every stable release also has a `### What's new` subsection: 3 to 8 short, plain-English bullets for the user. The app
bakes it in at build time and shows it as the "What's new in X.Y.Z" dialog on the first launch after updating
(`apps/desktop/src/utils/changelogParse.ts` reads it). The release is refused without it. Format and preview:
`docs/stable-release-pipeline.md`, "What's new notes".

## [Unreleased]

## [0.2.10] - 2026-12-29

### What's new

- **Offline bots look offline.** The member list now shows when a bot is not running.
- **Pay in euros or pounds.** Boosts and gifts can be bought in your own money.
- **More apps with boosts.** A server with 6 boosts can now have 8 apps.
- **Meet Ultra.** A one-time window shows what Ultra gives you.
- **Settings stays put.** Opening Settings over an app no longer shrinks it to a small window.

### Changes

- Bots that are not running show as offline in the member list and the bot chat panel.
- Menus in a bot's private replies load in direct messages, and Enter runs a command whose first option is a list.
- People menus work in bot direct messages, and the command box fits a narrow chat panel.
- Adding someone who has friend requests off now says so, and Add Friend works in direct and group message menus.
- A server with 6 boosts can have 8 apps (was 6).
- Boosts and gifts can be bought in euros and pounds, and prices show in your currency.
- After updating, a one-time window introduces Ultra, and Pro members can upgrade from it.
- Opening Settings over an open app no longer starts picture-in-picture.

### Security

No publicly known vulnerabilities fixed in this release.

## [0.2.9] - 2026-12-28

### What's new

- **Your messages are safer.** A damaged message store is repaired or restored instead of opening empty.
- **Ultra.** When your trial ends you can pick Ultra or Pro.
- **Buttons work in bot chats.** Buttons, menus and slash commands now work in a bot's direct messages.
- **Boost any server.** Every member can boost, and you can cancel some boosts instead of all.
- **Copy a user ID.** Right-click yourself or anyone to copy their ID.
- **Clearer app warnings.** An app nobody has reviewed shows a warning icon.

### Changes

- The message store is checked at every start and kept in a safe copy; after a loss, automatic backups do not replace the older backup.
- Ultra is shown first wherever Pro is offered, including when a trial ends.
- Webhook posts show in history again, private forms can be set up with a bot as a reader, and the unread button stays under full-screen apps.
- Bot direct messages support buttons, menus and slash commands, and show a bot's edits and deletes.
- Any member of a server can boost it, and the boost button is always there.
- Boosts can be cancelled one at a time.
- Ultra messages name Ultra, and a payment that is still waiting or cancelled says so.
- Apps that nobody reviewed show a warning icon beside their icon.
- A crash in app cards is fixed.
- Copy User ID is on every right-click menu about a person.

### Security

No publicly known vulnerabilities fixed in this release.

## [0.2.8] - 2026-12-28

### What's new

- **Apps and bots are here.** Add them to your server from the store, or build your own.
- **Calls pop out.** Move a call into its own window, or to another monitor.
- **Server boosts.** Get more apps and storage for a server you love.
- **Ultra.** A new plan with better screen share, and you can give it as a gift.
- **Bot chats work like other chats.** They ping you, sort by newest and have no friend request.
- **Screen share is smoother.** Fewer freezes, especially at the start.
- **Reinstall without worry.** Point the app at your old data folder to get your history back.

### Changes

- Apps and bots are open to everyone: a store with banners and screenshots, permissions per app, bots' commands on the right-click menu, and app key and pass support for makers.
- Apps and bots join calls like members, with volume, mute and disconnect. Apps can place video, use a small window and full screen, and play sounds. The Soundboard app is removed.
- Bot direct messages notify like any other message. Bots have no profile; report one from its menu.
- A server's calls are in the right-hand panel again. A call can be popped out into its own window, and the video of whoever is talking floats beside a full-screen app.
- Server boosts, the Ultra plan (monthly or yearly), gifts of Pro or Ultra, and paid hosting for your own apps and bots. Paying has one button with the price and tax, and cancelling works.
- Screen share: fewer freezes at the start and on a tight uplink, a Windows 10 fix, up to 30 Mbps on Ultra, and clearer notes on 90 and 120 FPS.
- Calls: Stereo, Auto and Mono apply at once, a pop in one ear and cut-outs just after joining are fixed.
- A kicked member can rejoin with a new invite. New members can read a server's rules on servers that hide channels until verified.
- Bot and webhook messages from before your newest channel key now open. Webhook pictures can be changed without a crash, and bots can post in servers with word rules.
- Kept for you: the old data folder can be restored after reinstalling, and server setup files can be saved and imported again.
- YouTube, YouTube Music and Spotify players work again.
- Mac: clearer help when screen recording permission is missing.
- Settings search finds more sections, server emoji show in the chat list and notifications, and themes read better.
- Security: a dishonest server can no longer slip an extra device into a direct message; with the SOCKS5 proxy on, call traffic no longer goes around it; a mini app can no longer run its script ahead of the safety wrapper. Thank you to nonbangkok for reporting all three.

### Security

No publicly known vulnerabilities fixed in this release.

## [0.2.7] - 2026-12-25

### What's new

- **Merry Christmas.** Claim five free holiday profile pieces until New Year's, and look for snow and lights from December 24 to 26.
- **Calls live in the channel list.** A server's calls are now rows in the list, with the names of who is in them, and they can sit next to your channels.
- **Your emojis, ready to go.** Emojis from your other servers show up as soon as you open the picker.
- **Keep your backups safe.** Cipherline reminds you to set up backups, and backups now need a passphrase.
- **Reinstalling is easier.** You can restore from your old data folder, and restoring a backup shows a progress bar.
- **Themes change right away.** Pick one in Settings and it applies at once.
- **Your stickers, your way.** Right-click your own sticker to rename or delete it.

### Changes

- For macOS and Linux this is the first version with the changes of 0.2.6. On Windows they came with 0.2.6 itself.
- Christmas: a claim card with five profile pieces (until December 31), plus a greeting, lights, snow and a holiday hat for Keys on December 24 to 26.
- Server calls are ordinary rows of the channel list. You can drag them into categories, and a drop now lands where the preview shows.
- Call controls are a slimmer frosted strip, and a compact card in fullscreen.
- Right-clicking a person in a call works while you are viewing another server.
- Other servers' emojis load ahead of the picker, and long server names are cut short.
- You can restore from your old data folder after reinstalling, with a progress bar while a backup restores.
- A reminder appears when backups are not set up. Automatic backups require a passphrase.
- Themes picked in Settings apply at once. Only a theme somebody sent you is previewed first.
- Right-click your own sticker to rename or delete it.
- Direct messages and group chats with no chats yet show their own empty screen.
- Achievement and level-up pop-ups wait until you have finished setting up a new account.
- @everyone stays quiet if you only get notifications for your keywords.
- The window buttons work while the app is locked.
- Link previews keep their picture when the upload is slow.
- The "that was a lot at once" pop-up no longer appears for things Cipherline does by itself.
- A game you add by hand is the one shown, and there are fewer false crash reports.
- Signing a computer in from your phone also brings over your channel keys and server rules (the phone app needs its matching update).
- Calls: your microphone and video are only sent once end-to-end encryption is ready.
- "Connect Steam" in your profile showcase starts the Steam sign-in.
- A second view of a screen share that is not moving shows the picture at once.
- Bios, server names and server descriptions refuse slurs, and bios refuse profanity.
- Text throughout the app uses American English.

### Security

- GHSA-6746-99mh-37fc (axios, fixed in 1.23.0)
- GHSA-26pv-57r2-4g6r (axios, fixed in 1.23.0)
- GHSA-fp33-4hh4-xjj5 (mammoth, fixed in 1.12.3)
- GHSA-wp8c-jm64-5g84 (parse5, fixed in 8.1.1)
- GHSA-67xj-gfww-g738 (postcss-selector-parser, fixed in 7.2.1)
- GHSA-rfgr-cjwv-66j6 (semver, fixed in 5.7.3)
- GHSA-p4f5-76q4-ffq7 (vite, fixed in 7.3.8)

## [0.2.6] - 2026-12-25

### What's new

- **Merry Christmas.** Claim five free holiday profile pieces until New Year's, and look for snow and lights from December 24 to 26.
- **Calls live in the channel list.** A server's calls are now rows in the list, with the names of who is in them, and they can sit next to your channels.
- **Your emojis, ready to go.** Emojis from your other servers show up as soon as you open the picker.
- **Keep your backups safe.** Cipherline reminds you to set up backups, and backups now need a passphrase.
- **Reinstalling is easier.** You can restore from your old data folder, and restoring a backup shows a progress bar.
- **Themes change right away.** Pick one in Settings and it applies at once.
- **Your stickers, your way.** Right-click your own sticker to rename or delete it.

### Changes

- Christmas: a claim card with five profile pieces (until December 31), plus a greeting, lights, snow and a holiday hat for Keys on December 24 to 26.
- Server calls are ordinary rows of the channel list. You can drag them into categories, and a drop now lands where the preview shows.
- Call controls are a slimmer frosted strip, and a compact card in fullscreen.
- Right-clicking a person in a call works while you are viewing another server.
- Other servers' emojis load ahead of the picker, and long server names are cut short.
- You can restore from your old data folder after reinstalling, with a progress bar while a backup restores.
- A reminder appears when backups are not set up. Automatic backups require a passphrase.
- Themes picked in Settings apply at once. Only a theme somebody sent you is previewed first.
- Right-click your own sticker to rename or delete it.
- Direct messages and group chats with no chats yet show their own empty screen.
- Achievement and level-up pop-ups wait until you have finished setting up a new account.
- @everyone stays quiet if you only get notifications for your keywords.
- The window buttons work while the app is locked.
- Link previews keep their picture when the upload is slow.
- The "that was a lot at once" pop-up no longer appears for things Cipherline does by itself.
- A game you add by hand is the one shown, and there are fewer false crash reports.
- Signing a computer in from your phone also brings over your channel keys and server rules (the phone app needs its matching update).
- Calls: your microphone and video are only sent once end-to-end encryption is ready.
- "Connect Steam" in your profile showcase starts the Steam sign-in.
- A second view of a screen share that is not moving shows the picture at once.
- Windows: fixed the window closing at the sign-up code step.
- Windows: the Update channel setting now works, so you can go back to the stable version.
- Bios, server names and server descriptions refuse slurs, and bios refuse profanity.
- Text throughout the app uses American English.

### Security

- GHSA-6746-99mh-37fc (axios, fixed in 1.23.0)
- GHSA-26pv-57r2-4g6r (axios, fixed in 1.23.0)
- GHSA-fp33-4hh4-xjj5 (mammoth, fixed in 1.12.3)
- GHSA-wp8c-jm64-5g84 (parse5, fixed in 8.1.1)
- GHSA-67xj-gfww-g738 (postcss-selector-parser, fixed in 7.2.1)
- GHSA-rfgr-cjwv-66j6 (semver, fixed in 5.7.3)
- GHSA-p4f5-76q4-ffq7 (vite, fixed in 7.3.8)
- GHSA-25mm-r35j-6hgm (tar, fixed in 8.2.0)
- GHSA-mhqm-9wj8-w7r4 (tar, fixed in 8.2.0)
- GHSA-jmj2-9c5q-vw73 (tar, fixed in 8.2.0)
- GHSA-hqgx-p3r3-2cfg (tar, fixed in 8.2.0)
- GHSA-gvrf-jx37-rjv5 (tar, fixed in 8.2.0)
- GHSA-6wwr-g865-f46r (tar, fixed in 8.2.0)
- GHSA-4pf9-5fpx-xmr6 (tar, fixed in 8.2.0)
- GHSA-3wwj-8j6r-q339 (tar, fixed in 8.2.0)
- GHSA-98v3-7xjr-fg83 (tar, fixed in 8.2.0)
- GHSA-wpwg-r92p-fjjh (tar, fixed in 8.2.0)
- GHSA-rgjp-p5j7-w36x (tar, fixed in 8.2.0)
- GHSA-qv2w-fc3h-pm27 (tar, fixed in 8.2.0)
- GHSA-p96f-8xj2-g85p (tar, fixed in 8.2.0)
- GHSA-mpg7-vg3p-wc3m (tar, fixed in 8.2.0)
- GHSA-ffhw-4r4q-5cwv (tar, fixed in 8.2.0)
- GHSA-7c32-79xj-j3jp (tar, fixed in 8.2.0)
- GHSA-72fp-85cc-g945 (tar, fixed in 8.2.0)
- GHSA-xm6h-2993-3ch9 (tar, fixed in 8.2.0)
- GHSA-9hmx-4f52-v64x (tar, fixed in 8.2.0)
- GHSA-5qxq-cgm8-6j7r (tar, fixed in 8.2.0)
- GHSA-343g-5v7x-x325 (tar, fixed in 8.2.0)
- GHSA-9239-v992-p74f (tar, fixed in 8.2.0)

## [0.2.5] - 2026-12-21

Cipherline Desktop now shares one version number with Cipherline Next and the phone apps. This release carries everything since 0.1.12 and replaces the never-published 0.1.13.

### What's new

- **Fresh numbering.** Desktop, Cipherline Next and the phone apps now share version 0.2.5, so it is easy to tell what you are on.
- **Calls that connect on more networks.** Calls use our relay when your network blocks direct connections, such as some VPNs.
- **Calls are encrypted, and checked.** Anyone who sends unencrypted audio or video is removed from the call.
- **Instant sending.** Pictures, files, GIFs and links show in the chat the moment you send them, and a picture that "couldn't decrypt" now fixes itself.
- **Paste with formatting.** Paste from web pages, Word and Excel keeps its formatting, and tables work in messages.
- **Music and links in chat.** Music links play inside a Cipherline card, and Instagram, TikTok and other links show with their real logo.
- **Server rules that hold.** No more stuck "Getting this server's rules" screen.
- **A careful move to Cipherline Next.** On Windows, this update lets us move one computer at a time to Cipherline Next, our faster app built in Rust, with your chats, settings and keys carried across. Nothing moves unless you are chosen.

### Changes

- Calls: server-relay (TURN) fallback is used; call encryption is enforced, and a participant who publishes unencrypted media is removed from the call.
- Screen share: never offers 90 fps above 1440p; a share is no longer dropped when H.265 is retried.
- Instant attachment sending, link-preview fast send, and self-healing "Couldn't decrypt" images and files.
- Paste with formatting and tables in messages.
- Music cards, link logos, and vertical Instagram and TikTok embeds.
- Server rules gate stickers, GIFs and reactions until rules are accepted, and no longer stick on "Getting rules".
- Cross-server emojis, and consistent popup frames.
- Profile pictures show at once after a restart and server banners are sharp.
- Under-18 protections: a date-of-birth prompt with a plain explanation.
- Mac: an update macOS cannot install is refused with an offer to move Cipherline to Applications.
- Windows: the move to Cipherline Next can be switched on for chosen installs only, from our server, and switched off again at once.
- Startup is faster and idle wakeups are fewer; freeze reports now name what blocked the app.
- An Easter-egg count no longer carries over to a second account on the same PC.

### Security

No publicly known vulnerabilities fixed in this release.

Thanks to the independent researchers who reported issues fixed in this release: Pablo Tempest (device-link sign-in could register a different device key; fixed on the server) and the reporter of the call-encryption bypass through the version header (fixed on the server: unencrypted publishers are removed from the call).

## [0.1.12] - 2026-12-11

### What's new

- **Instant sending.** Pictures, files, voice messages, GIFs and links show in the chat the moment you send them.
- **Paste with formatting.** Paste from web pages, Word and Excel keeps its formatting, and tables work in messages.
- **Faster and lighter.** The app starts with less loaded, uses less memory in calls and when minimised, and no longer asks Google for fonts.
- **Server rules that hold.** No more stuck "Getting this server's rules"; posting and reactions wait until you accept them.
- **Bring your members.** After a Discord import, a card helps you invite everyone with a lasting link.
- **Calls.** The call ping sits in the top right of DM and group calls, and calls pick the nearest city when they start.
- **Music and Instagram in chat.** Music links play inside a Cipherline card (cover, title, Playing and time, with a small SoundCloud player), and Instagram reels and posts show just the media.
- **Getting ready for the next update.** This update prepares Windows for Cipherline Next, our faster app built in Rust. Nothing changes for you today: you stay on this app until Next is released, and then your chats, settings and keys are meant to move across with you.

### Changes

- Profile pictures appear right after a restart, and server banners are sharp.
- "Listening to" shows the artist; the leaving dialog opens above profiles.
- An Easter-egg count no longer carries over to a second account on the same PC.
- The AI server-build review leaves out sections the server cannot run yet and says what a delete count holds; the rules text wraps properly.
- A date-of-birth prompt for the under-18 protections (EU and UK rules), with a plain explanation.
- Mac: an update that macOS cannot install (a disk image, a translocated or read-only copy) is refused with an offer to move Cipherline to Applications, instead of looping.
- Windows: this release prepares the move to Cipherline Next, the Rust build of the app. It carries the hand-over that will move your profile across, which does nothing until a move is started, and Windows updates now come from a separate feed file. macOS and Linux are not part of the move.
- Thanks to Pablo Tempest for reporting a device-link sign-in issue (fixed on the server).

### Security

No publicly known vulnerabilities fixed in this release.

## [0.1.11] - 2026-12-08

### What's new

- **Voice notes.** Record and send a voice message from the mic button next to Send.
- **17 languages.** Pick yours in Settings > Appearance.
- **Music links play in chat.** Spotify, SoundCloud, Apple Music, Bandcamp, Deezer and TIDAL get a cover card, and Instagram reels play inline.
- **One month of Cipherline.** Open the app on December 14 to claim a limited profile effect.
- **Spell check works again** in the message box.
- **Fixed a crash** from the Screen Lock timeout menu.
- **Redone leaderboards**, with everyone's picture, and a Server guide owners can edit.

### Changes

- Voice notes (end-to-end encrypted) and 17 interface languages.
- Music and Instagram links get click-to-play players; nothing contacts those services until you press Play.
- Link previews stay attached when you leave a chat right after sending.
- Server and channel badges are red only for what pings you, with a per-channel notification choice.
- Manual Do Not Disturb also sets your account status, so your phones follow it.
- Settings > Advanced has a Make a suggestion form.
- Own-device history transfer names the real network problem when it cannot connect.
- Moderation: join decisions stay visible, tied role order repairs itself, and pop-ups share one design.
- A compact rules bar, a new Leaderboard page, an editable Server guide, SoundCloud in your listening status, and fewer false "Possibly explicit" labels.
- Calls warn correctly when someone's media is not encrypted, and every message is sealed to its conversation.
- The local AI assistant connection is removed in favour of a web connector, which is not switched on yet.
- Thanks to Pablo Tempest and Teko Tako for reporting security issues.

### Security

- GHSA-2756-j7rr-9464: unzipper zip slip, under the spreadsheet preview library (unzipper 0.12.5).
- GHSA-37g9-w4hg-h9qr: ws memory exhaustion from ping floods (ws 8.23.1).
- GHSA-w3gc-668g-rf8f: cross-spawn command injection on Windows (cross-spawn 7.1.2; build tooling).
- RUSTSEC-2026-0649, RUSTSEC-2026-0650: serde_json in the moderation rules engine (1.0.157; not reachable).

## [0.1.10] - 2026-12-05

### What's new

- **Channels unlock faster and more reliably.** When a server changes a channel's key, your app waits for the copy already on its way instead of asking again, asks once per server, slows down when the server is busy, and repairs missing keys after an update.
- **Moderation for server owners.** Server rules that members accept, one Moderation screen with an inbox and a live view, timeouts, bans and appeals, word filters, and Lockdown mode for raids.
- **Automations.** "When this happens, do that" rules with several triggers, conditions and If / Otherwise steps. Try one on a member before you turn it on.
- **Welcome cards.** Join and leave messages show the member's picture; click one to open their profile.
- **New server menu.** Click the server name for the Server guide, Roles, Leaderboard and My activity.
- **Security fixes.** Several components are updated with published security fixes.

### Changes

- Fewer surprise sign-outs: a newer sign-in is never overwritten by an older one.
- Subscribers in the EU, EEA and UK can withdraw from a new subscription within 14 days in Settings > Subscription.
- Imported Discord messages deleted by the person who claimed them disappear on every device.
- @everyone and @here only ping where the server allows them.
- A kick or ban keeps a running timeout.
- Linux: repairs keyrings that held two keys, and waits for the system key provider before reading secrets.
- Link previews from X show text exactly as written, and a hostile page can no longer stall a link preview.
- Every generated ID comes from the system's cryptographic random generator, even on old WebView builds.

### Security

Version 0.1.9 was never published, so its fixes reach users for the first time in this release:

- GHSA-ghv9-86vm-4v8m: cross-spawn command injection on Windows when spawning batch files (cross-spawn 7.1.0; build tooling).
- GHSA-2rq8-3rm6-2w8f, GHSA-qhgm-jj2j-75wj: React Router denial of service and prototype pollution (react-router 7.18.7).
- RUSTSEC-2026-0592: url stack overflow on nested blob: URLs, in the local-network history-transfer helper (url 2.5.9).

## [0.1.9] - 2026-12-01

### What's new

- **Security update.** Updates several components with published security fixes and hardens how link previews and some IDs are handled. Nothing changes in how Cipherline looks or works.

### Changes

- Link previews from X (Twitter) show text exactly as written; an encoded "&lt;" no longer turns into "<".
- Link previews check fetched pages with a fast, fixed-time scan, so a hostile page cannot stall the app.
- Sticker search handles very long queries instantly.
- Every generated ID now comes from the system's cryptographic random generator, even on old WebView builds.

### Security

- GHSA-ghv9-86vm-4v8m: cross-spawn command injection on Windows when spawning batch files (cross-spawn 7.1.0; build tooling).
- GHSA-2rq8-3rm6-2w8f, GHSA-qhgm-jj2j-75wj: React Router denial of service and prototype pollution (react-router 7.18.7).
- RUSTSEC-2026-0592: url stack overflow on nested blob: URLs, in the local-network history-transfer helper (url 2.5.9).

## [0.1.8] - 2026-12-01

### What's new

- **Messages always send to people you've verified.** If someone you verified adds a new device, you now see a warning instead of your messages being held until you review it.
- **No more channels stuck on "waiting for keys".** Keys from a verified contact's other devices are accepted, and leftover duplicate keys are cleared at once, so channels unlock without you having to re-verify anyone.
- **React in read-only channels.** Announcement-style channels that don't allow posting now let you react, as their settings intend.
- **Replies follow you across channels.** Replying to a message from another channel in the same server shows where it came from, and you can jump to the original.
- **Screen shares hit the frame rate you pick.** Raising the frame rate during a share now really encodes at it, instead of staying at 30.
- **More games recognised.** Games started from Epic, EA, Ubisoft, GOG, Riot, Battle.net and Xbox now show as your activity.

### Changes

- Far fewer channel-key requests after a member leaves or a big server rotates its keys.
- A muted microphone (muted in your operating system) no longer restarts capture in a loop or stacks warnings.
- Linking your phone: the authenticator code is accepted exactly as the app shows it, and a code that was already used says so.
- Moving your history to your phone uses much less memory and finishes cleanly.
- Accounts that have used more than 64 devices no longer treat a new device of their own as unknown.
- TikTok links keep their player, and their previews are no longer lost when sent quickly.
- Smoother app: fewer unnecessary redraws, and lighter network use while Cipherline is in the background.

### Security

No publicly known vulnerabilities fixed in this release.

## [0.1.7] - 2026-11-29

### What's new

- **Big servers unlock faster.** Signing in on a new device and opening a large server now gets the keys for every channel much sooner, instead of leaving some channels waiting for minutes.
- **No more endless "waiting for keys".** Cipherline no longer keeps asking for keys that were never sent to anyone, and asks for each channel's newest key, so stuck channels recover on their own.
- **Safer messages to friends with a new device.** If a friend you've verified signs in on a new, unverified device, Cipherline holds your direct messages to that device until you check it, so a stranger's device can't quietly receive them.
- **Smoother history transfer with two-step sign-in.** When you move your history to this computer and enter an authenticator code, Cipherline gives your phone more time to answer.
- **More reliable QR sign-in.** Signing in by scanning a QR code with your phone now always picks up the right account.

### Changes

#### Encryption keys
- A recovery key rotation now plans who receives the new key before registering it, so a key can't be registered without being delivered.
- Keys the server marks as never delivered are skipped instead of requested forever, and the newest key of a channel is always requested alongside older ones.
- A device never creates a replacement for a key it has refused, and re-checks for the current key before it may rotate one itself.
- Requests that the server asks to slow down now wait the time the server gives instead of retrying straight away.

#### Sign-in and devices
- QR sign-in takes the account from the server's own answer only.
- Direct messages to a new, unverified device of a verified contact are held until you verify it; a recovery request is checked before it is acted on.
- History transfer allows 90 seconds after an authenticator code for the phone to respond.

#### Connection
- The app's sign-in token is sent in the WebSocket protocol header instead of the address, so it no longer appears in connection URLs.

### Security

No publicly known vulnerabilities fixed in this release.

## [0.1.6] - 2026-11-27

### What's new

- **Custom emojis and stickers stay put.** Once an emoji or sticker has been sent, old messages keep showing it, even if the server later deletes it. A brief network hiccup no longer turns them into "unavailable".
- **Reading back no longer gets interrupted.** When you scroll up in a chat, new messages and joins don't pull you to the bottom anymore. A "new messages" bar at the top takes you to what you missed.
- **Try themes safely.** Picking a theme previews it with a bar that always stays readable. Press Keep to use it, or it switches back on its own after 15 seconds.
- **Transparent profile pictures.** Profile pictures and group photos with a transparent background keep it instead of getting a white box. Re-upload an existing picture to fix it.
- **Clearer history transfer problems.** If moving history between your own devices fails, Cipherline now tells you why: different networks, no usable connection on this computer, or no answer in time.
- **Friendlier with security software on Windows.** Cipherline no longer runs PowerShell in the background, which some security tools flagged as suspicious.

### Changes

#### Emojis and stickers
- A failed emoji or sticker list load shows a loading spot and retries with back-off instead of marking everything "unavailable" for the session.
- Deleting a server emoji or sticker removes it from the picker but keeps it for every message that already used it; this computer also remembers the ones it has shown.

#### Chat
- While you are scrolled up, new messages, member joins, edits, reactions and images loading no longer move what you are reading. The "N new messages since …, Jump" bar replaces the old "Jump to latest" button and jumps to the first message you missed.

#### Themes
- Every theme pick is a preview first, with an always-readable "Previewing" bar (Keep, Revert, Escape) that reverts after 15 seconds, when you leave Settings, or if the bar can't be shown.

#### Profile pictures
- Profile pictures and group photos with transparency are saved as PNG, and avatar frames no longer paint a background behind them.

#### Devices and history
- "Report a problem" now includes a privacy-safe record of each history transfer attempt (counts and status words only, no addresses or names), and the transfer ending names the reason.

#### Windows
- Game detection, Now Playing, the music prompt, the update signature check and the GPU preference now use one signed helper, `win-helper.exe`, instead of PowerShell, tasklist and reg.exe. If security software blocks that helper, updates are not installed and the app says why.
- The separate portable `.exe` is no longer built; the signed installer is the only Windows download.

### Security

No publicly known vulnerabilities fixed in this release.

## [0.1.5] - 2026-11-26

### What's new

- **Backups work again after a crash or power loss.** If some of your data on this computer was left unreadable, Cipherline now keeps backing up the rest instead of refusing, and Settings → Backups lets you remove the damaged items.
- **Scan a friend's QR code while signed in.** Opening or scanning a friend's profile link now shows their profile with Add Friend, instead of doing nothing.
- **Moving a Discord server is easier.** The import steps now include a short walkthrough video that opens in your browser.
- **Bringing history over your network is steadier.** Trying again from the same phone no longer says the computer is busy, and the transfer waits for the receiving device to finish saving.
- **Quieter notifications.** Messages are only marked as read when you have actually used your computer in the last two minutes, so an idle PC no longer cancels the notification on your phone.
- **Calls with a friend's new device.** A call from a verified friend's brand-new device now connects with a clear warning instead of being refused.
- **Lighter in the background.** Cipherline asks the server far less often about encryption keys while you are idle.

### Changes

#### Backups
- A device whose data loaded with some unreadable records (after a crash or power loss) is backed up again instead of being refused for good. The previous backup's copy of anything that cannot be read is kept, never dropped.
- Restore asks before removing the damaged records so the restore completes; Settings → Backups lists them with a "Remove damaged items" button.
- The last backup, restore or repair result (which step failed and the kind of error, no file paths) is included in Report a problem.

#### Friends and links
- Opening or scanning a friend's profile-share link (`cipherline://ref/CODE`) while you are signed in opens their profile with Add Friend.

#### Import from Discord
- The "Watch a video" link on both Discord import instruction pages is now a "Watch the walkthrough" card that opens the video in your system browser. Nothing is embedded or loaded from YouTube.

#### Devices and history
- A retry from the same phone replaces a stale approved session on the computer instead of being told it is busy.
- The sending device waits for a receiver that is still storing the backlog instead of racing a pause and resume.

#### Notifications and presence
- Messages are marked read automatically only when you touched the computer in the last 2 minutes; the idle check can no longer freeze.
- The computer holds a phone notification for at most 5 minutes without input; Idle timeout still sets your status. Settings, Advanced shows idle time and whether phone notifications are being held.
- The active heartbeat reports how long the computer has been idle.

#### Calls and encryption keys
- A call key from a verified contact's new, unverified device connects with an in-call warning instead of being refused; late joiners who ask such a device for the key get it too, with the same warning. Channel keys from such a device are still refused.
- Servers with nothing outstanding are re-checked for keys every 15 minutes (was 5), key-epoch fetches are rate limited, and retries for stuck channels and keyless re-asks back off (75 s up to 10 min; 5 min up to 2 h), cutting idle key traffic by roughly three quarters.
- A key the app already refused no longer resets its failure count when the same message is replayed, so a refused key cannot loop forever; repeated give-ups cool off for 10 minutes, doubling up to 2 hours.

### Security

No publicly known vulnerabilities fixed in this release.

## [0.1.4] - 2026-11-25

### What's new

- **Link previews and videos in chat.** Links now show previews built by your own app and sent inside the encrypted message. YouTube, Twitch, TikTok, X, Reddit, Medal and other clips play right in the chat. Turn all of it off in Settings, Privacy, Show embeds.
- **Bring your history to a new computer.** When you sign in on a new computer, Cipherline moves your messages straight from another of your devices over your local network, after you confirm on that device.
- **Know where a link really goes.** Before a link to a site you haven't trusted opens, Cipherline shows the full address and warns when the link text names a different site.
- **Do Not Disturb is quiet.** With Do Not Disturb on, Cipherline plays no call sounds at all. Calls still show on screen.
- **Steadier voice in calls.** Auto gain catches up within about half a second when you lean back or in, Input volume now works with auto gain on for very quiet microphones, and Strong noise suppression is back to the original Cipherline model.
- **Fewer "couldn't read your data" errors.** One unreadable record on this device no longer stops the app from loading the rest.
- **Lock your PC, show as Idle.** Locking or sleeping your computer sets you to Idle right away and brings you back when you unlock.

### Changes

#### Links and embeds
- Link previews are built by the sender's app and travel inside the encrypted message: title, description, picture, site icon and colour; a page without a picture gets a snapshot taken in a locked-down hidden window. Your device contacts the linked site only when you send a link, play a video, view a direct image, or open the link.
- YouTube links show a click-to-play card; video files and clip pages (Medal, Streamable, Imgur, Tenor, Giphy, Twitch, TikTok) play in the chat on click; Tenor and Giphy links are GIFs again.
- Embeds match the shape of their video or picture; Settings, Appearance, Compact embeds; Settings, Privacy, Show embeds (off = links only, no previews fetched).
- Very long bare links read shortened, while hover, click and copy still use the full address.
- Messages that were only an image link no longer turn invisible when the picture fails to load.
- "You're leaving Cipherline" before an untrusted link opens, with look-alike addresses shown in raw form and a warning when the link text names a different site.
- Video fullscreen covers the whole screen and puts the window back as it was afterwards.

#### Devices and history
- Signing in on a new computer offers "Bring your history to this computer" over the local network (pick the device, confirm on it with your password, pause, resume or keep what arrived). The old server-relayed history sync and the QR "Transfer data" path are gone, and every transfer screen is redone.
- A phone asking again for your history replaces the request still open on the computer instead of being told "not now"; a computer busy with another transfer says so; the request shows a system notification and flashes the taskbar when Cipherline isn't in front.
- "Not me, remove it" on a new-device alert now confirms the device was signed out and removed.
- One record this device can't read no longer shows "Couldn't read your data on this device" on every launch; everything else loads.

#### Calls and audio
- Auto gain reacts within about half a second, lifts a voice that sits back from the mic more, and leaves a normal-level microphone alone.
- Input volume works while Auto gain control is on, as a boost before the levelling for microphones that are too quiet.
- Strong noise suppression stays on while Voice settings are open during a call and while you move the Input volume slider (it used to switch to Light, as if your PC were overloaded).
- Strong noise suppression is the original Cipherline noise suppression again, with the new auto gain (adds about 60 ms); under heavy load it switches to Light for the rest of the call and says so.
- Do Not Disturb silences every call sound: ring, ringback, join and leave, call ended, mute, deafen, camera and screen-share cues, and entrance sounds.
- A call whose key was refused because the caller uses a device you haven't verified now says so, with Review device and Leave call, and connects once you verify, without a redial.
- A call no longer drops when the call server restarts, and a live call no longer vanishes from a Calls channel when the connection flaps.
- Speaking rings light whenever any audible sound comes from that person.
- Automatic crash reports no longer send an older version's unclean exit after an update.

#### Servers, themes and everything else
- Dividers of every style can sit anywhere in the channel list and the Calls panel and are always drawn.
- Admin announcement banners start collapsed to one line and expand on click.
- Custom themes use your colours exactly as picked.
- The sticker picker shows each server's icon; uploading many emojis or stickers at once is about three times faster.
- "Sign in with your phone" shows the account's real profile picture on the confirm step.
- Locking or sleeping the computer sets you to Idle at once (Do Not Disturb and Invisible are never changed).
- Night-time Dark theme title bar buttons match the title bar on Windows and Linux.
- New accounts join the official Cipherline server by default (switchable on the last sign-up step).

### Security

No publicly known vulnerabilities fixed in this release.

## [0.1.3] - 2026-11-22

### What's new

- **Move your Discord server over.** Create a Server -> "Import from a Discord server" copies your server's channels, roles, permissions, emojis and stickers, plus recent messages and every pin. People claim their old messages (and get their roles back) by signing in with Discord. It runs in the background while you keep chatting.
- **Stickers.** A new Stickers button next to Emoji: server stickers (Server Settings -> Stickers) and your own "My stickers", which sync between your devices and are kept in backups.
- **Themes.** A Light theme that matches the website, Midnight (true black), high-contrast themes, and your own custom themes you can preview live and share with friends.
- **Accessibility settings.** Make the whole app bigger or smaller, change text size and message spacing, and reduce motion.
- **Clearer calls.** A new call-audio engine; Strong noise suppression now uses a newer model that also removes non-speech sounds like eating or a rustling bag, with no large download.
- **Push to talk in games.** Numpad keys, Caps Lock, AltGr, Shift+key, non-English keyboard keys and mouse side buttons now work while a game is in front, and the app tells you when a key can't.
- **More for servers.** Slowmode, age-restricted channels, role icons and two-colour role names, fancy symbols in server and role names, per-channel mute, and bulk emoji upload.

### Changes

#### Import from Discord
- The wizard starts with your bot token and builds the invite link from it; it explains the two Discord settings it needs and checks them.
- Copies the larger of the last 1,000 messages or the last 30 days per channel, with reactions; nobody is notified.
- "Copy messages from Discord" fills channels of a server you already imported.
- A channel or file that can't be copied is reported clearly ("Import finished - issues found") with Retry, instead of being skipped silently.

#### Messages and servers
- Stickers, slowmode, age-restricted channels, role icons and gradient role colours, member-since dates.
- Mute DMs, group chats, channels, categories and servers for a while; mutes follow you to your other devices.
- Server icons keep a transparent background.
- Invite cards no longer show "expired" while scrolling.
- Copy buttons (invite links, theme links, call log and others) work again.

#### Calls
- New call-audio engine; Strong noise suppression uses FastEnhancer; optional manual noise gate.
- When you are alone in a call the app stops uploading your audio until someone joins.
- When a moderator lifts a server mute you are back to what you chose, no manual unmute.
- Sharing a game window Windows refuses to capture now retries, then offers to share that screen instead.
- A screen share that loses its hardware encoder keeps its frame rate by lowering the resolution.
- Declining a call stops your other devices ringing.

#### Look and feel
- Light, Midnight, high-contrast and custom themes; the Screen Lock has a proper Light look and keeps the "Wrong PIN" message on screen.
- The server list's selector no longer over-stretches the first time you open a server.
- Faster start-up and no forced waits around updates.

#### Reliability
- Backups are refused while this device's data can't be read, and ask before replacing a much bigger backup.
- A briefly unreadable local database at start-up is retried instead of showing an error.

### Security

No publicly known vulnerabilities fixed in this release.

## [0.1.2] - 2026-11-18

### What's new

- **Gift Pro to a friend.** Settings -> Subscription -> Gift Pro buys 1 or 12 months of Pro for a friend. The gift arrives as a card in your DM, and they unwrap it with one click.
- **Style a message.** Make rules, announcements and welcome posts stand out: "Style this message" in the formatting bar gives that one message a card with your own background, border, colours and fonts. Servers choose who can style messages, and your saved styles follow you to your other devices.
- **See what your message will look like.** While you type, the message box shows the exact card your styled message will get.
- **Tidier channel lists.** Category labels read clearly as the top level, a new divider category groups categories under a line, and a category can be deleted together with everything in it.
- **Collapsible member lists.** Fold a role, Online or Offline group in a server's member list; the right-hand panel can also be made narrower.
- **Clearer calls.** Background noise and typing are no longer boosted between your words, your voice no longer gets quieter after one loud moment, a mic hiccup no longer costs seconds of speech, and the app suggests a gate setting if it keeps cutting you off.
- **Smoother chat.** Saving or pinning a message no longer makes the chat jump, emoji next to text are no longer cut off at the top, and long messages only collapse past 3,000 characters.

### Changes

#### Messages
- Style this message: a card editor with templates, a visual editor and a CSS box, a "Style messages" server permission, styling in DMs, and a "My styles" library that syncs between your devices.
- The message box takes the card's exact look as you type a styled message.
- Long messages collapse into a preview only past 3,000 characters.
- Saving, unsaving, pinning, unpinning and "Save for me" no longer make the chat jump.
- Emoji sent alongside text are no longer cut off at the top.
- A server invite link in a message is replaced by its invite card (a link you format as a hyperlink stays visible).
- The "Mention everyone?" warning counts only the people who can see the channel.
- Hovering a system line (joined, left, kicked, banned, call started or ended) shows when it happened.

#### Servers
- Category labels read as the top level, divider categories, and "delete category and everything in it".
- Hovering a Calls category no longer shifts the calls below it; a divider category's line fills the row right after you click it.
- The tooltip on a divider members can't see explains the real rule.
- Member list groups fold and stay folded per server; the "Hide member list" button is gone and anyone who had hidden the list gets it back.
- The right-hand panel can be dragged down to 240 px; the left and right resize handles match.
- No second game controller after a custom status.

#### Calls
- Background noise and typing are no longer boosted when you are not talking (the automatic gain boosts speech only).
- Your voice no longer stays quieter after one loud moment; mic volume at 200 % is louder again.
- The voice gate is the fixed threshold again (default -45 dBFS), with a prompt to lower it if it keeps cutting you off.
- A short mic hiccup no longer drops 2-5 seconds of your voice in encrypted calls, and "Normalize voice volume" works again.
- When a moderator moves you to another call, your screen share and camera come with you.

#### Gifts and Pro
- Gift Pro: buy 1 or 12 months for a friend (full price, one-time, nothing renews); they accept it from a card in your DM, with the friend's picture shown in the picker and at checkout.
- Accepting a gift always plays the unwrap before the Pro welcome, including with animations turned off (a gentle fade).

#### Security and sign-in
- QR sign-in signs out, on the server, a session it received but did not use (you rejected the account, cancelled, closed the panel or started a new code).

#### Other
- Keys opens the Firewall game in Do Not Disturb and his other busy poses (not during a call), and the view behind the game stops drawing while it is open.
- Font and text-size menus stay on screen in a narrow window; several small-window layout fixes.

### Security

- GHSA-4528-x5fx-h6hg (joi, fixed in 18.3.1)
- GHSA-g3hv-75wg-m249 (minimatch, fixed in 11.0.1)

## [0.1.1] - 2026-11-17

### What's new

- **Format your messages.** Bold, italic, underline, strikethrough, spoilers, code blocks, quotes and lists, written the way you already know (`**bold**`) or from the new formatting bar next to the paperclip. The message box shows the formatting as you type, and pasted Markdown or code can be formatted with one click.
- **Fonts and text sizes.** Pick a font for a message (handwritten, typewriter, marker, readable and more) and make some words big and others small, all in one message. Nothing sticks after you send.
- **Your game, in detail.** Games and apps that support Rich Presence (FiveM, FACEIT, Rainbow Six Siege and many more) show the round, score, party and time on your profile, and FiveM, RedM, alt:V, RAGE MP and FACEIT are now detected. You choose whether friends see the details.
- **Sub-categories and dividers.** Organise a server's channel list with sub-categories one level deep and labelled dividers, in the channel list and the Calls panel.
- **Custom #numbers for Pro.** Pro members can pick their own #0001-#9999 tag, right in the username field.
- **Smoother calls.** A much gentler automatic voice gate, echo cancellation on Auto (on for speakers, off for headphones), push to talk that works while another app has focus, and screen shares that phones can decode.
- **Clearer replies and server tools.** Replies show who wrote the original, roles can be changed from the member list and Server Settings, and the server audit log covers every admin action in plain sentences.

### Changes

#### Messages
- Discord-style formatting with a formatting bar, live preview in the message box, seven fonts and Small / Normal / Large text that can be mixed within one message; notifications, previews and search always show plain text.
- Pasting Markdown or code offers to format it; long code collapses like a long message, with expand and a full-screen reader.
- Replies show the original sender's name; replies to files say "Image" or "Attachment".
- Jumping to a far-back pinned message or reply lands on it the first time.
- Right-click "Mark as Read" on channels, categories, servers and folders now stays read after a restart.
- You can send your safety code again to someone you already verified.

#### Servers
- Sub-categories and dividers in the channel list and the Calls panel, with drag and drop; a sub-category can't be dropped outside a category.
- Creating a channel takes you into it; creating, renaming and deleting channels show up instantly; channel names can use emoji and punctuation.
- One role picker everywhere, a "Roles" flyout in member menus, and role changes from Server Settings -> Members.
- The server audit log records every admin action, including role changes, sub-categories and dividers, in plain sentences.
- Leaving a server is instant.

#### Profiles and activity
- Pro members can change their #number (once every 24 hours); a custom number is replaced by a random one when Pro ends.
- Rich Presence: round, score, party and time for supporting games, with a "Share game details" switch.
- Game detection for FiveM, RedM, alt:V, RAGE MP and FACEIT; Roblox no longer shows as playing after it closes.
- "Last seen 20h ago" on profiles, a black centre on the Do Not Disturb dot, and a searchable time zone picker.
- High-five achievements.

#### Voice, video and screen share
- The automatic voice gate is much less aggressive and listens for your voice, not just its level.
- Echo cancellation is Auto by default, with a mid-call prompt if echo is detected.
- Push to talk and push to mute work while another app has focus, on Windows and Linux; push to mute plays the mute sounds.
- Screen shares and cameras are no longer half-dropped on phones, and no longer stop silently or go grey on a republish.
- A one-time card for AMD and Intel graphics users on Windows and macOS asks for screen-share reports.

#### App
- Home "Happening now" stays compact with many calls; the server rail shows floating arrows for pings above or below.
- The "Applying update" popup matches the installer.
- Fewer false "closed unexpectedly" prompts and a fixed "write EPIPE" crash.

### Security

No publicly known vulnerabilities fixed in this release.

## [0.1.0] - 2026-11-14

### What's new

- **Cipherline 0.1.0 is the first public release.** Earlier test builds were numbered 1.0.x and now show as 0.0.x; this version carries on from them, and your account, keys and settings come along.
- **Subscriptions, clearly.** Pick monthly or yearly, see the total with tax before you pay, and read the renewal terms right above the Pay button. Early subscribers get a Founder badge and a founding price that stays locked in while they stay subscribed.
- **Friends and activity.** A redesigned Friends page with Online and Offline groups and a panel showing who is in a call, playing or listening. Friends can see "Listening to" and "Watching" with album covers, off until you turn it on.
- **Import a Discord server.** Paste a Discord template link when creating a server, preview the channels, roles and permissions, and create it in one go.
- **Clearer, louder voice.** Voices are louder and more even, quiet microphones are lifted, the voice gate follows your room's noise, and light noise suppression is now the default.
- **Smoother screen sharing.** Share audio on Linux, graphics-card encoding by default on Linux, steadier switching of quality or source, and a prompt that suggests a setting your computer can keep up with.
- **Reports you can trust.** Reporting a message now proves it really came from the sender, and reports can include screenshots.
- **Animated pictures everywhere.** Animated server icons and banners for everyone, with a proper cropper for animated avatars and banners.

### Changes

#### Subscription and billing

- Subscribing shows the monthly price plus tax, the renewal terms and where to cancel in plain text above the Pay button, with a box to tick before you can pay; the total including tax is shown once your address is known.
- Pro can be bought monthly or yearly, and you can switch between them in Settings, Subscription; monthly to yearly is charged pro rata straight away, yearly to monthly takes effect at the end of the paid year.
- Founding members keep their price for as long as the subscription stays active; Settings, Subscription explains what keeps and what ends the lock in plain words.
- Cancelling as a founding member is a "slide to cancel" prompt that spells out what you give up before anything is sent.
- A permanent Founder badge for the earliest subscribers shows next to their name on profiles and the Friends list.
- A one-time prompt in the last days of a Pro trial, never during a call.
- Checkout notes that Apple Pay and Google Pay are available on cipherline.chat.

#### Friends, activity and profiles

- The Friends page is redesigned: Online and Offline groups with counts, thin rows with Message, Call and More always visible, a search box, and clearer pending requests that fit in narrow windows.
- A friends activity panel shows friends in a call you can see (with Join), playing a game or listening to music.
- "Watching" shows a video, show or film playing on your computer, with its own switch next to "Listening to".
- Album covers show on profile views, and rows open the song or video, or search for it on its own platform; the platform's logo is shown in lists.
- The first time a music app is detected, a card asks once whether to show what you are listening to.
- "Listening to" works with any music player, keeps updating while Cipherline is in the background, and on Linux no longer needs playerctl.
- Steam is verified-only: connect it under Profile, Showcase to show level, XP, games, hours, badges and recent achievements; the Playing line disappears shortly after you stop.
- Press anyone's level to see their progress and what they have unlocked; reaching a new level plays a short celebration, and four starter achievements cover your first days.
- Your profile style (halo color, glow, theme) now shows everywhere your avatar appears, and animated avatars play when someone is talking in a call.
- The DM side panel and onboarding use the new profile card look.
- Settings, Connections and Personalize are merged into one "Activity & Style" section, and the Security tab moved to a combined "Security & devices" page.

#### Servers and invites

- Create a Server can import a Discord template: preview channels, categories, roles and permissions, and see what cannot be carried over.
- Animated server icons and banners (GIF and animated WebP) are free for everyone; they play on hover and while Cipherline is in front.
- Picking an animated image for an avatar, banner or server opens the normal cropper and saves one animated image.
- Invite People lists recent friends you can invite with one click, and changing expiry or max uses updates the link by itself.
- Right-click a server and choose "Invite people" without opening it first.
- Join, leave, kick and ban lines now reach everyone in the channel, and can be deleted from their right-click menu (for everyone, with Manage Messages).
- Server voice moderation: server deafen only stops that person hearing microphones and leaves their mic and shares alone.
- Create, join, invite, report, delete, transfer, rename and other dialogs share one new, clearer style; Kick and Ban now open their confirmation again.
- Block user and Remove friend ask first from every place they appear.

#### Messaging and emoji

- Typing a full `:name:` and pressing Enter sends the emoji, and emoji names use letters, numbers and underscores.
- Hovering an emoji in the picker shows its code, and "+ Add" in My Emojis adds one without closing the picker.
- The emoji picker no longer lists the same emoji twice, and custom emojis in Frequently Used show without hovering.
- DM and group previews show your custom emoji picture instead of `:name:`.
- A group icon set at creation shows straight away.
- A full inbox now says "Their inbox is full" instead of a generic failure.
- The "Message" hint in the box no longer disappears after sending.
- Chat text is sharp on Windows again: messages use ClearType instead of the softer greyscale smoothing.
- Home pins can be rearranged by dragging or with Alt+Arrow keys.

#### Calls and voice

- Voices are louder and more even: quiet microphones are lifted further, loud ones are turned down harder, and everyone plays at the same level.
- Auto gain recovers within a fraction of a second, no longer over-boosts after a quiet stretch, and no longer stays turned down after one loud moment.
- The mic volume slider feeds auto gain, so 150 to 200% no longer clips or gets squashed.
- Voice gate has an Automatic switch that follows your room's noise level; your own threshold is kept for when you turn it off.
- Light noise suppression is the default and no longer crackles on loud speech; existing users move to it once, with echo cancellation off by default.
- Switching noise suppression during a call takes effect immediately, and a prompt offers Strong if your room stays noisy.
- Notifications, Idle timeout decides when you go Away (1 to 30 minutes).
- People joining and leaving now animate everywhere they appear, and someone who joins while you are viewing another server shows with their name and avatar.
- The per-person volume slider shows 0 to 200% while you drag.
- In large calls only the 25 most relevant cameras are decoded at once; the rest show avatars until they speak.
- Turning on your camera while another app holds it says so.
- Calls no longer end at 0:00 on a computer with no microphone.
- The 10-minute key change no longer freezes other people's camera and screen share for a moment.
- Screen lock no longer triggers while you are watching a video.
- Join sounds no longer go silent at random, and Settings, Notifications has one Ringtone volume slider instead of per-event sounds.
- Windows laptops with two graphics cards use the faster one while "Prioritize call video while gaming" is on, which costs some battery.
- The default camera shortcut moved from Ctrl+Shift+V to Ctrl+Shift+F10 so Paste as plain text works.

#### Screen sharing

- The share picker offers a lower setting when your encoder cannot keep up, and on Windows explains when a game in front is starving the share; nothing changes without a click.
- Screen share never lowers your quality by itself.
- Changing quality, source or codec during a share keeps viewers where they were instead of closing and reopening the stream, and a source that will not open leaves the share running.
- Viewers can hover the eye on a share to see who is watching.
- A viewer whose H.265 decoder stalls gets the picture back by itself, and the lighter copy shows a small note saying so.
- Your own share shows as a tile in the fullscreen call view, and right-click offers Fill Entire Screen on any video.
- Quality now follows your real screen size, with a higher ceiling for H.265, lower ceilings above 720p, and a stronger start for large shares.
- 90 fps is offered for a whole screen; a window share tops out at 60.
- Turning share audio on or off no longer restarts the capture or shows an extra permission box.
- Fixed crashes when starting or changing a whole-screen share, a blank share after an encoder failure, and a share that captured nothing being blamed on the encoder.
- Ultra-wide and Surround displays share sharper and more reliably.
- On Windows, a share no longer goes silent for viewers while a full-screen program is in front, and you are told when it happens.
- Laptops with an Intel and an NVIDIA or AMD graphics card no longer capture at 4 to 5 fps.
- A still screen keeps re-sending its last picture so viewers' tiles do not look frozen (Linux and macOS).
- Drawing on someone's share is faster, and sharers are told when their desktop cannot show it.
- A notice appears when the capture itself, not the encoder, limits the frame rate.
- Quality problem reports show which side froze a share.

#### Linux

- Screen shares can include audio on PipeWire desktops, and on Wayland a window share can include one app's audio.
- Hardware screen share is on by default and uses NVIDIA (NVENC) or AMD and Intel (VA-API) when a self-test passes, with the normal share as fallback; it also sends the lighter copy for viewers.
- A first-share card on each computer asks for test data and explains which encoder was used.
- Hardware video decoding for watching shares and cameras, with a one-time offer to install the NVIDIA or encoder driver when it is missing.
- The annotation overlay works on Wayland (KDE Plasma, GNOME, Sway, Hyprland, COSMIC) and for single windows on X11.
- On Xorg the screen picker no longer shows blank tiles.
- Wayland: one system picker per share, capture at the quality you choose, and changing a share no longer freezes it.
- Call keys work while another window is focused on KDE Plasma and desktops with the GlobalShortcuts portal; Settings, Keybinds says what your desktop really does.
- The "Cipherline is ready" notification at every login on GNOME is gone, and the first launch no longer hangs after you create a keyring.
- The .deb shows its app icon, a failing update offers Retry or a direct download, and the AppImage no longer needs libfuse2.
- KDE users no longer show as "Playing Dolphin Emulator", and the wallet password prompt is explained.
- Camera on a hardware encoder no longer freezes after a few seconds.
- A killed or crashed Cipherline no longer leaves a background process behind.
- Reports from Debian and Ubuntu kernels can be sent.

#### Settings, backups and updates

- Beta diagnostics are off unless you turn them on in Settings, Advanced; the call rating card appears every 25th call.
- Backups tell you when a destination needs you, such as a Google Drive sign-in Google no longer accepts.
- Backups restore the listening and watching switches, never include another account's custom sounds, and never roll back achievement progress or notes on a device that already has newer ones.
- Restoring a backup made by a newer version skips the part it does not know and restores the rest.
- Syncing history from another device also brings over your custom notification sounds, and the Send history button shows progress and cannot start twice.
- When Cipherline restarts to install an update it shows an "Applying update" card.
- Select menus open upward or shrink to fit instead of being cut off.
- Local data can no longer be overwritten after a failed load at launch or sign-in.
- Settings, Privacy no longer has the age-restricted content toggle.

#### Fixes

- Chats no longer show spurious "A message couldn't be shown" rows, and older join and leave lines show again.
- Screen lock, Idle and Away are named consistently; the yellow moon status is "Idle" everywhere.
- High fives show one notification, and pressing it twice in a day says so.
- Share your profile, Copy image now works in the app.
- Block, Remove friend, Kick and Ban confirmations no longer fire on a stray click.
- Animated avatars and icons freeze when Cipherline is not in front and stop playing after you leave a server.
- The server rail selector no longer stretches when you come back from Home or Settings.
- The fullscreen call grid picks the best layout again, and Home's Happening now card no longer offers Return on the call you are in.
- An incoming call opens its Accept and Decline panel on Home.
- The setup dot field no longer shows blank on some graphics cards and plays on computers without a working one.

### Security

No publicly known vulnerabilities fixed in this release.

- A group member can no longer forge edits, deletes or messages as another member.
- A contact can no longer set an avatar address that makes your app fetch from their server and reveal your IP.
- The update signature check no longer passes the file name through a shell.
- Call keys, avatar keys and the replay ledger are bounded, and document previews refuse zips that lie about their size.
- Third-party frames are denied permissions by default, the local app server refuses requests for other hosts, and backup restore checks every record against the sealed index.
- Channel keys also rotate every 7 days, not only when someone loses access.
- Reports carry a cryptographic proof, so a message cannot be faked in a report.
- Beta diagnostics are opt-in and off by default.
- Electron updated to a current release.

## [1.0.23] - 2026-10-25

### What's new

- **Redesigned profiles.** Click a name for a quick preview, or open the full profile with tabs for mutual friends and mutual servers, a showcase, achievements and your level.
- **Make it yours.** Pick a profile theme, avatar decorations and effects (including seasonal Halloween ones), send a high-five, keep private notes about people, and share your profile as a card with a QR code.
- **Steam and Spotify.** Link Steam to show your games, and friends can see what you are listening to if you turn that on.
- **My Emojis.** Add your own emojis, animated ones too, and use them anywhere, including in your custom status.
- **Custom status.** Set a status with an emoji and have it clear itself after a time you choose.
- **Better screen sharing.** A lighter copy for slower viewers with automatic fallback, hardware encoding on NVIDIA, audio that stays in step with the video, and zoom that fills the view.
- **Call personalization.** Choose your speaking ring color and an entrance sound, including one of your own.
- **Faster channel keys.** New members and returning devices get their channel keys sooner, so messages unlock faster.

### Changes

#### Profiles

- Redesigned profile card: a quick preview when you hover a name, and a full profile with tabs for Profile, Mutual friends and Mutual servers, each shown only when it has something in it.
- Profile themes, avatar decorations and effects, including 8 new decorations and 7 new effects with their own options (color, intensity, speed), and seasonal Halloween items; items you have not unlocked can be tried on first.
- Showcase, favorite games, interests and links on your profile; display name, local time and who can see what (including friends-only).
- High-five someone from their profile, see how long you have been friends, and keep private notes that sync across your devices.
- Achievements and a level, earned on your device, with an optional "Most played this week".
- Share card for your profile with a QR code.
- Animated avatars and banners, a verified mark, badges that do something, and an easter-egg count on profile badges.
- Settings, Profile is reorganized into Basics, Style, Showcase and Privacy; changes save as you go, with no Save button.
- A new color picker with a saturation area, hue slider, hex field, presets and recent colors, plus "Match my banner" colors picked on your device.

#### Connections

- Settings, Connections: link a verified Steam account to show your level, library size and recent games.
- Spotify showcase: up to three public playlist or album links on your profile.
- "Listening to" status for friends, off by default; it reads what your computer is playing and shows it where a game would appear (a game still wins).

#### Emoji and status

- My Emojis: add personal emojis (animated too), manage them in Settings, Personalize, and use them in chat, reactions and the emoji picker; save one from a message with a click. They sync across your devices and are included in backups.
- Custom status: set, edit or clear it from the status picker, choose when it clears, and see it in the status line everywhere; a My Emojis emoji can be your status emoji.
- The emoji picker has Server emojis and My Emojis tabs.

#### Calls

- Speaking ring color, including a custom color from the in-app picker, with a preview that shows your avatar.
- Entrance sounds in calls, including your own custom sound, processed on your device and sent encrypted inside the call.
- Moderators can move a member into a private call, as long as the moderator can join it; the member joins that one call as a guest.
- Light noise suppression now actually starts, and Strong switches to Light by itself if your computer falls behind.
- Voice can no longer fall seconds behind in a call.
- Calls remember audio settings per microphone and speaker, with "Voice & Video settings" from the call's mic and speaker menus.
- Echo cancellation is off by default, and every input and output volume control is capped at 200%.
- Level call volume: a faster sender-side leveler and a listener-side "Normalize voice volume".
- A fullscreen strip shows cameras and active speakers first.
- Your camera on/off sound plays when you press, not after the camera opens.
- A call key can be handed to a joiner by anyone who holds it, so joining is quicker.

#### Screen sharing

- A lighter copy of your share is on by default, used from the first viewer on heavy shares; viewers fall back to it automatically when the full picture is choppy, and go back when it recovers.
- Hardware encoding on NVIDIA machines: a share never sits on a software encoder, and software encoding at a high frame rate switches or caps itself.
- Screen-share audio stays in step with the video, and is never run through voice processing.
- Zoom on a focused share fills the stage, and the focused picture extends behind the strip and call controls.
- The screen-share bitrate ceiling is capped and scales sensibly with frame rate.
- Quick screen share shares the window that was in front when you pressed the key; the Screen Share shortcut moved off Ctrl+Shift+S.
- HDR screens can be shared with correct colors; HDR native capture is off by default.
- Crash reports now keep the last moments of a call.

#### Channel keys

- Channel keys arrive faster: one request covers many channels, a rotation hands the new key to every member at once, and keys are installed newest first so recent messages unlock first.
- Re-asks name only the keys that are missing, and "waiting for channel keys" no longer flaps or appears for messages a key cannot fix.

#### Messaging and servers

- Long messages (over 5,000 characters) collapse behind Expand and Open full screen.
- Unsent DM and group drafts survive switching conversations and restarts, and show as "Draft:" in the conversation list.
- Kick and ban confirmations were redesigned, and Shift-click skips the delete confirmation (the hint is shown in the dialog).
- Reply is hidden in channels where you cannot send messages.
- New message dialog is single-select with a quiet "Start a group chat" link.
- Hovering the Pro badge shows how long someone has been Pro.
- A reaction chip bursts once when it piles up to ten.
- Transparent images keep their transparency, and editing a message puts the caret at the end.

#### Settings and polish

- Settings are calmer and easier to scan: Voice & Video, Notifications, Storage, Advanced, Activity, Keybinds, Privacy and Appearance have fewer, clearer cards, and sections stay open until you close them.
- Double-click any slider that has a default to reset it.
- "Still using these devices?" prompts and stale-device badges.
- Per-destination progress bars for Back up now, and backup failures name the step that failed.
- A single glyph on the taskbar overlay: mention, deafened, muted or unread.
- Safety numbers: a one-time hint and a first-verification moment, and a re-check is only suggested after a year.
- Full-screen "Update required" and "App shut down" screens, and account, security and update dialogs on the shared dialog frame.
- Rotating tips and dry lines on the loading screen.
- Playful touches: Keys on Home reacts to what you are doing, plus moments for first message, first call, milestones and the calendar, a rare alternate ringtone, and a few hidden surprises.

#### Fixes

- "Playing" shows only while the game is actually running.
- A Windows log-off, sleep or flaky connection is no longer reported as a crash or a freeze.
- Resuming from sleep waits for the network, then retries.
- The Settings camera preview follows the camera you pick, and "click to copy" for the version and commit works.
- DM and group drafts were being cleared whenever the conversation list loaded.
- Referral bonuses no longer turn a paying or comped account into a trial.
- No focus box around whole panes after Alt-Tab.

### Security

- GHSA-g7r4-m6w7-qqqr (esbuild, fixed in 0.28.2; renderer build tooling)
- GHSA-rj75-hqrm-r3gf, GHSA-w9m9-85wc-3x92 (postcss-selector-parser, fixed in 7.1.6; renderer build tooling)
- GHSA-hp3w-g68c-fv3c (sprintf-js, removed from the shipped app's document-preview dependency chain)
- Messages that claim to come from one of your own devices are now checked against the devices you have confirmed. A newly added device can't hand out encryption keys until you confirm it.
- Syncing history to a new device now only accepts the transfer this device asked for, and asks before importing it.
- In server channels, an edit is only applied when it comes from the message's author, and a delete when it comes from the author or a moderator.
- A call's encryption key is checked against the conversation and the call it belongs to before it is used.
- Choosing a new backup passphrase now requires a strong one. Passphrases you already saved keep working.
- Google Drive access now runs entirely in the app's core and is limited to Cipherline's own backup folder; the app window never sees the Drive sign-in token.
- Screen and app-audio capture now need either a choice made in Cipherline's own share picker or your approval in a system dialog.
- Release builds now refuse to run as a plain Node.js process, ignore debugging switches, check their packaged code for tampering on start, and encrypt stored cookies. On macOS, two permissions that let other programs load code into Cipherline were removed.
- Stricter checks on incoming message keys, channel keys and links, and safer handling of received documents and file names.
- Moving a member into a call they could not otherwise join uses a single-use, 60-second grant that lets them into that one call only, and the call's encryption key is handed to them end to end encrypted, bound to that call. They cannot re-enter later with an old token.
- Custom status images (My Emojis) and your custom entrance sound are never stored on the server: status images stay on your devices, and the sound travels encrypted inside the call.
- Steam on your profile is marked verified only after you prove the account through Steam's own sign-in; Steam and Spotify artwork loads through Cipherline's servers so those services do not see your address, and the "Listening to" status is friends-only, off by default and left out of backups.
- HDR native screen capture is off by default.

## [1.0.22] - 2026-10-14

This release also carries everything that was in 1.0.21, which was tagged but never published to users.

### Changes

#### Calls

- Call moderation: moving someone to another call no longer looks like a kick, and members you move see a "you were moved"
  cue. There is a new Disconnect action next to Move to, with a confirmation, and the moderation permissions have clearer names.
- Calls channels have their own "Start calls" permission, so who can start a call is separate from who can join one.
- A Calls channel can end its call for everyone when the person who started it leaves on purpose.
- Your mute and deafen state stays put when you switch or are moved to another call, and members outside the call can see it.
- New echo cancellation setting (on by default) that applies to every microphone open and takes effect live during a call.
- Output device changes are verified, there is a "Test speakers" button, and attachment players follow the speaker you pick.
- The microphone you publish follows the system default input mid-call, and the voice gate works with noise suppression off.
- Call video recovers on its own after a graphics driver reset.
- Mic, deafen and camera icons now draw a clear slash when off.
- A global keybind answers screen annotation requests, and fullscreen opens on the stream you had focused.

#### Screen sharing

- Screen sharing survives games and 32:9 Surround displays, and "Prioritize calls and screen share while gaming" is now one
  setting. While sharing, Cipherline raises its scheduling priority, opts out of Windows power throttling, and applies a new
  quality right away when you change the shared source.
- A one-time hint suggests sharing the game window rather than the whole screen.
- Wallpaper Engine is no longer shown as a game you are playing, and a Steam-folder program left running no longer reads as
  "Playing" forever.

#### Messaging & servers

- Link channels with `#` and pick from a lookup list, just like @mentions. The @mention picker follows the live server roster.
- Reactions appear instantly; if one does not go through, the chip turns red with Retry and Remove.
- A pending message looks sent, and an undelivered one shows a red "!" with Retry and Discard. A hung send now times out.
- New Copy image in the chat context menu.
- The message action bar sits inside the hovered row, straddles its top edge and is full size again.
- Channel history loads 100 messages at a time; saved and pinned messages always load, and jumping to a message loads its
  surrounding context.
- Channel keys arrive in seconds after you join a server instead of minutes, and a whole-pane "waiting for channel keys"
  state replaces a page of key pills. New members also see who is online right away.
- An edge pill points to unread channels scrolled out of view in the channel list.
- Right-click the DMs and Group chats buttons for Mark all as read, New message and New group chat. A "+" beside a group's
  Members heading adds people.
- Read state for DMs and groups now stays in sync across your devices.
- Usernames are checked against a profanity filter and can be changed once every 24 hours; existing names are not touched.
- The Friends view no longer shows "no friends" while the panel lists one.

#### Privacy & security

- Revealing the backup passphrase or the recovery key now asks you to confirm it is you (your two-factor code, or your
  password if two-factor is off) and re-hides after five minutes.
- Restoring a backup asks for that backup's own password.
- Google Drive backups now use only the narrow "files created by this app" permission.
- Page zoom is locked on every window, so keyboard, wheel or pinch zoom can no longer break the layout.
- The Screen Lock now makes everything behind it unreachable, not just covered, leaves no trace of the loading bar, and
  suggests hiding notification previews while it is on.
- Update manifests are cryptographically signed and verified on every platform before an update is used.
- Every Windows executable and library we ship is now code-signed, and release builds are checked for it.
- Hardening from a full code-scanning pass: every identifier placed in a web address is encoded, image addresses are
  validated before anything is loaded, and file-path checks go through one safe helper.
- Dependencies were brought up to date, including Electron 43.2.0 to 43.7.9 (see Security below).

#### Billing & Pro

- One-step checkout: card details and tax location are now one form, with Link on desktop and wallets on the web, and no
  trip to a browser. Bank payments are not offered.
- One purchase email instead of two, with subtotal, tax and total, plus notices for cancelling, resuming, a subscription
  ending, and a changed card. Abandoned checkouts no longer appear in payment history.
- A "You're Pro" celebration plays once per purchase.

#### Settings & polish

- Storage settings gains a Servers section in the purge list, a redone "Purge older than" menu, and shows DM and group
  avatars in its rows.
- Date of birth at sign-up is typed as MM/DD/YYYY with an automatic mask; the invite button is centred and the privacy dots
  react to the pointer; onboarding storage-step handles are polished.
- Backup reminders update live and clear once backups are set up or a backup completes.
- Channel and category settings dialogs scroll on small windows, and Settings navigation no longer lags on hover.
- The lock screen shows the animated dot field instead of the loading scene.

#### Platform (Linux / macOS)

- Screen share on Linux and macOS: Cipherline now says what each system supports, and on Wayland notes the 60 fps limit of
  the system capture. Hardware H.264 encoding on Linux is available as an opt-in (`CIPHERLINE_LINUX_HW_ENCODE=1`).
- Updates are checked hourly, on wake and when the network returns, always finish inside the app with automatic retries,
  and a downloaded update installs on the next launch.

#### Fixes

- A normal quit is no longer reported as a crash.
- The ending of a call by the person who started it is more reliable (it waits for the server and retries room cleanup).
- The Home backup tile clears correctly and the profile panel has no stray ring around the controller icon.
- Reaction emoji stay centred at fractional display scales.
- Window refocus no longer briefly freezes the interface during background clean-up.
- Rows a key cannot fix no longer say "waiting on channel keys", and deleting a message needs no key.

#### Open source & transparency

- Every change to the public repository is now checked by GitHub's CodeQL code scanning, and every pull request runs the full build and test suite before it can merge.
- The main branch is protected: changes go through a reviewed pull request with passing checks, and force-pushes and deletions are blocked.
- Each stable release is published as a signed GitHub Release with checksums, Sigstore signatures and build-provenance attestations (installers stay on our update feed).
- Every release now ships with release notes and a security section listing the publicly known vulnerabilities it fixes; a release cannot be published without them.
- Fuzz tests now exercise the backup-file reader and the update-signature checker with random inputs.
- Build steps in the release workflow are pinned to exact versions, and the security policy states response times (acknowledgement within 48 hours, initial assessment within 5 business days).
- Cipherline is working toward the OpenSSF Best Practices badge, and the repository's OpenSSF Scorecard rating has improved substantially.

### Security

Publicly known vulnerabilities fixed in this release, by updating dependencies (advisories present in the 1.0.21 build
and absent from this one).

Electron 43.2.0 to 43.7.9, in the shipped app:

- GHSA-gr2m-v5gq-v685, GHSA-j84w-jfhq-vhvj, GHSA-9qh4-3jw8-366w (Electron, fixed in 43.4.1)
- GHSA-qmv3-fv6v-rmhq (Electron, fixed in 43.5.0)

Other dependencies in the shipped app:

- axios 1.20.0: GHSA-vh66-26gq-q6x8, GHSA-9fr6-4gfg-395g, GHSA-c29m-xwm3-cm6r, GHSA-mghh-pgcx-3jjj, GHSA-x97p-jq2g-jp4f,
  GHSA-3pq3-5fj3-cg6v, GHSA-542g-h47m-68v8, GHSA-j8rh-479h-cp32, GHSA-4hqw-qxg8-jxx2, GHSA-m8m8-qj5v-23w3,
  GHSA-44g4-m2mj-wpvx, GHSA-r4gj-5m52-g5wh
- react-router 7.18.4: GHSA-qwww-vcr4-c8h2
- electron-updater and builder-util-runtime 9.7.0: GHSA-p2f4-r6v6-j797
- @xmldom/xmldom 0.8.15: GHSA-6gmq-8vp8-gcm6, GHSA-w2rr-34g9-rvrj, GHSA-4w3w-2rp5-g8jm, GHSA-c7q8-3ch8-vqpv,
  GHSA-27p8-2357-5qqv, GHSA-6h8r-xr42-gp59, GHSA-8344-3jmq-59r6, GHSA-x4fp-j954-r2f4, GHSA-965w-775f-mr7g, GHSA-93r5-fhx6-vmg9
- brace-expansion: GHSA-3jxr-9vmj-r5cp, GHSA-mh99-v99m-4gvg, GHSA-rgw5-rvv9-x895, GHSA-q2hr-2g5m-vwhr, GHSA-qhr7-859c-m2p7,
  GHSA-6j4f-fj2g-mc7p
- js-yaml 4.3.2: GHSA-52cp-r559-cp3m, GHSA-5p4m-2wfm-xmqj, GHSA-2883-xcg3-v3hh
- uuid 11.1.1: GHSA-w5hq-g745-h8pq

Packaging and build tooling (electron-builder 26.15.7 and the build chain):

- app-builder-lib (Linux AppImage search path): GHSA-7g7r-gx96-252g
- tar 7.5.22: GHSA-23hp-3jrh-7fpw, GHSA-8x88-c5mf-7j5w, GHSA-gvwx-54wh-qm9j, GHSA-r292-9mhp-454m, GHSA-w8wr-v893-vjvp
- shell-quote 1.12.0: GHSA-pqg4-j6r4-53mv, GHSA-395f-4hp3-45gv
- undici: GHSA-4cwx-7wf7-3272, GHSA-w293-vg96-wgc3, GHSA-rfgv-xxqx-mfg5, GHSA-3wwx-pv8p-q78v, GHSA-pmjh-fq2x-6v4x,
  GHSA-3xpg-4rpp-hhhm, GHSA-2jfj-6hjv-fm6j, GHSA-rx4f-c7p8-82vq, GHSA-jr45-8vmc-qm54, GHSA-8xcm-r25x-g524,
  GHSA-m8rv-5g2x-5cg5, GHSA-v3r7-h72x-cjcm, GHSA-r53p-7pc4-xj5r, GHSA-2gqq-gqf2-x968, GHSA-8436-99hf-9mmv
- http-cache-semantics: GHSA-ch52-4w7c-c8xp
- postcss, nanoid, source-map-js, browserslist and baseline-browser-mapping (renderer build): GHSA-r28c-9q8g-f849,
  GHSA-fxqj-rqcc-2cmp, GHSA-28wg-ghj8-5hjv, GHSA-2v37-7h3g-55p8, GHSA-68fv-2mgg-jv7q, GHSA-c83g-rgw3-j3cx,
  GHSA-73wf-gq98-2v4g, GHSA-w5vr-8v7q-w6rv

Also hardened, without public advisories: the issues found by code scanning (URL and path handling, image loading), the
Screen Lock isolation, signed update manifests, signed Windows binaries, and a step-up check before secrets are revealed.

## [1.0.21] - 2026-10-09

### Changes

- Tagged but never published to users. Everything in this version shipped in 1.0.22.

### Security

- Not recorded: this version was never released; see 1.0.22.

## [1.0.20] - 2026-10-09

### Changes

- No user-facing changes (version bump only).

### Security

- Not recorded: this entry was written after the release, before security notes were kept per release.

## [1.0.19] - 2026-10-09

### Changes

- Channel keys: key distribution is now flow-controlled, which stops a burst of key hand-shakes from flooding a server with
  many members.

### Security

- Not recorded: this entry was written after the release, before security notes were kept per release.

Earlier versions (1.0.18 and before) are not listed here.
