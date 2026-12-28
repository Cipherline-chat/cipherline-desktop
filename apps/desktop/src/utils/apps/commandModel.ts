/**
 * Bot platform T8: the `/` command palette's model (plan section 9 "Composer", contract 5.3). Pure, unit-tested.
 *
 * The palette lists the chat-input commands of the apps installed in the server (`GET /v1/servers/:sid/app-commands`,
 * already filtered by the server to what the caller may use). Choosing one flattens sub-commands into one entry each
 * ("/ticket open"), like Discord. Option values are validated here against the command's own rules before anything is
 * sealed; the bot validates again (the client is untrusted), this is only so the member sees a useful message.
 *
 * The data built here is Discord's `ApplicationCommandInteractionData` shape, so ported bots read it unchanged. It is
 * sealed to the bot by the main process (`apps.sealInvocation`) and never sent to Cipherline in clear.
 */
import { Bots } from '@cipherline/shared';
import { t } from '../../i18n';
import { parseAppImage, type AppImage } from './appImageCore';

const T = Bots.ApplicationCommandOptionType;

export interface PaletteApp {
    id: string;
    name: string;
    avatar: string | null;
    /** The bot's encrypted picture (contract 9.5.e). */
    icon?: AppImage | null;
    verified: boolean;
    botUserId: string | null;
    commands: Bots.ApplicationCommand[];
}

export interface CommandEntry {
    app: PaletteApp;
    command: Bots.ApplicationCommand;
    /** [group?, sub?] names under the command. */
    path: string[];
    /** "ticket open" (no slash). */
    fullName: string;
    description: string;
    /** The leaf options the member fills in. */
    options: Bots.ApplicationCommandOption[];
}

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const NAME_RE = /^[-_\p{L}\p{N}]{1,32}$/u;
/** User (2) and message (3) command names are free text shown in a menu, spaces allowed (Discord). */
const validName = (name: string, type: unknown): boolean =>
    type === 2 || type === 3 ? name.trim().length > 0 && name.length <= 32 && !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(name) : NAME_RE.test(name);

/** Parse the palette response defensively: an app or command that breaks the contract is dropped, not guessed. */
export function parsePalette(raw: unknown): PaletteApp[] {
    const r = rec(raw);
    if (!r || !Array.isArray(r.applications)) return [];
    const out: PaletteApp[] = [];
    for (const a of r.applications.slice(0, 50)) {
        const ar = rec(a);
        if (!ar || typeof ar.id !== 'string' || typeof ar.name !== 'string' || !Array.isArray(ar.commands)) continue;
        const commands = ar.commands
            .map(rec)
            .filter((c): c is Record<string, unknown> => !!c && typeof c.id === 'string' && typeof c.name === 'string' && validName(c.name, c.type))
            .slice(0, 125) as unknown as Bots.ApplicationCommand[];
        out.push({
            id: ar.id,
            name: ar.name.slice(0, 80),
            avatar: typeof ar.avatar === 'string' ? ar.avatar : null,
            icon: parseAppImage(ar.icon),
            verified: ar.verified === true,
            botUserId: typeof ar.bot_user_id === 'string' ? ar.bot_user_id : null,
            commands,
        });
    }
    return out;
}

const optionsOf = (o: { options?: unknown }): Bots.ApplicationCommandOption[] =>
    (Array.isArray(o.options) ? o.options : []).filter((x): x is Bots.ApplicationCommandOption => !!rec(x) && typeof (x as { name?: unknown }).name === 'string' && typeof (x as { type?: unknown }).type === 'number').slice(0, 25);

/** One entry per runnable chat-input command or sub-command. */
export function flattenCommands(apps: PaletteApp[]): CommandEntry[] {
    const out: CommandEntry[] = [];
    for (const app of apps) {
        for (const command of app.commands) {
            if ((command.type ?? 1) !== Bots.ApplicationCommandType.ChatInput) continue;
            const top = optionsOf(command);
            const subs = top.filter((o) => o.type === T.SubCommand || o.type === T.SubCommandGroup);
            if (!subs.length) {
                out.push({ app, command, path: [], fullName: command.name, description: String(command.description ?? ''), options: top });
                continue;
            }
            for (const s of subs) {
                if (s.type === T.SubCommand) {
                    out.push({ app, command, path: [s.name], fullName: `${command.name} ${s.name}`, description: String(s.description ?? ''), options: optionsOf(s) });
                } else {
                    for (const leaf of optionsOf(s).filter((o) => o.type === T.SubCommand)) {
                        out.push({ app, command, path: [s.name, leaf.name], fullName: `${command.name} ${s.name} ${leaf.name}`, description: String(leaf.description ?? ''), options: optionsOf(leaf) });
                    }
                }
            }
        }
    }
    return out;
}

