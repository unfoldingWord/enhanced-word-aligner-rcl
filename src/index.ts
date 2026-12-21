
// Export components
import { EnhancedWordAligner } from './components/EnhancedWordAligner';
import { useAlignmentSuggestions } from './hooks/useAlignmentSuggestions'
import * as TrainingState from './hooks/TrainingStateProvider';
import * as TranslationMemoryUtils from './utils/translationMemory'
import { EnhancedWordAlignerPane } from './components/EnhancedWordAlignerPane'
import * as Localization  from "./utils/localization";
import {
    normalizeTarget,
    stem,
    sourceKeys,
    joinKey,
    LookupSuggester,
} from './suggester/LookupSuggester';
import { toVerseTokens, toAlignedVerse, fromAlignerVerse } from './suggester/fromTrainingData';
import { LOOKUP_STORE_VERSION } from './suggester/lookupStore';
import { getLookupGroupName, loadSavedLookupCounts } from './suggester/savedCounts';
export type { TSourceToken, TTargetToken, TAlignedVerse, TIndexAlignment } from './suggester/types';
export type { TSavedLookupCounts } from './suggester/savedCounts';

/**
 * the suggester's GL normalization, token helpers and read-only access to the saved alignment counts,
 * for host apps that use the alignment history in other ways
 */
const Suggester = {
    fromAlignerVerse,
    getLookupGroupName,
    joinKey,
    loadSavedLookupCounts,
    LOOKUP_STORE_VERSION,
    LookupSuggester,
    normalizeTarget,
    sourceKeys,
    stem,
    toAlignedVerse,
    toVerseTokens,
};
import {
    AlignmentHelpers,
    bibleHelpers,
    SuggestingWordAligner,
    UsfmFileConversionHelpers,
    usfmHelpers
} from 'word-aligner-rcl'

// kept under its old name for host apps that call AlignmentTrainerUtils.makeTranslationMemory
const AlignmentTrainerUtils = TranslationMemoryUtils;

export {
    AlignmentHelpers,
    AlignmentTrainerUtils,
    bibleHelpers,
    EnhancedWordAligner,
    EnhancedWordAlignerPane,
    Localization,
    SuggestingWordAligner,
    Suggester,
    TrainingState,
    TranslationMemoryUtils,
    useAlignmentSuggestions,
    UsfmFileConversionHelpers,
    usfmHelpers
}
