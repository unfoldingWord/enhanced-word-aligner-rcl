/**
 * EnhancedWordAligner Component
 * =============================
 *
 * A React component that adds word alignment suggestions to the word aligner for Bible
 * translation projects, with a user-friendly interface for manual corrections.
 *
 * It uses EnhancedWordAlignerPane for the UI and useAlignmentSuggestions for the suggestions.
 *
 * @description
 * The EnhancedWordAligner component expands the capabilities of the WordAligner component.
 * It adds UI for word alignment suggestions and for suggestions while doing manual alignments.
 * Suggestions are learned from previously aligned verses: count tables of which target words
 * each source word was aligned to, with a co-occurrence fallback for words never aligned before.
 *
 * The component orchestrates several key processes:
 * 1. Loading translation memory (source and target text pairs) for alignment suggestions
 * 2. Generating alignment suggestions from the saved counts
 * 3. Providing a user interface for suggesting, reviewing, and manually correcting alignments
 *
 * Key features:
 * - Word alignment suggestions learned from the project's own alignments
 * - Counts saved per book in IndexedDB, and updated only when a book changes
 * - Support for both New Testament (Greek) and Old Testament (Hebrew) source texts
 *
 * @see {@link EnhancedWordAligner.md} for example usage
 * @see {@link EnhancedWordAlignerPane} for the presentation layer
 * @see {@link useAlignmentSuggestions} for the suggestion logic
 * @see {@link TrainingStateProvider} for the training state management
 *
 * @dependencies
 * - React 16.8+ (uses hooks)
 * - word-aligner-rcl (base word alignment functionality)
 * - IndexedDB (browser support required for saving counts)
 */

import React, {useEffect} from 'react'
import {
    ContextId,
    SourceWord,
    TAlignment,
    TargetWordBank,
    TTranslationMemoryType,
} from '@/common/classes';

import {TBookShaState, TUseAlignmentSuggestionsReturn} from '@/hooks/useAlignmentSuggestions';
import {TAlignmentSuggestionsConfig} from '@/common/types';
import {useTrainingStateContext} from '@/hooks/TrainingStateProvider';
import { EnhancedWordAlignerPane } from "./EnhancedWordAlignerPane";

/**
 * Props for the EnhancedWordAligner component
 * 
 * @interface EnhancedWordAlignerProps
 */
interface EnhancedWordAlignerProps {
    /** 
     * Translation memory data to be loaded into the alignment engine.
     * Contains source and target USFM content for training alignment models.
     */
    addTranslationMemory?: TTranslationMemoryType;

    /** 
     * State and actions from the useAlignmentSuggestions hook.
     * Provides access to alignment training, suggestion generation, and model management.
     */
    alignmentSuggestionsManage: TUseAlignmentSuggestionsReturn;

    /** 
     * Flag to cancel any ongoing alignment training process.
     * When set to true, the component calls stopTraining.
     */
    cancelTraining?: boolean;

    /** 
     * Configuration settings for the alignment suggestions engine.
     * Controls parameters like n-gram length, training steps, and memory settings.
     */
    config?: TAlignmentSuggestionsConfig;
    
    /** 
     * Current context identifier with bible, book, chapter, and verse reference.
     * Used to determine the scope for alignment operations.
     */
    contextId: ContextId;

    /** 
     * Flag to initiate alignment training.
     * When set to true, the component will start the training process.
     */
    doTraining: boolean;

    /** 
     * Controls whether suggestion buttons are enabled in the UI.
     * Default is true; when false, suggestion functionality is hidden.
     */
    hasRenderedSuggestions?: boolean;

    /** 
     * Cache of lexicon entries for quick reference.
     * Improves performance by avoiding repeated lexicon lookups.
     */
    lexiconCache?: Record<string, any>;

    /** 
     * Function to load lexicon entry for a source word.
     * Fetches lexical data when users interact with source text words.
     */
    loadLexiconEntry: (lexiconId: string, entryId: string) => void;

