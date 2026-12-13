
/**
 * useAlignmentSuggestions Hook
 * ============================
 *
 * @synopsis
 * A React hook that gives word alignment suggestions for Bible translation projects, learned from
 * the project's existing alignments.
 *
 * @description
 * Suggestions come from count tables (LookupSuggester in src/suggester): how often each source word
 * (by Strong's number or lemma) was aligned to each target word. For source words with no alignment
 * history, a co-occurrence fallback looks at how often words appear in the same verses of the
 * current book. See plans/alignment-suggester-rewrite.md.
 *
 * - Counts are kept per book and saved in IndexedDB, one set per Bible and testament (LookupStore).
 *   A book's counts are made again only when its aligned USFM changes (by SHA).
 * - Nothing is trained in a worker; building one book's counts takes well under a second.
 * - Settings changed in the settings dialog are saved per Bible and testament.
 *
 * @example
 * ```tsx
 * const alignmentSuggestionsManager = useAlignmentSuggestions({
 *   contextId: currentContextId,
 *   shown: isDialogVisible,
 *   sourceLanguageId: 'el-x-koine',
 *   targetLanguageId: 'en',
 *   handleTrainingStateChange: updateTrainingStatus,
 *   translationMemory,
 * });
 *
 * const { suggester } = alignmentSuggestionsManager.actions;
 * ```
 *
 * @dependencies
 * - React 16.8+ (for hooks)
 * - word-aligner-rcl (for Bible-specific utilities)
 * - IndexedDB support in browser (for saving counts and settings)
 */

import {
    useEffect,
    useRef,
    useState,
} from 'react';
import { bibleHelpers } from 'word-aligner-rcl';
import usfm from 'usfm-js';
import cloneDeep from 'lodash.clonedeep';
import isEqual from 'deep-equal'
import { parseUsfmHeaders } from '@/utils/usfm_misc';
import Group from '@/shared/Group';
import Book from '@/shared/Book';
import IndexedDBStorage from '@/shared/IndexedDBStorage';
import {
    ContextId,
    TAlignment,
    TAlignmentSuggestionsState,
    TargetWordBank,
    TCurrentShas,
    TrainingState,
    TTrainingStateChangeHandler,
    TTranslationMemoryType,
} from '@/common/classes';
import {
    TAlignmentMetaData,
    TAlignmentSuggestionsConfig,
    TBookVerseCounts,
    TCurrentSettings,
} from '@/common/types';
import { makeTranslationMemory } from '@/utils/translationMemory';
import { buildBookCounts, LookupStore } from '@/suggester/lookupStore';
import { DEFAULT_LOOKUP_OPTIONS, isMeaningBasedBible, MEANING_BASED_LOOKUP_OPTIONS } from '@/suggester/LookupSuggester';
import { makeWordMapStyleSuggester } from '@/suggester/wordmapAdapter';
import { fromAlignerVerse, toAlignedVerse } from '@/suggester/fromTrainingData';
import { buildCooccurrenceIndex, CooccurrenceIndex, withCooccurrence } from '@/suggester/cooccurrence';
import { sha256Hex } from '@/utils/sha256';

/**
 * Props for the useAlignmentSuggestions hook
 */
export interface TUseAlignmentSuggestionsProps {
    /**
     * Configuration options for alignment suggestions behavior.
     */
    config?: TAlignmentSuggestionsConfig;

    /**
     * Current Bible reference context with bible, book, chapter, verse.
     * Used to determine the scope for alignment operations.
     */
    contextId: ContextId;

    /**
     * Callback for training state changes.
     * Notifies parent components when suggestions become available or unavailable.
     */
    handleTrainingStateChange?: TTrainingStateChangeHandler;

    /**
     * Flag indicating if the alignment suggestions are visible.
     * Controls when the hook should load resources.
     */
    shown: boolean;

    /**
     * ID of the source language (e.g., 'hbo' for Hebrew, 'el-x-koine' for Greek).
     */
    sourceLanguageId: string;

    /**
     * ID of the target language (e.g., 'en' for English).
     */
    targetLanguageId: string;

    /**
     * Pre-loaded translation memory for alignment.
     * Contains USFM content for both source and target languages.
     */
    translationMemory?: TTranslationMemoryType;
}

/**
 * Type definition for the suggestion function that generates alignment suggestions,
 * in the shape SuggestingWordAligner expects
 */
export type TSuggester =
    ((sourceSentence: any, targetSentence: any, maxSuggestions?: number, manuallyAligned?: any[]) => any[])
    | null;

/**
 * Book SHA state information for tracking content changes
 */
export interface TBookShaState {
    /** SHA hash of the book content the saved counts were made from */
    trainedSha: string | undefined;

    /** SHA hash of the current book content */
    currentBookSha: string | undefined;

    /** Flag indicating if the book content has changed since its counts were made */
    bookShaChanged: boolean;
}

/** a verse as the aligner holds it: its alignments and its word bank */
export interface TVerseAlignmentData {
    contextId: ContextId;
    verseAlignments: TAlignment[];
    targetWords: TargetWordBank[];
}

/**
 * Return value interface for the useAlignmentSuggestions hook
 */
export interface TUseAlignmentSuggestionsReturn {
    /** Current state values for alignment suggestions */
    state: {
        /** Current training state information */
        trainingState: TrainingState;
    },

