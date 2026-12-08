/**
 * The "Make a suggestion" draft, kept in memory only (never written to disk)
 * so closing the dialog by accident does not lose what was typed. Cleared on a
 * successful send and on sign-out (page reload).
 */
import type { SuggestionCategory } from '../../utils/suggestions';

export interface SuggestionDraft { category: SuggestionCategory | null; title: string; details: string; contactOk: boolean }
export const EMPTY_DRAFT: SuggestionDraft = { category: null, title: '', details: '', contactOk: false };

let saved: SuggestionDraft = EMPTY_DRAFT;
export const getSuggestionDraft = (): SuggestionDraft => saved;
export const setSuggestionDraft = (d: SuggestionDraft): void => { saved = d; };
export const resetSuggestionDraft = (): void => { saved = EMPTY_DRAFT; };