/** What the member typed after `/` (first line only), lower-cased. null = not a command query. */
export function commandQuery(text: string): string | null {
    if (!text.startsWith('/')) return null;
    const line = text.slice(1).split('\n')[0];
    if (line.length > 100) return null;
    return line.toLowerCase();
}

/**
 * Entries matching the query: name prefix first, then word prefix, then substring of name or description; then by app
 * name. Ties keep the server's order. At most `limit`.
 */
export function filterEntries(entries: CommandEntry[], query: string, limit = 25): CommandEntry[] {
    const q = query.trim().replace(/\s+/g, ' ');
    if (!q) return entries.slice(0, limit);
    const scored: { e: CommandEntry; s: number; i: number }[] = [];
    entries.forEach((e, i) => {
        const name = e.fullName.toLowerCase();
        let s = -1;
        if (name.startsWith(q)) s = 0;
        else if (name.split(' ').some((w) => w.startsWith(q))) s = 1;
        else if (name.includes(q)) s = 2;
        else if (e.app.name.toLowerCase().startsWith(q)) s = 3;
        else if (e.description.toLowerCase().includes(q)) s = 4;
        if (s >= 0) scored.push({ e, s, i });
    });
    scored.sort((a, b) => a.s - b.s || a.i - b.i);
    return scored.slice(0, limit).map((x) => x.e);
}

/** A value the member entered: plain text for typed options, an id for pickers. */
export type OptionInput = { raw: string; label?: string };
export type OptionValue = string | number | boolean;
export type OptionCheck = { ok: true; value: OptionValue } | { ok: false; error: string };

export const isPickerOption = (o: Bots.ApplicationCommandOption): boolean =>
    o.type === T.User || o.type === T.Role || o.type === T.Channel || o.type === T.Mentionable;

const ID_RE = /^[0-9a-f-]{36}$/i;

/** Validate one option's input. Messages are member-facing sentences (translated by the caller). */
export function checkOption(o: Bots.ApplicationCommandOption, input: OptionInput): OptionCheck {
    const raw = input.raw;
    if (o.choices?.length) {
        const c = o.choices.find((x) => String(x.value) === raw || x.name === raw);
        if (!c) return { ok: false, error: t('Pick one of the choices.') };
        return { ok: true, value: c.value };
    }
    switch (o.type) {
        case T.String: {
            if (o.min_length != null && raw.length < o.min_length) return { ok: false, error: t('Needs at least {n} characters.', { n: o.min_length }) };
            if (raw.length > Math.min(o.max_length ?? 6000, 6000)) return { ok: false, error: t('Keep it under {n} characters.', { n: Math.min(o.max_length ?? 6000, 6000) + 1 }) };
            return { ok: true, value: raw };
        }
        case T.Integer:
        case T.Number: {
            const v = raw.trim();
            const n = o.type === T.Integer ? (/^-?\d{1,16}$/.test(v) ? Number(v) : NaN) : (/^-?\d+(\.\d+)?$/.test(v) ? Number(v) : NaN);
            if (!Number.isFinite(n) || (o.type === T.Integer && !Number.isSafeInteger(n))) return { ok: false, error: o.type === T.Integer ? t('Enter a whole number.') : t('Enter a number.') };
            if (o.min_value != null && n < o.min_value) return { ok: false, error: t('The smallest allowed is {n}.', { n: o.min_value }) };
            if (o.max_value != null && n > o.max_value) return { ok: false, error: t('The largest allowed is {n}.', { n: o.max_value }) };
            return { ok: true, value: n };
        }
        case T.Boolean: {
            const v = raw.trim().toLowerCase();
            if (v === 'true' || v === 'yes') return { ok: true, value: true };
            if (v === 'false' || v === 'no') return { ok: true, value: false };
            return { ok: false, error: t('Choose True or False.') };
        }
        case T.User:
        case T.Role:
        case T.Channel:
        case T.Mentionable:
            return ID_RE.test(raw) ? { ok: true, value: raw.toLowerCase() } : { ok: false, error: t('Pick from the list.') };
        case T.Attachment:
            return { ok: false, error: t('Files for bots are not supported yet.') };
        default:
            return { ok: false, error: t('This option type is not supported.') };
    }
}

export interface FilledOption { option: Bots.ApplicationCommandOption; value: OptionValue }

/** Every option checked; `errors` by option name, `missing` = required options left empty. */
export function checkAll(entry: CommandEntry, inputs: Record<string, OptionInput | undefined>): { filled: FilledOption[]; errors: Record<string, string>; missing: string[] } {
    const filled: FilledOption[] = [];
    const errors: Record<string, string> = {};
    const missing: string[] = [];
    for (const o of entry.options) {
        const inp = inputs[o.name];
        if (!inp || inp.raw === '') {
            if (o.required) missing.push(o.name);
            continue;
        }
        const r = checkOption(o, inp);
        if (r.ok) filled.push({ option: o, value: r.value });
        else errors[o.name] = r.error;
    }
    return { filled, errors, missing };
}

