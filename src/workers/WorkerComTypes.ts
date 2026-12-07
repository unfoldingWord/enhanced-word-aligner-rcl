import { TSourceTargetAlignment, TWord } from 'word-aligner-rcl';
import {ContextId} from '@/common/classes';
import {AbstractWordMapWrapper, MorphJLBoostWordMap} from 'uw-wordmapbooster';
import {TUseAlignmentSuggestionsProps} from "@/hooks/useAlignmentSuggestions";

export interface TVerseCounts {
    alignmentCompletedVerseCount: number;
    alignmentVerseCount: number;
    percentAligned: number;
    sourceVerseCount: number;
    targetVerseCount: number;
}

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
    config?: TAlignmentSuggestionsConfig;
    contextId?: ContextId;
    currentBookVerseCounts?: TVerseCounts;
    currentSha?: string;
    maxComplexity?: number;
    sourceLanguageId?: string;
    targetLanguageId?: string;
}

export interface TTestingWorkerData{
    data: TTrainingAndTestingData;
    serializedModel: {[key: string]: any};
}

export type TAlignmentMemoryVerseCounts = {
    untrained: TAlignmentVerseCounts | null;
    trained: TAlignmentVerseCounts | null;
};

export interface TBookVerseCounts {
    [bookId: string]: TVerseCounts;
}

export interface TTrainedWordAlignerModelResults {
    config: TAlignmentSuggestionsConfig;
    contextId: ContextId;
    currentBookVerseCounts: TVerseCounts;
    currentSha?: string;
    maxComplexity: number;
    percentBookAligned: number;
    sourceLanguageId: string;
    targetLanguageId: string;
    trimmedVerses: number;
    wordAlignerModel: MorphJLBoostWordMap;
    wordMapOptions?: object;
    trainingInfo: {
        alignmentMemoryVerseCounts: TAlignmentMemoryVerseCounts
    }
}

export interface TCurrentSettings {
    config: TAlignmentSuggestionsConfig;
    contextId: ContextId;
    settingsKey: string;
}

export interface TAlignmentTrainingWorkerData {
    contextId: ContextId;
    minuteCounter?: number;
    minuteTimer?: NodeJS.Timeout;
    trainingProgress: number;
    worker: Worker|null;
    workerTimeout?: NodeJS.Timeout|null;
}

/**
 * More specific type if you want to define known properties
 * Based on typical word alignment model serialization
 */
export interface TWordAlignerModelData {
    modelType?: string;
    trainingData?: any;
    parameters?: {
        targetNgramLength?: number;
        warnings?: boolean;
        forceOccurrenceOrder?: boolean;
        train_steps?: number;
        [key: string]: any;
    };
    alignmentMappings?: any;
    vocabulary?: any;
    [key: string]: any; // Allow for additional properties
}

export interface TTrainedWordAlignerModelWorkerResults {
    contextId: ContextId;
    maxComplexity: number;
    message: string;
    sourceLanguageId: string;
    targetLanguageId: string;
    trainedModel: TWordAlignerModelData;
    trimmedVerses: number;
    type: string;
    modelInfo?: {
        trainedOn: {[key: string]: { bookId: string, verseCount: number } };
    }
}

export interface TWordAlignmentTestScore{
    num_manual_mappings: number;
    num_suggested_mappings: number;
    num_correct_mappings: number;
    ratio_correct: number;
}

export interface TWordAlignmentTestResults{
    testResults: {[reference: string]: TWordAlignmentTestScore };
    average_ratio_correct: number;
}

export interface TAlignmentSuggestionsConfig {
    disableSuggestions?: boolean; // set true to disable alignment suggestions
    doAutoLoadCachedTraining?: boolean; // set true to auto load previous cached training for book
    doAutoTraining?: boolean; // set true to enable auto training of alignment suggestions
    doAutoUpdateTranslationMemory?: boolean; // set true to automatically update the translation memory when content changes
    engine?: 'wordmap' | 'lookup'; // suggestion engine: 'wordmap' (default, trained in a web worker) or 'lookup' (count table built from alignment history, no worker). Read from the config passed to the hook, not from saved settings
    lookupOptions?: object; // overrides for LookupSuggester options (see DEFAULT_LOOKUP_OPTIONS) when engine is 'lookup'
    cooccurrence?: boolean | object; // when engine is 'lookup': suggest for words without alignment history from how often they occur in the same verses of the current book (default true); an object overrides CooccurrenceIndex options (see DEFAULT_COOCCURRENCE_OPTIONS)
    keepAllAlignmentMemory?: boolean; // EXPERIMENTAL FEATURE - if true, then alignment data not used for training will be added back into wordMap after training.  This should improve alignment vocabulary, but may negatively impact accuracy in the case of fully aligned books.
    keepAllAlignmentMinThreshold?: number; // EXPERIMENTAL FEATURE - if threshold percentage is set (such as value 60), then alignment data not used for training will be added back into wordMap after training, but only if the percentage of book alignment is less than this threshold.  This should improve alignment vocabulary for books not completely aligned
    lowMemoryWarning?: boolean; // if true, then low memory warning is enabled
    maxComplexity?: number; // to tweak the complexity limit for training
    maxComplexityTranslationMemory?: number; // to limit the complexity limit for loading translation memory
    minTrainingVerseRatio?: number; // if trainOnlyOnCurrentBook, then this is protection for the case that the book is not completely aligned.  If a ratio such as 1.0 is set, then training will use the minimum number of verses for training.  This minimum is calculated by multiplying the number of verses in the book by this ratio
    sourceNgramLength?: number; // wordMAP setting - maximum number of target words used for alignment memory default is 3
    sourceNgramMaxLength?: number; // wordMAP setting - maximum adjustable value
    sourceNgramMinLength?: number; // wordMAP setting - minimum adjustable value
    targetNgramLength?: number; // wordMAP setting - maximum number of target words used for alignment memory default is 5
    targetNgramMaxLength?: number; // wordMAP setting - maximum adjustable value
    targetNgramMinLength?: number; // wordMAP setting - minimum adjustable value
    train_steps: number; // Model Training setting - number passes at tweaking wordMap tunings, default is 1000
    trainOnlyOnCurrentBook?: boolean; // if true, then training is sped up for small books by just training on alignment memory data for current book
}

export interface TAlignmentVerseCounts {
    booksCount: { [key: string]: number };
    chaptersCount: { [key: string]: number };
}

export interface TAlignmentCompletedInfo {
    contextId: ContextId;
    currentSha?: string;
    maxComplexity: number;
    modelKey: string;
    model: AbstractWordMapWrapper | null;
    sourceLanguageId: string;
    targetLanguageId: string;
    trainingInfo?: {
        alignmentMemoryVerseCounts: TAlignmentMemoryVerseCounts
    };
}

export interface TAlignmentMetaData {
    contextId: ContextId;
    config: TAlignmentSuggestionsConfig;
    currentBookAlignmentInfo?: TAlignmentCompletedInfo;
    globalAlignmentBookVerseCounts?: TBookVerseCounts;
    message: string;
}

