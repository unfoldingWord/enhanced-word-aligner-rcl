import { TSourceTargetAlignment, TWord } from 'word-aligner-rcl';
import { ContextId } from '@/common/classes';

export interface TVerseCounts {
    alignmentCompletedVerseCount: number;
    alignmentVerseCount: number;
    percentAligned: number;
    sourceVerseCount: number;
    targetVerseCount: number;
}

/** aligned verses (and optionally the corpus) read from the parsed books */
export interface TTrainingAndTestingData {
    alignments: {
        [key: string]: {
            targetVerse: TWord[];
            sourceVerse: TWord[];
            alignments: TSourceTargetAlignment[];
        }
    };
    corpus: {
        [key: string]: {
            sourceTokens: TWord[];
            targetTokens: TWord[];
        }
    };
}

export interface TBookVerseCounts {
    [bookId: string]: TVerseCounts;
}

export interface TCurrentSettings {
    config: TAlignmentSuggestionsConfig;
    contextId: ContextId;
    settingsKey: string;
}

export interface TWordAlignmentTestScore {
    num_manual_mappings: number;
    num_suggested_mappings: number;
    num_correct_mappings: number;
    ratio_correct: number;
}

export interface TWordAlignmentTestResults {
    testResults: { [reference: string]: TWordAlignmentTestScore };
    average_ratio_correct: number;
}

/**
 * Settings for alignment suggestions. disableSuggestions and lookupOptions can be changed in the
 * settings dialog and are saved per Bible and testament; meaningBasedTranslation is saved per Bible
 * (both testaments); the rest come only from the host app.
 */
export interface TAlignmentSuggestionsConfig {
    disableSuggestions?: boolean; // set true to disable alignment suggestions
    doAutoLoadCachedTraining?: boolean; // load the saved counts and translation memory when the aligner is shown (default true)
    doAutoTraining?: boolean; // when the current book changes, refresh suggestions (default false). With the count tables this does the same as doAutoLoadCachedTraining
    lookupOptions?: object; // overrides for LookupSuggester options (see DEFAULT_LOOKUP_OPTIONS)
    meaningBasedTranslation?: boolean; // the Bible is a meaning-based translation such as UST: suggest with MEANING_BASED_LOOKUP_OPTIONS (default false)
    cooccurrence?: boolean | object; // suggest for words without alignment history from how often they occur in the same verses of the current book (default true); an object overrides CooccurrenceIndex options (see DEFAULT_COOCCURRENCE_OPTIONS)
}

/** what the settings dialog shows */
export interface TAlignmentMetaData {
    contextId: ContextId;
    config: TAlignmentSuggestionsConfig;
    /** aligned verse count per book whose counts the suggestions use */
    suggestionBookVerseCounts: { [bookId: string]: number } | null;
    /** verse and alignment counts per book of the current group */
    globalAlignmentBookVerseCounts: TBookVerseCounts | null;
    message: string;
}
