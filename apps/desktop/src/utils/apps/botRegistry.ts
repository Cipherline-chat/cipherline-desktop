/**
 * Which account ids are bots, as told by server answers (`bot: { application_id, name }` on a friend row or a
 * profile). Kept free of imports: the friends and profile caches that feed it load very early.
 */
export interface BotRef { appId: string; name: string }

const known = new Map<string, BotRef>();

export function noteBot(userId: unknown, bot: unknown): void {
    const b = bot as { application_id?: unknown; name?: unknown } | null | undefined;
    if (typeof userId !== 'string' || typeof b?.application_id !== 'string' || !b.application_id) return;
    known.set(userId.toLowerCase(), { appId: b.application_id.toLowerCase(), name: typeof b.name === 'string' ? b.name : '' });
}

export const notedBot = (userId: string): BotRef | null => known.get(userId.toLowerCase()) ?? null;
export const forgetNotedBots = (): void => known.clear();
