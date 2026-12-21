/**
 * All the LOGIC behind Server Settings -> Rules (moderation Phase 3b-1). The screen (components/server/ServerRulesTab.tsx) is a
 * thin, replaceable layout over this hook: it loads the published set + the rules text + the accept gate, edits a `PresetState`,
 * runs the dry-run "test a message" box against the DRAFT (nothing is published), and publishes with `publishRuleSet`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import type { RuleEvalMode, RuleListDecl, RuleVerdict, RuleDef } from '@cipherline/shared';
import { apiUrl } from '../utils/apiPath';
import {
    SLUR_LIST_ID, buildBody, buildRules, emptyPresetState, presetUnavailableReason, stateFromDocument, suggestedPresetsForLevel, withResponse,
    type ExplicitBlurSetting, type FilterResponse, type PresetId, type PresetState, type PresetTune,
} from '../utils/rules/rulePresets';
import { FAILURE_COPY, publishRuleSet, type PublishFailure } from '../utils/rules/rulesPublish';
import { blockText } from '../utils/rules/rulesCopy';
import { withRuleMode } from '../utils/rules/otherRules';
import {
    bindRulesSession, getRulesEngine, getRulesSession, openRulesRuntime, policyCrypto, publishIoFor,
} from '../utils/rules/rulesRegistry';
import type { RuleTrustedSigner } from '@cipherline/shared';

export interface RulesTextItem { title: string; detail?: string }

export interface EditorChannel { channel_id: string; name: string }
export interface EditorRole { role_id: string; name: string }

export type EditorLoad = 'loading' | 'ready' | 'error';
export type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; version: number } | { kind: 'failed'; code: PublishFailure; message: string };

export interface DryRun {
    mode: RuleEvalMode; outcome: RuleVerdict['outcome']; text: string; reason: string | null; wouldHaveBlocked: number;
    /** UTF-16 [start, end) ranges of the text that matched (empty for whole-message rules). */
    spans: [number, number][];
    /** Names of the filters that fired (block/hide/flag) and of "Test only" filters that would have. */
    fired: string[];
    testFired: string[];
    /** The author's own note the member would see after the engine's sentence, if any. */
    note: string | null;
}

const stableJson = (v: unknown): string => JSON.stringify(v);

