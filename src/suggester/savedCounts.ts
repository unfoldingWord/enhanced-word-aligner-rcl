/**
 * Read-only access to the alignment counts the aligner has saved (lookupStore.ts), for host apps that
 * want to use the alignment history in other ways, e.g. suggesting original-language words for a
 * gateway-language quote. Nothing here writes to the storage: a saved index of another version is
 * left alone (the aligner itself replaces it the next time it loads), and books are simply skipped.
 */
import IndexedDBStorage from '../shared/IndexedDBStorage';
import { LookupSuggester } from './LookupSuggester';
import {
    LOOKUP_STORE_VERSION,
    lookupBookKey,
    lookupIndexKey,
    TKeyValueStorage,
    TLookupIndex,
} from './lookupStore';

// New Testament book ids (word-aligner-rcl's bibleHelpers has these too, but importing it loads its components)
const NT_BOOKS = new Set(['mat', 'mrk', 'luk', 'jhn', 'act', 'rom', '1co', '2co', 'gal', 'eph', 'php', 'col',
    '1th', '2th', '1ti', '2ti', 'tit', 'phm', 'heb', 'jas', '1pe', '2pe', '1jn', '2jn', '3jn', 'jud', 'rev']);

/** IndexedDB database and store the aligner saves its counts in */
export const ALIGNER_DB_NAME = 'app-state';
export const ALIGNER_DB_STORE = 'dataStore';

/**
 * name of the group a book's counts are saved in: the Bible and the book's testament
 * @param bibleId - unique Bible id, e.g. 'unfoldingWord/en/ult'
 * @param bookId - e.g. 'tit'
 * @returns e.g. 'unfoldingWord/en/ult_NT', or '' without a Bible or book
 */
export function getLookupGroupName(bibleId: string, bookId: string): string {
    if (!bibleId || !bookId) return '';
    const testament = NT_BOOKS.has(bookId.toLowerCase()) ? 'NT' : 'OT';
    return `${bibleId}_${testament}`;
}

/** the saved books of a group and their combined counts */
export interface TSavedLookupCounts {
    /** combined counts of every saved book (each counted once), or null if nothing is saved */
    counts: LookupSuggester | null;
    /** ids of the books included */
    bookIds: string[];
    /** SHA of each book's aligned USFM the counts were made from, to tell when they change */
    shas: { [bookId: string]: string };
}

let defaultStorage: Promise<TKeyValueStorage> | null = null;

/** the aligner's IndexedDB storage, opened once */
function getDefaultStorage(): Promise<TKeyValueStorage> {
    if (!defaultStorage) {
        const storage = new IndexedDBStorage(ALIGNER_DB_NAME, ALIGNER_DB_STORE);
        defaultStorage = storage.initialize().then(() => storage as TKeyValueStorage);
        defaultStorage.catch(() => {
            defaultStorage = null; // try again next time
        });
    }
    return defaultStorage;
}

/**
 * Reads the counts the aligner saved for a group and adds them together.
 * @param groupName - from getLookupGroupName
 * @param storage - where the counts are saved; defaults to the aligner's IndexedDB storage
 */
export async function loadSavedLookupCounts(groupName: string, storage?: TKeyValueStorage): Promise<TSavedLookupCounts> {
    const empty: TSavedLookupCounts = { counts: null, bookIds: [], shas: {} };
    if (!groupName) return empty;
    const store = storage || await getDefaultStorage();
    const index = await store.getItem<TLookupIndex>(lookupIndexKey(groupName));
    if (!index || index.version !== LOOKUP_STORE_VERSION) return empty;

    const result: TSavedLookupCounts = { ...empty, shas: {} };
    for (const [bookId, entry] of Object.entries(index.books || {})) {
        // eslint-disable-next-line no-await-in-loop
        const data = await store.getItem<object>(lookupBookKey(groupName, bookId));
        if (!data) continue;
        const bookCounts = LookupSuggester.load(data);
        if (result.counts) {
            result.counts.addCounts(bookCounts, 1);
        } else {
            result.counts = bookCounts;
        }
        result.bookIds.push(bookId);
        result.shas[bookId] = entry?.sha || '';
    }
    return result;
}