    /** 
     * Callback for alignment changes.
     * Notifies parent components when users modify alignments.
     */
    onChange?: (details: {
        type: 'MERGE_ALIGNMENT_CARDS' | 'CREATE_NEW_ALIGNMENT_CARD' | 'UNALIGN_TARGET_WORD' | 'ALIGN_TARGET_WORD' | 'ALIGN_SOURCE_WORD';
        source: 'TARGET_WORD_BANK' | 'GRID';
        destination: 'TARGET_WORD_BANK' | 'GRID';
        verseAlignments: TAlignment[];
        targetWords: TargetWordBank[];
        contextId: ContextId;
    }) => void;

    /** 
     * When true, only suggestion buttons are shown (the clear-all button is removed).
     * Used to simplify the UI in certain contexts.
     */
    suggestionsOnly?: boolean;

    /** true when dialog is to be shown */
    showDialog?: boolean;

    /** 
     * Function to display word details in a popover.
     * Shows lexical information when users interact with words.
     */
    showPopover: (
        PopoverTitle: React.ReactNode,
        wordDetails: React.ReactNode,
        positionCoord: any,
        rawData: {
            token: SourceWord;
            lexiconData: any;
        }
    ) => void;

    /** 
     * Identifier for the source language (e.g., 'el-x-koine' for Greek).
     * Used in alignment model training and suggestions.
     */
    sourceLanguageId: string;

    /** 
     * Font family for the source language text.
     * Ensures proper display of source language characters.
     */
    sourceLanguageFont?: string;

    /** 
     * Font size percentage for source text.
     * Controls the display size of source language text.
     */
    sourceFontSizePercent?: number;

    /** 
     * Custom CSS styles for the component.
     * Allows visual customization of the alignment interface.
     */
    styles?: React.CSSProperties;

    /** 
     * Information about the target language (id code, direction, localized name).
     * Used for proper language rendering and processing.
     */
    targetLanguage: object;

    /** 
     * Font family for the target language text.
     * Ensures proper display of target language characters.
     */
    targetLanguageFont?: string;

    /** 
     * Font size percentage for target text.
     * Controls the display size of target language text.
     */
    targetFontSizePercent?: number;

    /** 
     * Array of target words to be aligned.
     * The words from the target language that need to be aligned with source words.
     */
    targetWords: TargetWordBank[];

    /** 
     * Function to translate UI strings.
     * Provides internationalization support for the component.
     */
    translate: (key: string, params?: Record<string, string | number>) => string;
    
    /** 
     * Current alignments between source and target words.
     * The existing alignment data for the current verse.
     */
    verseAlignments: TAlignment[];
}

/**
 * EnhancedWordAligner component implementation
 * 
 * This component serves as the container for the word alignment functionality,
 * managing the state and interactions between the UI and alignment engine.
 * 
 * @param {EnhancedWordAlignerProps} props - Component properties
 * @returns {JSX.Element} Rendered component
 */