export function useRulesEditor(args: { serverId: string; token: string | null; userId: string | null; deviceId: string | null; /** Opened from "Recommended: turn on the slur filter": the draft starts with "Block slurs" on (nothing is saved until Save). */ preselectSlurs?: boolean }) {
    const { serverId, token, userId, deviceId, preselectSlurs } = args;
    const [load, setLoad] = useState<EditorLoad>('loading');
    const [state, setState] = useState<PresetState>(emptyPresetState());
    const [saved, setSaved] = useState<string>(stableJson(emptyPresetState()));
    const [foreign, setForeign] = useState<{ rules: RuleDef[]; lists: RuleListDecl[]; listEntries?: Record<string, string[]> }>({ rules: [], lists: [] });
    const [foreignSaved, setForeignSaved] = useState('[]');
    const [version, setVersion] = useState(0);
    /** Set (to the level's name) when the draft was pre-filled from the protection level because no rules were ever published. */
    const [suggestedFromLevel, setSuggestedFromLevel] = useState<string | null>(null);
    const [unverified, setUnverified] = useState<string | null>(null);
    const [channels, setChannels] = useState<EditorChannel[]>([]);
    const [roles, setRoles] = useState<EditorRole[]>([]);
    const [save, setSave] = useState<SaveState>({ kind: 'idle' });
    const headRef = useRef<{ version: number; hash: string | null }>({ version: 0, hash: null });

    // The rules TEXT + the accept gate live in the Safety settings (server-readable metadata): one extra GET, one PUT.
    const [rulesText, setRulesText] = useState<RulesTextItem[]>([]);
    const [rulesTextSaved, setRulesTextSaved] = useState('[]');
    const [gate, setGate] = useState(false);
    const [gateSaved, setGateSaved] = useState(false);
    const [reaccept, setReaccept] = useState(false);
    const [textSave, setTextSave] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');

    const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token ?? ''}` } }), [token]);

    const reload = useCallback(async () => {
        if (!token || !userId || !deviceId) return;
        bindRulesSession({ token, userId, deviceId });
        setLoad('loading');
        try {
            const rt = await openRulesRuntime(serverId);
            await rt?.refresh(true);
            const doc = rt?.getDocument() ?? null;
            const engine = await getRulesEngine();
            headRef.current = doc ? { version: doc.version, hash: engine.contentHash(doc) } : { version: 0, hash: null };
            setVersion(doc?.version ?? 0);
            setUnverified(rt?.getState().unverified ?? null);
            const custom = rt?.getLists()['custom.words'] ?? null;
            const read = stateFromDocument(doc, custom, rt?.getLists() ?? {});
            const [safety, ch, ro] = await Promise.all([
                axios.get(apiUrl`/servers/${serverId}/safety`, auth),
                axios.get(apiUrl`/servers/${serverId}/channels`, auth).catch(() => ({ data: [] })),
                axios.get(apiUrl`/servers/${serverId}/roles`, auth).catch(() => ({ data: [] })),
            ]);
            // A server that has NEVER published rules opens with what its protection level suggests ("Block slurs" on for Balanced and Strict).
            // Only the draft is seeded: nothing is published until the owner presses Save (a rule set is signed by their own device), and once a
            // rule set exists the level never overrides it.
            const level = (safety.data as { level?: string } | undefined)?.level;
            const suggested: Partial<Record<PresetId, boolean>> = !doc ? suggestedPresetsForLevel(level) : (preselectSlurs && !read.state.enabled.slurs ? { slurs: true } : {});
            const seeded = Object.keys(suggested).length ? { ...read.state, enabled: { ...read.state.enabled, ...suggested } } : read.state;
            setState(seeded);
            setSaved(stableJson(read.state));
            setSuggestedFromLevel(Object.keys(suggested).length > 0 ? (safety.data as { level?: string }).level ?? null : null);
            setForeign({ rules: read.foreignRules, lists: read.foreignLists, listEntries: read.foreignListEntries });
            setForeignSaved(stableJson(read.foreignRules));
            const items = (safety.data?.rules ?? []) as RulesTextItem[];
            setRulesText(items);
            setRulesTextSaved(stableJson(items));
            setGate(!!safety.data?.rules_gate);
            setGateSaved(!!safety.data?.rules_gate);
            setChannels(((ch.data ?? []) as Array<{ channel_id: string; name: string; kind: string }>).filter(c => c.kind === 'text').map(c => ({ channel_id: c.channel_id, name: c.name })));
            setRoles(((ro.data ?? []) as Array<{ role_id: string; name: string; is_everyone?: boolean }>).filter(r => !r.is_everyone).map(r => ({ role_id: r.role_id, name: r.name })));
            setLoad('ready');
        } catch {
            setLoad('error');
        }
    }, [serverId, token, userId, deviceId, auth, preselectSlurs]);

    useEffect(() => { void reload(); }, [reload]);

    // ---------------------------------------------------------------- editing

    const setEnabled = useCallback((p: PresetId, on: boolean) => setState(s => ({ ...s, enabled: { ...s.enabled, [p]: on } })), []);
    const setAdvanced = useCallback((p: PresetId, patch: Partial<NonNullable<PresetState['advanced'][PresetId]>>) =>
        setState(s => ({ ...s, advanced: { ...s.advanced, [p]: { ...s.advanced[p], ...patch } } })), []);
    const setResponse = useCallback((p: PresetId, r: FilterResponse) => setState(s => withResponse(s, p, r)), []);
    const setTune = useCallback((p: PresetId, patch: Partial<PresetTune>) =>
        setState(s => ({ ...s, advanced: { ...s.advanced, [p]: { ...s.advanced[p], tune: { ...s.advanced[p]?.tune, ...patch } } } })), []);
    /** "Blur explicit images for everyone": on/off and (behind the chevron) which channels. Turning it off keeps the channel choice for next time. */
    const setExplicitBlur = useCallback((patch: Partial<ExplicitBlurSetting>) =>
        setState(s => ({ ...s, explicitBlur: { ...(s.explicitBlur ?? { on: false }), ...patch } })), []);
    const setCustomWords = useCallback((customWords: string[]) => setState(s => ({ ...s, customWords })), []);
    const setCustomListName = useCallback((customListName: string) => setState(s => ({ ...s, customListName })), []);

    /** Rules that are not presets (template rules, Discord imports): shown under "Other rules", can be paused or removed. Lists they use are kept as-is. */
    const removeOtherRule = useCallback((id: string) => setForeign(f => ({ ...f, rules: f.rules.filter(r => r.id !== id) })), []);
    const setOtherRuleTestOnly = useCallback((id: string, testOnly: boolean) => setForeign(f => ({ ...f, rules: withRuleMode(f.rules, id, testOnly) })), []);

    const dirty = stableJson(state) !== saved || stableJson(foreign.rules) !== foreignSaved;
    const unavailable = useCallback((p: PresetId) => presetUnavailableReason(p, state), [state]);

    // ---------------------------------------------------------------- publish

    /** Publish the filters + lists. Resolves true only when the new set was accepted (the unsaved-changes prompt's Save relies on it). */
    const publish = useCallback(async (): Promise<boolean> => {
        if (!userId || !deviceId) return false;
        setSave({ kind: 'saving' });
        let rt: Awaited<ReturnType<typeof openRulesRuntime>> | undefined;
        try {
            rt = await openRulesRuntime(serverId);
            await rt?.refresh(true); // the head we chain onto is the server's CURRENT one
            const engine = await getRulesEngine();
            const doc = rt?.getDocument() ?? null;
            const head = doc ? { version: doc.version, hash: engine.contentHash(doc) } : { version: 0, hash: null as string | null };
            let signers: RuleTrustedSigner[] = [];
            try { signers = (await axios.get(apiUrl`/servers/${serverId}/ruleset/signers`, auth)).data?.signers ?? []; } catch { /* the key check is skipped; the server and every verifier still check */ }
            const res = await publishRuleSet({
                engine, io: publishIoFor(serverId), crypto: policyCrypto, serverId, signer: { user_id: userId, device_id: deviceId },
                head, built: buildRules(state, foreign), signers, now: () => Math.floor(Date.now() / 1000),
            });
            if (res.ok) {
                setSave({ kind: 'saved', version: res.version });
                await reload();
                return true;
            }
            setSave({ kind: 'failed', code: res.code, message: res.message });
            if (res.code === 'conflict') await rt?.refresh(true); // keep the user's edits; the next save chains onto the new head
            return false;
        } catch {
            // Runtime / engine failure before or around the publish: say so instead of leaving "Saving…" on screen.
            setSave({ kind: 'failed', code: 'error', message: FAILURE_COPY.error });
            return false;
        }
    }, [serverId, userId, deviceId, auth, state, foreign, reload]);

    // ---------------------------------------------------------------- rules text + gate

    const rulesTextDirty = stableJson(rulesText) !== rulesTextSaved || gate !== gateSaved || reaccept;
    /** Save the rules text + accept gate. Resolves true only when the server took it. */
    const saveRulesText = useCallback(async (): Promise<boolean> => {
        setTextSave('saving');
        try {
            await axios.put(apiUrl`/servers/${serverId}/safety`, {
                rules: rulesText.filter(r => r.title.trim()).map(r => ({ title: r.title.trim(), ...(r.detail?.trim() ? { detail: r.detail.trim() } : {}) })),
                rules_gate: gate, ...(reaccept ? { rules_reaccept: true } : {}),
            }, auth);
            setRulesTextSaved(stableJson(rulesText)); setGateSaved(gate); setReaccept(false); setTextSave('saved');
            return true;
        } catch { setTextSave('failed'); return false; }
    }, [serverId, rulesText, gate, reaccept, auth]);

    // ---------------------------------------------------------------- dry run ("test a message") against the DRAFT

    const dryRun = useCallback(async (text: string, channelId: string, fileNames: string[] = []): Promise<DryRun[]> => {
        const engine = await getRulesEngine();
        const built = buildRules(state, foreign);
        const words = built.customList ?? [];
        const lists: Record<string, string[]> = {};
        for (const l of built.lists) {
            if (l.source === 'inline') lists[l.id] = l.entries ?? [];
            else if (l.id === 'custom.words') lists[l.id] = words;
            else if (l.id === SLUR_LIST_ID) lists[l.id] = built.slurList ?? [];
            else if (built.extraClientLists?.[l.id]) lists[l.id] = built.extraClientLists[l.id];
        }
        const declared = built.lists.map(l => (l.source === 'client_part' ? { ...l, content_hash: engine.listHash(lists[l.id] ?? []) } : l));
        const body = buildBody({ serverId, version: 1, prevHash: null, signer: { user_id: userId ?? '', device_id: deviceId ?? '' }, createdAt: Math.floor(Date.now() / 1000), built: { ...built, lists: declared } });
        const set = engine.loadUnverified(body, lists); // the draft is authored right here: nothing from the network
        try {
            const out: DryRun[] = [];
            for (const mode of ['pre_send', 'on_receipt'] as const) {
                const attachments = fileNames.map(name => ({ name, mime: '', size: 0 }));
                const v = set.evaluate({ channel_id: channelId, now: Math.floor(Date.now() / 1000) }, { text, attachments }, mode);
                const nameOf = (id: string) => built.rules.find(r => r.id === id)?.name ?? id;
                out.push({
                    mode, outcome: v.outcome, text, reason: v.reason ? blockText(v) : null, wouldHaveBlocked: v.test_hits.length,
                    spans: v.hits.flatMap(h => h.spans), fired: [...new Set(v.hits.map(h => nameOf(h.rule_id)))],
                    testFired: [...new Set(v.test_hits.map(h => nameOf(h.rule_id)))], note: v.reason?.explanation ?? null,
                });
            }
            return out;
        } finally { set.dispose(); }
    }, [state, foreign, serverId, userId, deviceId]);

    return {
        load, reload, state, dirty, version, suggestedFromLevel, unverified, channels, roles, unavailable,
        otherRules: foreign.rules, removeOtherRule, setOtherRuleTestOnly,
        setEnabled, setAdvanced, setResponse, setTune, setExplicitBlur, setCustomWords, setCustomListName,
        save, publish,
        rulesText, setRulesText, gate, setGate, reaccept, setReaccept, rulesTextDirty, saveRulesText, textSave,
        dryRun, session: getRulesSession,
    };
}