    /** Actions available to interact with alignment suggestions */
    actions: {
        /** Removes a book's counts from the alignment memory */
        deleteBookFromGroup: (bookId: string) => Promise<void>;

        /** Gets the SHA state of the current book */
        getCurrentBookShaState: () => TBookShaState;

        /** Retrieves the latest configuration settings */
        getLatestSetting: () => Promise<TCurrentSettings>;

        /** Retrieves what the settings dialog shows: books used for suggestions, verse counts and settings */
        getModelMetaData: () => TAlignmentMetaData|null;

        /** Returns the current suggestion function */
        getSuggester: () => TSuggester;

        /** Always false: suggestions are not trained in the background. Kept for host apps */
        isTraining: () => boolean;

        /** Loads translation memory from provided data */
        loadTranslationMemory: (translationMemory: TTranslationMemoryType) => Promise<void>;

        /** Loads translation memory from book content */
        loadTranslationMemoryWithBook: (bookId: string, originalBibleBookUsfm: string, targetBibleBookUsfm: string) => void;

        /** Saves updated configuration settings (disableSuggestions and lookupOptions) */
        saveChangedSettings: (config: TAlignmentSuggestionsConfig) => Promise<void>;

        /** Makes the saved counts the suggester; nothing is trained */
        startTraining: () => void;

        /** Does nothing: there is no background training to stop. Kept for host apps */
        stopTraining: () => void;

        /** Current suggestion function for generating alignment suggestions */
        suggester: TSuggester;

        /** Makes sure the suggester uses the latest counts */
        updateTranslationMemory: (newBookSha: string) => void;

        /**
         * Counts a verse's alignments as the user changes them, so the next verses get suggestions from
         * them before the host app passes in the book's new USFM. Pass what the aligner's onChange reports,
         * and the verse as it was shown before the change.
         */
        updateVerseAlignments: (changed: TVerseAlignmentData, original?: TVerseAlignmentData | null) => Promise<void>;
    };
}

/**
 * Creates a default training state object for the given context
 *
 * @param {ContextId} contextId - The context identifier for the current reference
 * @return {TrainingState} Default training state object
 */
function defaultTrainingState(contextId: ContextId): TrainingState {
    return {
        contextId,
        currentTrainingInstanceCount: -1,
        lastTrainedInstanceCount: -1,
        trainingStatusOutput: '',
    }
}

/**
 * Calculates elapsed seconds since a given timestamp
 *
 * @param {number} startTime - The timestamp when the operation started
 * @returns {number} Elapsed time in seconds
 */
function getElapsedSeconds(startTime: number) {
    return (Date.now() - startTime) / 1000;
}

/**
 * Determines the testament string for a book
 *
 * @param {string} bookId - Book identifier (e.g., "gen", "mat")
 * @returns {string} "NT" for New Testament, "OT" for Old Testament
 */
export function getTestamentStr(bookId: string) {
    return bibleHelpers.isNewTestament(bookId) ? 'NT' : 'OT';
}

/**
 * Generates a group name based on the context identifier: Bible ID and testament.
 * Counts and settings are kept per group.
 *
 * @param {ContextId} contextId - The context identifier
 * @returns {string} Group name, or '' without a Bible and book
 */
function getGroupName(contextId: ContextId) {
    let groupName_ = ''
    const bookId = contextId?.reference?.bookId;
    const bibleId = contextId?.bibleId; // expected to be unique such as 'unfoldingWord/en/ult'
    if (bibleId && bookId) {
        const testament = getTestamentStr(bookId);
        groupName_ = `${bibleId}_${testament}`;
    }
    return groupName_;
}

/**
 * Generates the settings storage key for the given context (per Bible and testament)
 *
 * @param {ContextId} contextId - The context identifier
 * @returns {string} Settings storage key
 */
export const getSettingsKey = (contextId: ContextId): string => {
    const groupName = getGroupName(contextId);
    return groupName ? `settings_${groupName}` : '';
}

/**
 * Key of the settings that apply to every book of a Bible, both testaments (meaningBasedTranslation)
 *
 * @param {ContextId} contextId - The context identifier
 * @returns {string} Settings storage key, or '' without a Bible
 */
export const getBibleSettingsKey = (contextId: ContextId): string => {
    const bibleId = contextId?.bibleId;
    return bibleId ? `bible_settings_${bibleId}` : '';
}

/**
 * Key of the alignment history saved by versions before 2.0, read once to make counts and then deleted
 *
 * @param {string} group_name - The group name
 */
function getAlignmentMemoryKey(group_name: string) {
    return `memory_${group_name}`;
}

/**
 * Prefix of the WordMap models saved by versions before 2.0 (one per book), deleted on load
 *
 * @param {string} group_name - The group name
 */
function getLegacyModelKeyPrefix(group_name: string) {
    return `Tmodel_${group_name}_`;
}

/**
 * Makes the configuration from the host app's config and the settings saved from the settings
 * dialog. Only disableSuggestions and lookupOptions (per Bible and testament) and
 * meaningBasedTranslation (per Bible) can be saved; the rest come from the host app.
 * Settings saved by older versions may hold other fields, which are ignored.
 *
 * @param {TAlignmentSuggestionsConfig} hostConfig - config passed to the hook
 * @param {TAlignmentSuggestionsConfig} saved - saved settings of the Bible and testament, if any
 * @param {TAlignmentSuggestionsConfig} bibleSaved - saved settings of the whole Bible, if any
 * @param {string} bibleId - the current Bible, for meaningBasedTranslation's default
 * @returns {TAlignmentSuggestionsConfig} complete configuration
 */
