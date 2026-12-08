import { msg } from '../../../i18n';
// Copy shared by the Create a Server gallery (TemplateGallery) and its non-gallery fallback (CreateServerModal). A plain module so the component files
// export only components (react-refresh).

/**
 * The two Discord starts, worded so they can't be mistaken for each other: a template link copies only a LAYOUT; the import brings over a whole server
 * the user runs (through their own read-only bot). The import list is what the Discord import genuinely copies: structure, emojis, stickers, recent messages
 * with every pin, and (claude/discord-automod-import) its AutoMod rules and moderation settings (verification, raid settings, alerts channel -> mod log).
 * Permissions come over with the roles and channels. Keep it in step with that wizard rather than with plans, and to TWO lines at the card width (the
 * templates harness measures it).
 */
export const DISCORD_TEMPLATE_SUB = msg('Paste a discord.new link to copy just the layout: channels, roles and permissions.');
export const DISCORD_IMPORT_SUB = msg('Bring over your server: recent messages, roles, channels, emojis, stickers, AutoMod and moderation settings.');
