import { useState, type ReactNode } from 'react';
import { ClSegment } from '../cl';
import { useAuth } from '../../contexts/AuthContext';
import { useRulesEditor } from '../../hooks/useRulesEditor';
import { useUnsavedReport } from '../../hooks/useUnsavedChangesGuard';
import { PRESET_IDS, responseOf } from '../../utils/rules/rulePresets';
import { KitNote, PageHeader } from './kit/ModKit';
import { handOffCardDraft } from './community/messages/cardHandoff';
import { rulesCardDraft } from './rules/rulesCard';
import { FiltersPanel } from './rules/FiltersPanel';
import { AutomodCard } from './rules/AutomodCard';
import { ListsPanel } from './rules/ListsPanel';
import { RulesTextPanel } from './rules/RulesTextPanel';
import { TestPanel } from './rules/TestPanel';
import { ModCopyRulesNote } from './rules/ModCopyRulesNote';
import '../../styles/mod-safety.css';
import '../../styles/mod-rules.css';

type RulesPage = 'rules' | 'filters' | 'lists' | 'test';

/**
 * Server Settings -> Rules & filters (SPEC 5.4). LAYOUT ONLY: all state and every decision is in `useRulesEditor` (hooks/useRulesEditor.ts)
 * and the pure modules under utils/rules/. Four pages in one segmented control: Server rules (the text members read), Filters (what the
 * devices enforce), Word & link lists, and Test a message. Filters and lists share one Save (they publish one signed rule set).
 *
 * Everyday path: pick what happens on the filters you want and press Save. Numbers, scope, roles and the member note sit behind each
 * row's chevron.
 */
