/* eslint-disable -- visual harness, not shipped. Stands in for utils/discordImport/moderationIo (the device signs the filters): always succeeds. */
export function deviceModerationDeps() {
    return {
        preflight: async () => [],
        publishRules: async () => ({ ok: true as const }),
        putSafety: async () => ({ ok: true as const }),
    };
}
