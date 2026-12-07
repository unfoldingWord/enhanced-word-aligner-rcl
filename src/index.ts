
// Export components
import { EnhancedWordAligner } from './components/EnhancedWordAligner';
import { useAlignmentSuggestions } from './hooks/useAlignmentSuggestions'
import * as TrainingState from './hooks/TrainingStateProvider';
import * as TranslationMemoryUtils from './utils/translationMemory'
import { EnhancedWordAlignerPane } from './components/EnhancedWordAlignerPane'
import * as Localization  from "./utils/localization";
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
    TrainingState,
    TranslationMemoryUtils,
    useAlignmentSuggestions,
    UsfmFileConversionHelpers,
    usfmHelpers
}