export function ServerRulesTab({ server, token, userId, preselectSlurs, headerActions, onOpenMessages }: {
    server: { server_id: string; name?: string; owner_user_id?: string | null };
    token: string | null;
    userId: string | null;
    /** Opened from "Recommended: turn on the slur filter": the draft starts with "Block slurs" on, unsaved. */
    preselectSlurs?: boolean;
    /** The page header's right side (the help button). */
    headerActions?: ReactNode;
    /** Opens Automations -> Messages; with it, the rules page offers "Post the rules as a card" (a styled, pinnable info card). */
    onOpenMessages?: () => void;
}) {
    const { deviceId } = useAuth();
    const ed = useRulesEditor({ serverId: server.server_id, token, userId, deviceId, preselectSlurs });
    const [page, setPage] = useState<RulesPage>('rules');
    // Unsaved rules text or filters make Server Settings ask before closing or switching tabs. The prompt's Save saves whichever halves are
    // dirty (the rules text first, then the signed filter set) and resolves true only when every one of them was accepted; a failure
    // keeps the person here with the on-screen error, and a half that did save stays saved.
    const saveFromPrompt = async (): Promise<boolean> => {
        if (ed.rulesTextDirty && !(await ed.saveRulesText())) return false;
        if (ed.dirty && !(await ed.publish())) return false;
        return true;
    };
    useUnsavedReport(ed.load === 'ready' && (ed.dirty || ed.rulesTextDirty), { label: ed.dirty && ed.rulesTextDirty ? 'Rules and filters' : ed.dirty ? 'Filters' : 'Rules', save: saveFromPrompt });

    const header = <PageHeader title="Rules & filters" subtitle="The rules members read, and the filters their apps run before anything is sent." actions={headerActions} />;
    if (ed.load === 'loading') {
        return (
            <div className="mr-root" role="status" aria-live="polite" aria-label="Loading rules">
                {header}
                <div className="mr-skel" /><div className="mr-skel" /><div className="mr-skel" />
                <span className="mr-sr">Loading rules&hellip;</span>
            </div>
        );
    }
    if (ed.load === 'error') {
        return (
            <div className="mr-root">
                {header}
                <KitNote tone="caution" action={<button type="button" className="ms-btn is-sm" onClick={() => void ed.reload()}>Try again</button>}>
                    Couldn&rsquo;t load this server&rsquo;s rules.
                </KitNote>
            </div>
        );
    }

    const saving = ed.save.kind === 'saving';
    const dot = (on: boolean) => (on ? <span className="mr-dot" role="img" aria-label="Unsaved changes" /> : null);
    const anyOn = PRESET_IDS.some(p => responseOf(ed.state, p) !== 'off');
    const anyTest = PRESET_IDS.some(p => responseOf(ed.state, p) === 'test');
    const saveBar = (
        <div className="mr-savebar is-sticky">
            <button type="button" className="ms-btn is-primary" disabled={!ed.dirty || saving} onClick={() => void ed.publish()}>{saving ? 'Saving…' : 'Save'}</button>
            <span role="status" aria-live="polite" className={`mr-status${ed.save.kind === 'failed' ? ' is-warn' : ''}`}>
                {ed.save.kind === 'saved' ? 'Saved. Everyone gets it in a few seconds.' : ed.save.kind === 'failed' ? ed.save.message : ed.dirty ? 'You have unsaved changes.' : ''}
            </span>
        </div>
    );

    return (
        <div className="mr-root" data-testid="rules-root">
            {header}
            {ed.unverified && (
                <KitNote tone="caution">Couldn&rsquo;t verify the latest rules, so this device is still using the last ones it trusted.</KitNote>
            )}
            <ModCopyRulesNote serverId={server.server_id} token={token} />
            <div className="mr-tabs">
                <ClSegment<RulesPage>
                    value={page} onChange={setPage}
                    options={[
                        { value: 'rules', label: <>Server rules{dot(ed.rulesTextDirty)}</> },
                        { value: 'filters', label: <>Filters{dot(ed.dirty)}</> },
                        { value: 'lists', label: 'Word & link lists' },
                        { value: 'test', label: 'Test a message' },
                    ]}
                />
                {ed.version > 0 && <span className="mr-muted">Version {ed.version}</span>}
            </div>

            {page === 'rules' && (
                <RulesTextPanel
                    items={ed.rulesText} onChange={ed.setRulesText} gate={ed.gate} onGate={ed.setGate} reaccept={ed.reaccept} onReaccept={ed.setReaccept}
                    dirty={ed.rulesTextDirty} saving={ed.textSave === 'saving'} status={ed.textSave} onSave={() => void ed.saveRulesText()}
                    onPostAsCard={onOpenMessages ? () => { handOffCardDraft(server.server_id, rulesCardDraft(ed.rulesText, server.name)); onOpenMessages(); } : undefined}
                />
            )}
            {page === 'filters' && (
                <>
                    {ed.suggestedFromLevel && ed.dirty && ed.state.enabled.slurs && (
                        <KitNote><span data-testid="slurs-suggested">Your {ed.suggestedFromLevel.charAt(0).toUpperCase() + ed.suggestedFromLevel.slice(1)} protection level suggests “Block slurs”, so it is switched on below. Nothing changes until you press Save. You can switch it off or change what it does.</span></KitNote>
                    )}
                    {anyTest && <KitNote>Filters set to “Test only” never act. Use Test a message to see what they would have caught, then switch them to Block.</KitNote>}
                    <FiltersPanel
                        state={ed.state} channels={ed.channels} roles={ed.roles} unavailable={ed.unavailable} disabled={saving}
                        onResponse={ed.setResponse} onAdvanced={ed.setAdvanced} onTune={ed.setTune} onExplicitBlur={ed.setExplicitBlur}
                        onGoWords={() => setPage('lists')} onGoTest={() => setPage('test')}
                    />
                    {saveBar}
                    <AutomodCard serverId={server.server_id} token={token} isOwner={!!userId && server.owner_user_id === userId} />
                </>
            )}
            {page === 'lists' && (
                <>
                    <ListsPanel
                        state={ed.state} onWords={ed.setCustomWords} onListName={ed.setCustomListName} disabled={saving}
                        why={ed.unavailable('custom_words')} onTurnOn={() => ed.setResponse('custom_words', 'block')} onGoFilters={() => setPage('filters')}
                    />
                    {saveBar}
                </>
            )}
            {page === 'test' && <TestPanel channels={ed.channels} run={ed.dryRun} anyOn={anyOn} />}
        </div>
    );
}