function makeConfig(hostConfig: TAlignmentSuggestionsConfig, saved?: TAlignmentSuggestionsConfig | null,
    bibleSaved?: TAlignmentSuggestionsConfig | null, bibleId?: string): TAlignmentSuggestionsConfig {
    return {
        disableSuggestions: saved?.disableSuggestions ?? hostConfig?.disableSuggestions ?? false,
        // the user's choice for this Bible, else the host's, else from the Bible id (ult, glt, rlob, avd are literal)
        meaningBasedTranslation: bibleSaved?.meaningBasedTranslation ?? hostConfig?.meaningBasedTranslation
            ?? isMeaningBasedBible(bibleId || ''),
        doAutoLoadCachedTraining: hostConfig?.doAutoLoadCachedTraining ?? true,
        doAutoTraining: hostConfig?.doAutoTraining ?? false,
        lookupOptions: { ...(hostConfig?.lookupOptions || {}), ...(saved?.lookupOptions || {}) },
        cooccurrence: hostConfig?.cooccurrence ?? true,
    };
}

/** the part of the configuration that is saved per Bible and testament */
function savedPartOfConfig(config: TAlignmentSuggestionsConfig): TAlignmentSuggestionsConfig {
    return {
        disableSuggestions: !!config?.disableSuggestions,
        lookupOptions: config?.lookupOptions || {},
    };
}

/**
 * the part of the configuration that is saved per Bible (both testaments). meaningBasedTranslation is
 * saved only when it differs from the default for the Bible id, so the default can change later.
 */
function bibleSavedPartOfConfig(config: TAlignmentSuggestionsConfig, hostConfig: TAlignmentSuggestionsConfig,
    bibleId: string): TAlignmentSuggestionsConfig {
    const value = !!config?.meaningBasedTranslation;
    const dflt = hostConfig?.meaningBasedTranslation ?? isMeaningBasedBible(bibleId || '');
    return value !== dflt ? { meaningBasedTranslation: value } : {};
}

/**
 * The main hook for managing alignment suggestions
 *
 * @param {TUseAlignmentSuggestionsProps} props - Hook configuration properties
 * @returns {TUseAlignmentSuggestionsReturn} State and actions for alignment suggestions
 */