export const EnhancedWordAligner: React.FC<EnhancedWordAlignerProps> = (
{
    addTranslationMemory,
    alignmentSuggestionsManage,
    cancelTraining,
    config,
    contextId,
    doTraining,
    hasRenderedSuggestions,
    lexiconCache,
    loadLexiconEntry,
    onChange,
    showDialog,
    showPopover,
    sourceLanguageId,
    sourceLanguageFont,
    sourceFontSizePercent,
    styles,
    suggestionsOnly,
    targetLanguage,
    targetLanguageFont,
    targetFontSizePercent,
    targetWords,
    translate,
    verseAlignments,
}) => {
    // Extract training state management functions and state values
    const {
        state: {
            checksumGenerated,
            trainingComplete,
            translationMemoryLoaded,
        }
    } = useTrainingStateContext()

    // Extract alignment suggestion management functions
    const {
        actions: {
            deleteBookFromGroup,
            getCurrentBookShaState,
            getLatestSetting,
            getModelMetaData,
            getSuggester,
            isTraining,
            loadTranslationMemory,
            saveChangedSettings,
            suggester,
            startTraining,
            stopTraining: stopTraining_,
            updateTranslationMemory,
            updateVerseAlignments,
        }
    } = alignmentSuggestionsManage;

    /**
     * Counts each change the user makes, so the next verses get suggestions from it right away, then
     * tells the host app. The props still hold the verse as it was before this change; the hook uses
     * that only the first time the verse changes, as the version its saved counts have.
     */
    const handleAlignmentChange: EnhancedWordAlignerProps['onChange'] = (details) => {
        updateVerseAlignments?.(details, { contextId, verseAlignments, targetWords });
        onChange?.(details);
    };

    useEffect(() => {
        // on close the host clears contextId, so the suggester is gone before trainingComplete is reset
        if (!showDialog || !contextId) {
            return;
        }
        if (trainingComplete) {
            if (!suggester) {
                console.log(`EnhancedWordAligner - Training complete but suggester is missing`);
                const _suggester = getSuggester();
                if (!_suggester) {
                    console.warn(`EnhancedWordAligner - suggester missing`);
                } else {
                    console.log(`EnhancedWordAligner - suggester found`);
                }
            }
        } else if (suggester) {
            console.warn(`EnhancedWordAligner - suggestor present but Training is not complete`);
        }
    },[trainingComplete, suggester]);

    /**
     * Auto-Training Effect
     * ====================
     * 
     * Monitors the prerequisites for training and automatically initiates the training process
     * when content changes and auto-training is enabled. This effect checks for three conditions:
     * 
     * 1. The checksum for the content has been generated (content is available)
     * 2. Translation memory has been loaded (source and target pairs are available)
     * 3. Previous training has completed (not currently in training state)
     * 
     * When all conditions are met and auto-training is enabled in the configuration,
     * it compares the current content hash with the previously trained hash to determine
     * if retraining is necessary.
     * 
     * @dependency checksumGenerated - Flag indicating content checksum is available
     * @dependency translationMemoryLoaded - Flag indicating translation memory is loaded
     * @dependency trainingComplete - Flag indicating previous training is complete
     */
    useEffect(() => {
        if (showDialog) {
            console.log(`EnhancedWordAligner - checksumGenerated = ${checksumGenerated}, translationMemoryLoaded = ${translationMemoryLoaded}`);
            getLatestSetting().then(settings => {
                const _disableSuggestions = settings?.config?.disableSuggestions
                const _doAutoTraining = !_disableSuggestions && settings?.config?.doAutoTraining
                const _doAutoLoadCachedTraining = !_disableSuggestions && settings?.config?.doAutoLoadCachedTraining;
                console.log('EnhancedWordAligner - current state', {
                    checksumGenerated, translationMemoryLoaded, trainingComplete, _doAutoTraining, settingsKey: settings?.settingsKey
                });
                if (checksumGenerated && translationMemoryLoaded && trainingComplete) {
                    console.log('EnhancedWordAligner - current settings', settings);
                    const shaState: TBookShaState = getCurrentBookShaState()
                    console.log(`EnhancedWordAligner - Training complete: ${shaState?.bookShaChanged} trained sha ${shaState?.trainedSha} and current book sha ${shaState?.currentBookSha}`);
                    if (shaState?.bookShaChanged) {
                        if (_doAutoTraining) {
                            console.log(`EnhancedWordAligner - Training complete: book changed, retraining`);
                            startTraining();
                        } else if (_doAutoLoadCachedTraining) {
                            console.log(`EnhancedWordAligner - Training complete: book changed, reloading translation memory`);
                            updateTranslationMemory(shaState.currentBookSha); 
                        } else {
                            console.log(`EnhancedWordAligner - Training complete: book changed, no action enabled`);
                        }
                    }
                }
            }).catch(error => {
                console.error('EnhancedWordAligner - Error getting latest config:', error);
            })
        }
    },[checksumGenerated, showDialog, translationMemoryLoaded, trainingComplete]);

    /**
     * Training Control Effect
     * ======================
     * 
     * Handles manual training initiation through the doTraining prop.
     * When doTraining becomes true, this effect triggers the startTraining
     * function to begin the alignment model training process.
     * 
     * This provides an external mechanism for parent components to control
     * when training should occur, independent of the auto-training functionality.
     * 
     * @dependency doTraining - Flag indicating training should be started
     */
    useEffect(() => {
        const training = isTraining()
        console.log(`EnhancedWordAligner - doTraining changed state to ${doTraining} but training is now ${training}`)
        if (doTraining) {
            startTraining()
        }
    },[doTraining]);

    /**
     * Training Cancel Effect
     * =====================
     * 
     * Handles the cancellation of ongoing alignment training processes. This effect
     * monitors the cancelTraining prop and stops any active training session when requested.
     * 
     * The effect first verifies current training status before attempting to stop training
     * to prevent unnecessary calls to the training cancellation function. When cancelTraining
     * becomes true, it calls the stopTraining_ function.
     * 
     * @dependency cancelTraining - Flag indicating if training should be stopped
     */
    useEffect(() => {
        const training = isTraining()
        console.log(`EnhancedWordAligner - cancelTraining changed state to ${cancelTraining} but training is now ${training}`)
        if (cancelTraining) {
            stopTraining_()
        }
    },[cancelTraining]);

    /**
     * Component Lifecycle Effect
     * =========================
     * 
     * Handles component initialization and cleanup operations. This effect
     * logs when the component is mounted and unmounted, which is useful for
     * tracking component lifecycle during development and debugging.
     * 
     * This effect has no dependencies, so it runs only on mount/unmount.
     */
    useEffect(() => {
        console.log('EnhancedWordAligner initialized/mounted')
        return () => {
            console.log('EnhancedWordAligner unmounted')
        };
    },[]);

    /**
     * Translation Memory Loading Effect
     * ================================
     * 
     * Manages the loading of translation memory data when it becomes available
     * or changes. This effect automatically triggers the memory loading process
     * whenever new translation memory data is provided through the addTranslationMemory prop.
     * 
     * Here the translation memory is in raw form per book - aligned USFM for
     * target language and USFM for source language. `loadTranslationMemory`
     * saves new counts for the books whose aligned USFM changed.
     *
     * When addTranslationMemory changes, it's loaded only if suggestions aren't
     * disabled and doAutoLoadCachedTraining or doAutoTraining is on (the hook's
     * saved settings and host config, read with getLatestSetting).
     *
     * @effect Loads translation memory data when it changes
     */
    useEffect(() => {
        if (!addTranslationMemory) {
            return;
        }
        let cancelled = false;
        // same gate as the hook's startup: don't count alignments when suggestions are off or auto-loading isn't enabled
        getLatestSetting().then(settings => {
            const config = settings?.config;
            const autoLoad = !config?.disableSuggestions && (config?.doAutoTraining || config?.doAutoLoadCachedTraining);
            if (cancelled) {
                return;
            }
            if (autoLoad) {
                return loadTranslationMemory(addTranslationMemory);
            }
            console.log(`EnhancedWordAligner - translation memory changed, not loaded: ${config?.disableSuggestions ? 'suggestions disabled' : 'auto-load off'}`);
        }).catch(error => {
            console.error('EnhancedWordAligner - Error loading translation memory:', error);
        });
        return () => {
            cancelled = true;
        };
    },[addTranslationMemory]);

    const suggester_ = getSuggester(); // TRICKY: hack for race condition when suggester has not yet been updated, always get the recent suggester

    // Render the EnhancedWordAlignerPane with necessary props
    return (
        <EnhancedWordAlignerPane
            config={config}
            contextId={contextId}
            deleteBookFromGroup={deleteBookFromGroup}
            getModelMetaData={getModelMetaData}
            hasRenderedSuggestions={hasRenderedSuggestions}
            lexiconCache={lexiconCache}
            loadLexiconEntry={loadLexiconEntry}
            onChange={handleAlignmentChange}
            saveChangedSettings={saveChangedSettings}
            showPopover={showPopover}
            sourceLanguageId={sourceLanguageId}
            sourceLanguageFont={sourceLanguageFont}
            sourceFontSizePercent={sourceFontSizePercent}
            styles={{ maxHeight: '600px', overflowY: 'auto', ...styles}}
            suggester={suggester_}
            suggestionsOnly={suggestionsOnly}
            targetLanguageFont={targetLanguageFont}
            targetLanguage={targetLanguage}
            targetFontSizePercent={targetFontSizePercent}
            targetWords={targetWords}
            translate={translate}
            verseAlignments={verseAlignments}
        />
    )
}