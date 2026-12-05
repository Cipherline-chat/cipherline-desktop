// Versioning and migration hooks (plan 4.6). `schema` names the MAJOR version. Within v1 fields are only ever added, each behind a feature tag.
// A reader that meets a MAJOR it does not know says "needs a newer Cipherline" (fail closed); a reader that meets an OLDER major upgrades it
// through the chain below (`v1 -> v2`, `v2 -> v3`, ...), and every past version keeps a vector file proving its migration. Exporters always
// write the current version.

export const CURRENT_BLUEPRINT_MAJOR = 1;

/** A pure function from major N to N+1. Never mutates its input. Empty today: v1 is the first version. */
export type BlueprintMigration = (doc: Record<string, unknown>) => Record<string, unknown>;
export const BLUEPRINT_MIGRATIONS: Record<number, BlueprintMigration> = {
    // 1: (doc) => ({ ...doc, schema: 'cipherline.blueprint/v2', ... }),   <- the shape of the first hook, when v2 exists
};

export type MigrateResult =
    | { ok: true; doc: Record<string, unknown>; from: number; steps: number }
    | { ok: false; code: 'INVALID_SCHEMA' | 'NEEDS_NEWER_APP' | 'MISSING_MIGRATION'; message: string };

export const blueprintMajor = (schema: unknown): number | null => {
    const m = typeof schema === 'string' ? /^cipherline\.blueprint\/v(\d+)$/.exec(schema) : null;
    return m ? Number(m[1]) : null;
};

/** Upgrade `doc` to the current major. A document already current is returned as is (same object). */
export function migrateBlueprint(doc: unknown, migrations: Record<number, BlueprintMigration> = BLUEPRINT_MIGRATIONS, current: number = CURRENT_BLUEPRINT_MAJOR): MigrateResult {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, code: 'INVALID_SCHEMA', message: 'This is not a Cipherline setup file.' };
    const major = blueprintMajor((doc as Record<string, unknown>).schema);
    if (major === null || major < 1) return { ok: false, code: 'INVALID_SCHEMA', message: 'This is not a Cipherline setup file.' };
    if (major > current) return { ok: false, code: 'NEEDS_NEWER_APP', message: 'This setup was made by a newer Cipherline. Update the app to use it.' };
    let cur = doc as Record<string, unknown>;
    let steps = 0;
    for (let v = major; v < current; v++) {
        const step = migrations[v];
        if (!step) return { ok: false, code: 'MISSING_MIGRATION', message: `No migration from v${v} to v${v + 1}.` };
        cur = step(cur);
        steps++;
    }
    return { ok: true, doc: cur, from: major, steps };
}