export const useAlignmentSuggestions = ({
    config: config_,
    contextId,
    handleTrainingStateChange,
    shown,
    translationMemory,
}: TUseAlignmentSuggestionsProps): TUseAlignmentSuggestionsReturn => {
    // Storage and state references
    const dbStorageRef = useRef<IndexedDBStorage | null>(null);
    const configRef = useRef<TAlignmentSuggestionsConfig>(makeConfig(config_, null, null, contextId?.bibleId));
    const [state, _setState] = useState<TAlignmentSuggestionsState>({ trainingState: defaultTrainingState(contextId) });
    const stateRef = useRef<TAlignmentSuggestionsState>(state);

    // Update state in both the React state and reference
    function setState( newState: TAlignmentSuggestionsState ) {
        stateRef.current = newState;
        _setState( newState );
    }

    const contextIdRef = useRef<ContextId>(null);
    const currentShasRef = useRef<TCurrentShas>({});
    const { trainingState } = state;
    // changes when the book or Bible changes
    const groupName = getGroupName(contextId);
    const bookKey = groupName ? `${groupName}_${contextId?.reference?.bookId}` : '';

    // the current suggester, made from the group's counts
    const lookupRef = useRef<{ suggester: TSuggester, contextId: ContextId, instanceCount: number } | null>(null);

    /**
     * Lookup options: for a meaning-based translation MEANING_BASED_LOOKUP_OPTIONS, then the host app's
     * lookupOptions, overridden by those saved from the settings dialog
     */
    function getLookupOptions() {
        const preset = configRef.current?.meaningBasedTranslation ? MEANING_BASED_LOOKUP_OPTIONS : {};
        return { ...preset, ...(configRef.current?.lookupOptions || {}) };
    }

    /**
     * Co-occurrence fallback options from the host app's config: null when turned off
     * (config.cooccurrence false), else overrides for CooccurrenceIndex options
     */
    function getCooccurrenceOptions(): object | null {
        const setting = configRef.current?.cooccurrence ?? true;
        if (setting === false) return null;
        return typeof setting === 'object' ? setting : {};
    }

    // index of the current book's text for the co-occurrence fallback (plan Phase 5)
    const cooccurrenceRef = useRef<{ bookId: string, index: CooccurrenceIndex } | null>(null);

    /** the co-occurrence index if it is for the current book, else null */
    function currentCooccurrenceIndex(): CooccurrenceIndex | null {
        const current = cooccurrenceRef.current;
        return current && current.bookId === contextId?.reference?.bookId ? current.index : null;
    }

    // the count tables of the current group, saved per book (plan Phase 3)
    const lookupStoreRef = useRef<{ groupName: string, store: LookupStore, ready: Promise<void> } | null>(null);
    const lookupInstanceRef = useRef<number>(0);

    /**
     * Gets the count store for the current group, loading it from IndexedDB the first time. The first
     * time a group has no saved counts, they are made from the alignment history saved by versions
     * before 2.0 (migration). Data saved by those versions is then deleted.
     * A store for another group is dropped, so only one group's counts are in memory.
     */
    async function getLookupStore(): Promise<LookupStore | null> {
        const group_name = getGroupName(contextId);
        if (!group_name) return null;
        if (lookupStoreRef.current?.groupName !== group_name) {
            const _start = Date.now();
            const dbStorage = await getIndexedDbStorage();
            const store = new LookupStore(dbStorage, group_name, getLookupOptions());
            const ready = (async () => {
                const books = await store.load();
                if (!books.length) await migrateSavedGroupToLookup(store);
                await removeLegacyData(dbStorage, group_name);
                console.log(`getLookupStore - ${group_name}: books ${store.bookIds().join(',') || 'none'}, ${store.combined.verseCount} aligned verses, ${getElapsedSeconds(_start)}s`);
            })();
            lookupStoreRef.current = { groupName: group_name, store, ready };
        }
        const current = lookupStoreRef.current;
        await current.ready;
        return current.store;
    }

    /** the current group's store if it is loaded, else null (no loading) */
    function currentLookupStore(): LookupStore | null {
        const current = lookupStoreRef.current;
        return current && current.groupName === getGroupName(contextId) ? current.store : null;
    }

    /**
     * One-time migration: makes per-book counts from the alignment history saved by versions before
     * 2.0. The old history is read once and not kept in memory.
     */
    async function migrateSavedGroupToLookup(store: LookupStore) {
        const savedGroup = await loadLegacyGroup(store.groupName);
        if (!savedGroup) return;
        console.log(`migrateSavedGroupToLookup - making counts for ${store.groupName} from saved alignment memory`);
        await saveLookupBooks(store, savedGroup.books, {});
    }

    /**
     * Deletes what versions before 2.0 saved for a group: the parsed alignment history and the
     * WordMap models. Counts made from the history are already saved by then.
     */
    async function removeLegacyData(dbStorage: IndexedDBStorage, group_name: string) {
        try {
            await dbStorage.removeItem(getAlignmentMemoryKey(group_name));
            const removed = await dbStorage.removeItemsWithPrefix(getLegacyModelKeyPrefix(group_name));
            if (removed) {
                console.log(`removeLegacyData - ${group_name}: deleted ${removed} saved WordMap models`);
            }
        } catch (e) {
            console.error(`removeLegacyData - ERROR for ${group_name}`, e);
        }
    }

    /**
     * Saves count tables for books whose aligned USFM changed (or all of them when no SHA is given).
     * Books of the other testament are skipped, as Group.getAlignmentDataAndCorpusForTrainingOrTesting does.
     *
     * @param store - the group's store
     * @param books - parsed books with source and target USFM added
     * @param shas - SHA of each book's target USFM
     */
    async function saveLookupBooks(store: LookupStore, books: { [bookId: string]: Book }, shas: { [bookId: string]: string }) {
        const isNT = bibleHelpers.isNewTestament(contextId?.reference?.bookId || '');
        for (const [bookId, book] of Object.entries(books || {})) {
            if (bibleHelpers.isNewTestament(bookId) !== isNT) continue;
            const sha = shas[bookId] || '';
            if (sha && !store.needsUpdate(bookId, sha)) continue;
            if (!book?.sourceUsfmBook) { // not saved, so it is tried again when its source is loaded
                console.log(`saveLookupBooks - ${store.groupName} ${bookId}: no source USFM, skipped`);
                continue;
            }
            const { alignments } = book.getAlignmentDataAndCorpusForTrainingOrTesting({ forTesting: false, getCorpus: false });
            const verses = Object.values(alignments || {}).map(entry => toAlignedVerse(entry as any)).filter(Boolean);
            await store.setBook(bookId, buildBookCounts(verses), {
                sha,
                alignedVerses: verses.length,
                verseCounts: book.getVerseCounts(),
            });
            console.log(`saveLookupBooks - ${store.groupName} ${bookId}: ${verses.length} aligned verses`);
        }
    }

    /**
     * Makes the current group's combined counts the suggester (loading them first if needed).
     *
     * @returns {Promise<boolean>} true if there is a suggester
     */
    async function refreshLookupSuggester(): Promise<boolean> {
        const store = await getLookupStore();
        // the book being aligned weighs more than the group's other books
        await store?.setCurrentBook(contextId?.reference?.bookId || null);
        const verseCount = store?.combined.verseCount || 0;
        const cooccurrence = currentCooccurrenceIndex();
        // with no alignment history yet, the current book's text can still give co-occurrence suggestions
        if (!store || (!verseCount && !cooccurrence?.verseCount)) {
            lookupRef.current = null;
            handleTrainingStateChange?.({training: false, trainingComplete: false, trainingFailed: 'Insufficient Training Data'});
            return false;
        }
        // options only affect suggesting, so settings changes apply without recounting
        // from the defaults each time, so turning the meaning-based switch off removes its options
        store.combined.options = { ...DEFAULT_LOOKUP_OPTIONS, ...getLookupOptions() };
        // a new suggester function each time, so the aligner sees the change
        const instanceCount = ++lookupInstanceRef.current;
        lookupRef.current = {
            suggester: makeWordMapStyleSuggester(cooccurrence ? withCooccurrence(store.combined, cooccurrence) : store.combined) as TSuggester,
            contextId: cloneDeep(contextId),
            instanceCount,
        };
        const newTrainingState = {
            ...stateRef.current.trainingState,
            currentTrainingInstanceCount: instanceCount,
            lastTrainedInstanceCount: instanceCount,
        };
        setState({ ...stateRef.current, trainingState: newTrainingState });
        handleTrainingStateChange?.({training: false, trainingComplete: true, trainingFailed: ''});
        return true;
    }

    /**
     * Loads the alignment history saved by versions before 2.0 (for migration only)
     *
     * @param {string} group_name - Name of the group to load
     * @returns {Promise<Group|null>} Loaded group or null if not found
     */
    async function loadLegacyGroup(group_name: string) {
        let currentGroup: Group|null = null;

        try {
            const dbStorage = await getIndexedDbStorage();
            const key = getAlignmentMemoryKey(group_name);
            const groupStr: string | null = await dbStorage.getItem(key);
            if (groupStr && groupStr !== 'undefined') {
                const groupJson = JSON.parse(groupStr);
                currentGroup = Group.load(group_name, groupJson);
            }
        } catch (e) {
            console.error(`loadLegacyGroup - ERROR loading ${group_name}`,e);
        }
        return currentGroup;
    }

    /**
     * Computes a SHA-256 checksum for data, for change detection
     *
     * @param {string|object} data - Data to hash
     * @returns {Promise<string>} SHA-256 hash as a hexadecimal string
     */
    async function sha256Checksum(data) {
        if (typeof data !== 'string') {
            data = JSON.stringify(data);
        }
        // falls back to pure-JS SHA-256 when crypto.subtle is unavailable (plain HTTP, non-localhost)
        return sha256Hex(data);
    }

    /**
     * Deletes a book's counts from the alignment memory and refreshes the suggester
     *
     * @param {string} bookId - ID of the book to delete
     * @returns {Promise<void>}
     */
    const deleteBookFromGroup = async (bookId: string) => {
        console.log(`deleteBookFromGroup - ${bookId}`);
        const store = await getLookupStore();
        if (store && await store.removeBook(bookId)) {
            console.log(`deleteBookFromGroup - deleted counts for ${bookId}`);
            await refreshLookupSuggester();
        } else {
            console.error(`deleteBookFromGroup - ERROR book not found ${bookId}`);
        }
    }

    /**
     * Saves count tables for the books whose aligned USFM changed since their counts were saved
     * (by SHA), indexes the current book's text for the co-occurrence fallback, and makes the
     * combined counts the suggester. Unchanged books aren't parsed, and the parsed books are not kept.
     *
     * @param {TTranslationMemoryType} translationMemory - Object with source and target USFM data
     * @returns {Promise<void>}
     */
    async function loadTranslationMemory(translationMemory: TTranslationMemoryType) {
        if (!translationMemory?.targetUsfms) {
            throw new Error('loadTranslationMemory - No USFM source content to add');
        }
        const group_name = getGroupName(contextId);
        console.log(`loadTranslationMemory - loading translation memory for ${contextId?.reference?.bookId || ''}`);

        try {
            const _start = Date.now();
            const store = await getLookupStore();
            const targetUsfms = translationMemory?.targetUsfms || {};
            const sourceUsfms = translationMemory?.sourceUsfms || {};
            const shas: { [bookId: string]: string } = {};
            for (const [bookId, usfm_book] of Object.entries(targetUsfms)) {
                if (typeof usfm_book === 'string') shas[bookId] = await sha256Checksum(usfm_book);
            }
            // parse only the books that need new counts, plus the current book for the co-occurrence index
            const currentBookId = contextId?.reference?.bookId;
            const isNT = bibleHelpers.isNewTestament(currentBookId || '');
            const changed = Object.keys(shas).filter(bookId => bibleHelpers.isNewTestament(bookId) === isNT
                && store.needsUpdate(bookId, shas[bookId]));
            const cooccurrenceOptions = getCooccurrenceOptions();
            const toParse = Object.fromEntries(Object.entries(targetUsfms)
                .filter(([bookId]) => changed.includes(bookId) || (cooccurrenceOptions && bookId === currentBookId)));
            const newBooks = parseTargetBooks(toParse);
            // books that need their source text: changed ones (for counts), and the current one for the
            // co-occurrence index
            const indexBook = cooccurrenceOptions && currentBookId && newBooks[currentBookId] ? currentBookId : '';
            const withSource = [...new Set([...changed, ...(indexBook ? [indexBook] : [])])];
            let sourcedBooks: { [bookId: string]: Book } = {};
            if (withSource.length) {
                // sources are matched by toc3 name, so other keys are only needed when a book's key is missing
                const missingKey = withSource.some(bookId => !sourceUsfms[bookId]);
                const usfm_json = Object.fromEntries(Object.entries(sourceUsfms)
                    .filter(([key]) => withSource.includes(key) || (missingKey && !targetUsfms[key]))
                    .map(([key, value]) => [key, usfm.toJSON(value, { convertToInt: ['occurrence', 'occurrences'] })]));
                const books = Object.fromEntries(withSource.map(bookId => [bookId, newBooks[bookId]]));
                const { newGroup } = new Group(books).addSourceUsfm({ usfm_json, isResourceSelected: () => true, group_name });
                sourcedBooks = newGroup.books;
            }
            if (changed.length) {
                await saveLookupBooks(store, Object.fromEntries(changed.map(bookId => [bookId, sourcedBooks[bookId]])), shas);
            }
            cooccurrenceRef.current = null;
            const book = indexBook ? sourcedBooks[indexBook] : null;
            if (book?.sourceUsfmBook) {
                // every verse of the book, aligned or not
                const verses = Object.values(book.chapters || {}).flatMap(chapter => Object.values(chapter?.verses || {}))
                    .map(verse => ({ sourceWords: verse.getSourceVerseAsTWords(), targetText: verse.getTargetVerseAsString() }));
                const index = buildCooccurrenceIndex(verses, cooccurrenceOptions);
                cooccurrenceRef.current = { bookId: indexBook, index };
                console.log(`loadTranslationMemory - co-occurrence index for ${indexBook}: ${index.verseCount} verses`);
            }
            console.log(`loadTranslationMemory - ${changed.length} of ${Object.keys(shas).length} books changed, ${getElapsedSeconds(_start)}s`);

            if (currentBookId) {
                currentShasRef.current = { ...currentShasRef.current, [currentBookId]: shas[currentBookId] || await sha256Checksum('0') };
            }
            await refreshLookupSuggester();
            handleTrainingStateChange?.({checksumGenerated: true, translationMemoryLoaded: true})
        } catch (error) {
            console.error(`loadTranslationMemory - error importing ${error}`);
            throw new Error('Failed to load source data');
        }
    }

    /**
     * Parses target USFM into books
     *
     * @param targetUsfms - aligned USFM by book id
     * @returns the books by id
     */
    function parseTargetBooks(targetUsfms: { [bookId: string]: any }) {
        const newBooks: { [key: string]: Book } = {};
        Object.entries(targetUsfms || {}).forEach(([bookId, usfm_book]) => {
            if (typeof usfm_book === 'string') {
                const usfm_json = usfm.toJSON(usfm_book, {convertToInt: ['occurrence', 'occurrences']});
                const usfmHeaders = parseUsfmHeaders(usfm_json.headers);
                const toc3Name = usfmHeaders.toc3 || bookId; //label to use
                const newBook = new Book({
                    chapters: {},
                    filename: bookId,
                    toc3Name,
                    targetUsfmBook: null,
                    sourceUsfmBook: null
                });
                newBooks[bookId] = newBook.addTargetUsfm({filename: bookId, usfm_book: usfm_json, toc3Name});
            } else {
                console.error(`parseTargetBooks - ERROR book not found: ${bookId}`, usfm_book);
            }
        });
        return newBooks;
    }

    /**
     * Loads translation memory for a single book
     *
     * @param {string} bookId - ID of the book (e.g., "gen", "mat")
     * @param {string} originalBibleBookUsfm - USFM content for the source language
     * @param {string} targetBibleBookUsfm - USFM content for the target language
     */
    const loadTranslationMemoryWithBook = (bookId: string, originalBibleBookUsfm: string, targetBibleBookUsfm: string): void => {
        const translationMemory = makeTranslationMemory(bookId, originalBibleBookUsfm, targetBibleBookUsfm)
        loadTranslationMemory(translationMemory)
    }

    /** Always false: nothing is trained in the background */
    const isTraining = () => false;

    /**
     * Makes sure the suggester uses the latest counts. Counts are saved as books load, so this
     * only refreshes the suggester.
     */
    function updateTranslationMemory(newBookSha: string) {
        refreshLookupSuggester();
    }

    /**
     * Counts the user's alignments of a verse in place of the version counted before, in memory only
     * (LookupStore.updateVerse). The host app's USFM stays the record: when the book's SHA changes,
     * its counts are made again from that. Nothing happens when suggestions are off or the group's
     * counts aren't loaded (the same gate as loading the translation memory).
     *
     * @param changed - the verse after the change, as the aligner's onChange reports it
     * @param original - the verse as shown before the change; used the first time the verse changes
     */
    async function updateVerseAlignments(changed: TVerseAlignmentData, original?: TVerseAlignmentData | null) {
        try {
            if (configRef.current?.disableSuggestions) return;
            const ref = changed?.contextId?.reference;
            const store = currentLookupStore();
            if (!store || !ref?.bookId || getGroupName(changed.contextId) !== store.groupName) return;
            const current = fromAlignerVerse(changed.verseAlignments, changed.targetWords);
            const before = original ? fromAlignerVerse(original.verseAlignments, original.targetWords) : null;
            await store.updateVerse(ref.bookId, `${ref.chapter}:${ref.verse}`, current, before);
            if (!lookupRef.current) {
                await refreshLookupSuggester(); // the first alignments of a new project: make a suggester
            }
        } catch (e) {
            console.error(`updateVerseAlignments - ERROR`, e);
        }
    }

    /** Makes the saved counts the suggester; there is nothing to train */
    const startTraining = () => {
        refreshLookupSuggester();
    }

    /** Does nothing: there is no background training to stop */
    const stopTraining = () => {
        console.log('useAlignmentSuggestions - stopTraining() - nothing to stop');
    }

    /**
     * Component lifecycle effect
     *
     * Logs when the hook mounts and unmounts for debugging purposes.
     */
    useEffect(() => {
        console.log('useAlignmentSuggestions - mounted');
        return () => {
            console.log('useAlignmentSuggestions - unmounted');
        };
    },[]);

    /**
     * Loads the saved settings into configRef and returns them
     *
     * @param {IndexedDBStorage} dbStorage - The database storage object used to retrieve the settings.
     * @return {Promise<object|null>} saved settings, or null if none
     */
    async function readSettings(dbStorage: IndexedDBStorage, key: string) {
        const text: string | null = key ? await dbStorage.getItem(key) : null;
        if (!text || text === 'undefined') return null;
        try {
            return JSON.parse(text);
        } catch (e) {
            console.error(`readSettings - ERROR parsing ${key}`, e);
            return null;
        }
    }

    async function loadLanguageBasedSettings(dbStorage: IndexedDBStorage) {
        const settingsKey = getSettingsKey(contextId);
        let settings = null;
        const settingsStr: string | null = settingsKey ? await dbStorage.getItem(settingsKey) : null;
        if (settingsStr && settingsStr !== 'undefined') {
            try {
                settings = JSON.parse(settingsStr);
            } catch (e) {
                console.error(`loadLanguageBasedSettings - ERROR parsing ${settingsKey}`, e);
            }
        }
        const bibleSettings = await readSettings(dbStorage, getBibleSettingsKey(contextId));
        configRef.current = makeConfig(config_, settings?.config, bibleSettings?.config, contextId?.bibleId);
        return settings;
    }

    /**
     * Fetches the latest configuration for alignment suggestions.
     *
     * @return {Promise<TCurrentSettings>} the configuration, with the context and settings key
     */
    async function getLatestSetting(): Promise<TCurrentSettings> {
        const dbStorage = await getIndexedDbStorage();
        await loadLanguageBasedSettings(dbStorage);
        return {
            config: configRef.current,
            contextId,
            settingsKey: getSettingsKey(contextId),
        };
    }

    /**
     * Gets verse counts for all books in the current group, from the saved count index
     *
     * @returns {TBookVerseCounts|null} Verse counts by book or null if no books
     */
    function getGroupVerseCounts(): TBookVerseCounts|null {
        const bookVerseCounts: TBookVerseCounts = {}
        const books = currentLookupStore()?.index.books || {};
        Object.entries(books).forEach(([bookId, entry]) => {
            if (entry.verseCounts) bookVerseCounts[bookId] = entry.verseCounts;
        });
        return Object.keys(bookVerseCounts).length ? bookVerseCounts : null;
    }

    /**
     * Gets what the settings dialog shows: the books whose counts the suggestions use, verse counts
     * for the books of the group, and the settings.
     *
     * @returns {TAlignmentMetaData} info for the settings dialog
     */
    function getModelMetaData(): TAlignmentMetaData {
        const bookId = contextId?.reference?.bookId;
        let message = `Current Book ${bookId}:\n\n`;
        const bookVerseCounts = getGroupVerseCounts();
        const lookupStore = currentLookupStore();
        let suggestionBookVerseCounts: { [bookId: string]: number } | null = null;

        if (lookupStore) {
            suggestionBookVerseCounts = {};
            message += `Suggestions use counts from aligned verses in Books:`;
            Object.entries(lookupStore.index.books).forEach(([bookId, entry]) => {
                suggestionBookVerseCounts[bookId] = entry.alignedVerses;
                message += `\n  ${entry.alignedVerses} verses for ${bookId},`;
            });
        } else {
            message += 'Alignment Data Not Loaded.';
        }

        if (bookVerseCounts) {
            message += `\n\nGlobal Alignment Memory for Books:`
            Object.entries(bookVerseCounts).forEach(([bookId, verseCount]) => {
                const totalVerseCounts = Math.max(verseCount.sourceVerseCount, verseCount.targetVerseCount);
                const percentAligned = verseCount.percentAligned;
                message += `\n  ${bookId} has ${totalVerseCounts} verses and is ${percentAligned.toFixed(0)}% aligned`;
            })
        } else {
            message += `\n\nGlobal Alignment Memory not loaded!`
        }

        return {
            contextId,
            config: { ...configRef.current },
            globalAlignmentBookVerseCounts: bookVerseCounts,
            message,
            suggestionBookVerseCounts,
        }
    }

    /**
     * Gets or initializes IndexedDB storage
     *
     * @returns {Promise<IndexedDBStorage>} IndexedDB storage instance
     */
    async function getIndexedDbStorage() {
        if (!dbStorageRef.current) {
            const dbStorage = new IndexedDBStorage('app-state', 'dataStore');
            await dbStorage.initialize();
            dbStorageRef.current = dbStorage;
        }
        return dbStorageRef.current
    }

    /**
     * Gets the current SHA state for the book
     *
     * Determines if the book content has changed since its counts were saved.
     *
     * @returns {TBookShaState} Book SHA state information
     */
    function getCurrentBookShaState():TBookShaState {
        const bookId = contextId?.reference?.bookId;
        const trainedSha = currentLookupStore()?.index.books[bookId]?.sha;
        const currentBookSha = currentShasRef.current?.[bookId];
        const bookShaChanged = !trainedSha || (currentBookSha !== trainedSha);

        return {trainedSha, currentBookSha, bookShaChanged} as TBookShaState;
    }

    /**
     * Determines if translation memory is available for a given book ID.
     *
     * @param {string} bookId - The unique identifier for the book.
     * @return {boolean} Returns true if translation memory is available for the specified book, otherwise false.
     */
    function isTranslationMemoryAvailable(bookId: string) {
        if (bookId) {
            const targetUsfm = translationMemory?.targetUsfms?.[bookId];
            const sourceUsfm = translationMemory?.sourceUsfms?.[bookId];
            return !!(targetUsfm && sourceUsfm);
        }
        return false;
    }

    /**
     * Startup effect: when shown, or when the book or Bible changes, loads the saved settings and
     * counts, makes the suggester, and adds the translation memory's books.
     */
    useEffect(() => {
        (async () => {
            const readyToShow = !!(shown && bookKey && contextId);
            if (readyToShow) {
                const dbStorage = await getIndexedDbStorage();
                await loadLanguageBasedSettings(dbStorage);
            }
            const config = configRef.current;
            const disableSuggestions = config?.disableSuggestions;
            const doAutoLoad = !disableSuggestions &&
                (config?.doAutoTraining || config?.doAutoLoadCachedTraining);
            if (readyToShow && doAutoLoad) {
                const store = await getLookupStore();
                if (store?.combined.verseCount) {
                    await refreshLookupSuggester();
                }

                // add the usfm for current book to the alignment memory
                const bookId = contextId?.reference?.bookId;
                if (bookId) {
                    const translationMemoryFound = isTranslationMemoryAvailable(bookId);
                    if (!translationMemoryFound) {
                        console.log(`useAlignmentSuggestions.startup - translation Memory not found for book`);
                    } else { // make sure current data loaded into alignment memory
                        console.log(`useAlignmentSuggestions - translation Memory found for book, reload to make sure current`);
                        await loadTranslationMemory(translationMemory);
                        const {trainedSha, currentBookSha, bookShaChanged} = getCurrentBookShaState();
                        if (bookShaChanged) {
                            console.log(`useAlignmentSuggestions.startup - sha changed: current ${currentBookSha}, saved counts sha ${trainedSha}`);
                        }
                    }
                }
            } else if (readyToShow && disableSuggestions) {
                console.log(`useAlignmentSuggestions.startup - suggestions disabled`);
            }
            if (!shown) {
                handleTrainingStateChange?.({
                    checksumGenerated: false,
                    percentComplete: 0,
                    training: false,
                    trainingComplete: false,
                    trainingFailed: '',
                    translationMemoryLoaded: false,
                })
            }
            prepareForNewContext();
        })();
    }, [bookKey, contextId, shown]);

    /**
     * Resets the training state when the context no longer has a book
     */
    const prepareForNewContext = () => {
        if (!isEqual(contextId, contextIdRef.current)) {
            const newContextId = cloneDeep(contextId);
            console.log(`useAlignmentSuggestions.prepareForNewContext - contextId changed to ${JSON.stringify(contextId)}`);
            if (!getGroupName(newContextId)) {
                console.log(`useAlignmentSuggestions.prepareForNewContext - no book selected`);
                setState( { ...stateRef.current, trainingState: defaultTrainingState(newContextId) });
            }
            contextIdRef.current = newContextId;
        }
    }

    /**
     * Gets the current suggester function. The counts cover every book in the group (same Bible
     * and testament).
     *
     * @returns {TSuggester} Suggester function or null if not available
     */
    function getSuggester(): TSuggester {
        if (configRef.current?.disableSuggestions) {
            return null;
        }
        const lookup = lookupRef.current;
        if (lookup && getGroupName(lookup.contextId) === getGroupName(contextId)) {
            return lookup.suggester;
        }
        return null;
    }

    /**
     * Saves changed settings (disableSuggestions and lookupOptions) per Bible and testament, and
     * applies them to the suggester.
     *
     * @param {TAlignmentSuggestionsConfig} config - New configuration settings to save
     * @returns {Promise<void>}
     */
    async function saveChangedSettings(config: TAlignmentSuggestionsConfig) {
        if (!config) return;
        const saved = savedPartOfConfig(config);
        const bibleSaved = bibleSavedPartOfConfig(config, config_, contextId?.bibleId);
        configRef.current = makeConfig(config_, saved, bibleSaved, contextId?.bibleId);
        if (currentLookupStore()) {
            await refreshLookupSuggester(); // apply changed lookup options such as maxSourceGroup
        }
        const settingsKey = getSettingsKey(contextId);
        const bibleSettingsKey = getBibleSettingsKey(contextId);
        const dbStorage = await getIndexedDbStorage();
        if (dbStorage?.isReady()) {
            if (settingsKey) await dbStorage.setItem(settingsKey, JSON.stringify({ config: saved }));
            if (bibleSettingsKey) await dbStorage.setItem(bibleSettingsKey, JSON.stringify({ config: bibleSaved }));
        }
    }

    // Get the current suggester function
    const suggester: TSuggester = getSuggester()

    // Return the hook's state and actions
    return {
        state: {
            trainingState,
        },
        actions: {
            deleteBookFromGroup,
            getCurrentBookShaState,
            getLatestSetting,
            getModelMetaData,
            getSuggester,
            isTraining,
            loadTranslationMemory,
            loadTranslationMemoryWithBook,
            saveChangedSettings,
            startTraining,
            stopTraining,
            suggester,
            updateTranslationMemory,
            updateVerseAlignments,
        }
    };
};