type DataOption = { name: string; type: number; value?: OptionValue; focused?: boolean; options?: DataOption[] };

/** Wrap leaf options in their sub-command / group, Discord's nesting. */
function nest(entry: CommandEntry, leaves: DataOption[]): DataOption[] {
    if (entry.path.length === 0) return leaves;
    if (entry.path.length === 1) return [{ name: entry.path[0], type: T.SubCommand, options: leaves }];
    return [{ name: entry.path[0], type: T.SubCommandGroup, options: [{ name: entry.path[1], type: T.SubCommand, options: leaves }] }];
}

export interface ResolvedNames {
    users?: Record<string, { id: string; username: string }>;
    roles?: Record<string, { id: string; name: string }>;
    channels?: Record<string, { id: string; name: string; type: number }>;
}

/** The interaction `data` for a command run (type 2). */
export function buildCommandData(entry: CommandEntry, filled: FilledOption[], resolved?: ResolvedNames): Record<string, unknown> {
    const leaves: DataOption[] = filled.map((f) => ({ name: f.option.name, type: f.option.type, value: f.value }));
    const data: Record<string, unknown> = { id: entry.command.id, name: entry.command.name, type: Bots.ApplicationCommandType.ChatInput, options: nest(entry, leaves) };
    if (entry.command.guild_id) data.guild_id = entry.command.guild_id;
    if (resolved && Object.keys(resolved).length) data.resolved = resolved;
    return data;
}

/** The interaction `data` for autocomplete (type 4): every option as typed so far, the focused one marked. */
export function buildAutocompleteData(entry: CommandEntry, inputs: Record<string, OptionInput | undefined>, focused: string): Record<string, unknown> {
    const leaves: DataOption[] = [];
    for (const o of entry.options) {
        const inp = inputs[o.name];
        if (o.name === focused) leaves.push({ name: o.name, type: o.type, value: inp?.raw ?? '', focused: true });
        else if (inp && inp.raw !== '') {
            const r = checkOption(o, inp);
            if (r.ok) leaves.push({ name: o.name, type: o.type, value: r.value });
        }
    }
    return { id: entry.command.id, name: entry.command.name, type: Bots.ApplicationCommandType.ChatInput, options: nest(entry, leaves) };
}

/** Autocomplete choices from an opened reply body (`{choices:[{name,value}]}`), at most 25, defensively. */
export function parseChoices(body: unknown): { name: string; value: string | number }[] {
    const r = rec(body);
    const list = Array.isArray(r?.choices) ? r!.choices : Array.isArray(rec(r?.data)?.choices) ? (rec(r!.data)!.choices as unknown[]) : [];
    const out: { name: string; value: string | number }[] = [];
    for (const c of list.slice(0, 25)) {
        const cr = rec(c);
        if (!cr || typeof cr.name !== 'string' || !cr.name) continue;
        if (typeof cr.value !== 'string' && !(typeof cr.value === 'number' && Number.isFinite(cr.value))) continue;
        out.push({ name: cr.name.slice(0, 100), value: typeof cr.value === 'string' ? cr.value.slice(0, 100) : cr.value });
    }
    return out;
}

/** "used /ticket open" text for the response header. */
export function usedCommandLabel(data: unknown): string | null {
    const d = rec(data);
    if (!d || typeof d.name !== 'string') return null;
    const parts = [d.name];
    let opts = Array.isArray(d.options) ? d.options : [];
    for (let i = 0; i < 2; i++) {
        const sub = opts.map(rec).find((o) => o && (o.type === T.SubCommand || o.type === T.SubCommandGroup));
        if (!sub || typeof sub.name !== 'string') break;
        parts.push(sub.name);
        opts = Array.isArray(sub.options) ? sub.options : [];
    }
    return `/${parts.join(' ')}`;
}

export interface ChannelChoice { id: string; name: string; /** Discord channel type: 0 text, 2 voice / Calls, 4 category. */ type: number }

/** What a channel option offers: the channels the member can see, narrowed to the types the bot asked for. */
export function channelChoices<C extends ChannelChoice>(option: { channel_types?: number[] }, channels: C[]): C[] {
    const types = Array.isArray(option.channel_types) && option.channel_types.length ? new Set<number>(option.channel_types) : null;
    return types ? channels.filter((c) => types.has(c.type)) : channels;
}

export const channelChoiceLabel = (c: ChannelChoice): string => `${c.type === 2 ? '🔊 ' : c.type === 4 ? '▸ ' : '#'}${c.name}`;
