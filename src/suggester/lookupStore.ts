/**
 * Phase 3 of plans/alignment-suggester-rewrite.md: saves the lookup engine's counts per book, in place
 * of the full USFM alignment history.
 *
 * For each group (Bible + testament) the storage holds:
 *   - an index: format version, and for each book the SHA of its aligned USFM and its verse counts;
 *   - one count table per book (LookupSuggester.serialize()).
 * In memory there is only the combined table. Replacing or deleting a book subtracts its saved counts
 * and adds the new ones, so nothing is rebuilt from the other books.
 *
 * When LOOKUP_STORE_VERSION changes, the saved tables are thrown away and rebuilt from the books the
 * host app loads next (the host app holds the real USFM, so the saved counts are only a cache).
 */
import { LookupSuggester, TLookupSuggesterOptions } from './LookupSuggester';
import { TAlignedVerse } from './types';

/**
 * bump when the saved count format or the way counts are made changes
 * 2: target words in Arabic script are saved without vowel marks (normalizeTarget)
 */
export const LOOKUP_STORE_VERSION = 2;

/** the subset of IndexedDBStorage this module uses */
export interface TKeyValueStorage {
    getItem<T>(key: string): Promise<T | null>;
    setItem<T>(key: string, value: T): Promise<void>;
    removeItem?(key: string): Promise<void>;
}

export interface TLookupBookEntry {
    /** SHA of the book's aligned (target) USFM the counts were made from */
    sha: string;
    /** aligned verses counted */
    alignedVerses: number;
    /** verse statistics for display (Book.getVerseCounts) */
    verseCounts?: any;
    savedAt: string;
}

export interface TLookupIndex {
    version: number;
    books: { [bookId: string]: TLookupBookEntry };
}

export const lookupIndexKey = (groupName: string) => `lookup_index_${groupName}`;
export const lookupBookKey = (groupName: string, bookId: string) => `lookup_book_${groupName}_${bookId}`;

/** builds one book's count table */
export function buildBookCounts(verses: TAlignedVerse[]): LookupSuggester {
    const engine = new LookupSuggester();
    verses.forEach(v => engine.addVerse(v));
    return engine;
}

export class LookupStore {
    readonly groupName: string;
    /** the combined counts of all saved books; suggestions come from this */
    readonly combined: LookupSuggester;
    index: TLookupIndex = { version: LOOKUP_STORE_VERSION, books: {} };
    private storage: TKeyValueStorage;
    /** mutating calls run one at a time, so overlapping loads can't count a book twice */
    private queue: Promise<any> = Promise.resolve();

    constructor(storage: TKeyValueStorage, groupName: string, options: Partial<TLookupSuggesterOptions> = {}) {
        this.storage = storage;
        this.groupName = groupName;
        this.combined = new LookupSuggester(options);
    }

    private run<T>(fn: () => Promise<T>): Promise<T> {
        const next = this.queue.then(fn, fn);
        this.queue = next.catch(() => undefined);
        return next;
    }

    /**
     * Reads the saved index and adds every saved book to the combined table. A saved index with another
     * version is discarded along with its book tables.
     * @returns ids of the books loaded
     */
    load(): Promise<string[]> {
        return this.run(async () => {
            const saved = await this.storage.getItem<TLookupIndex>(lookupIndexKey(this.groupName));
            if (!saved) return [];
            if (saved.version !== LOOKUP_STORE_VERSION) {
                console.log(`LookupStore.load - ${this.groupName}: saved version ${saved.version}, need ${LOOKUP_STORE_VERSION}, discarding`);
                for (const bookId of Object.keys(saved.books || {})) {
                    await this.remove(lookupBookKey(this.groupName, bookId));
                }
                await this.remove(lookupIndexKey(this.groupName));
                return [];
            }
            const loaded: string[] = [];
            for (const [bookId, entry] of Object.entries(saved.books || {})) {
                const data = await this.storage.getItem<object>(lookupBookKey(this.groupName, bookId));
                if (!data) continue; // index entry without its table: drop it, the book is reloaded later
                this.combined.addCounts(LookupSuggester.load(data));
                this.index.books[bookId] = entry;
                loaded.push(bookId);
            }
            if (loaded.length !== Object.keys(saved.books || {}).length) await this.saveIndex();
            return loaded;
        });
    }

    /** true unless the book was saved from USFM with this SHA */
    needsUpdate(bookId: string, sha: string): boolean {
        return this.index.books[bookId]?.sha !== sha;
    }

    /** saves a book's counts, replacing any saved before */
    setBook(bookId: string, counts: LookupSuggester, entry: Omit<TLookupBookEntry, 'savedAt'>): Promise<void> {
        return this.run(async () => {
            await this.subtractSaved(bookId);
            await this.storage.setItem(lookupBookKey(this.groupName, bookId), counts.serialize());
            this.combined.addCounts(counts);
            this.index.books[bookId] = { ...entry, savedAt: new Date().toISOString() };
            await this.saveIndex();
        });
    }

    /** removes a book's counts */
    removeBook(bookId: string): Promise<boolean> {
        return this.run(async () => {
            if (!this.index.books[bookId]) return false;
            await this.subtractSaved(bookId);
            await this.remove(lookupBookKey(this.groupName, bookId));
            delete this.index.books[bookId];
            await this.saveIndex();
            return true;
        });
    }

    /** waits for pending saves */
    flush(): Promise<void> {
        return this.run(async () => undefined);
    }

    bookIds(): string[] {
        return Object.keys(this.index.books);
    }

    private async subtractSaved(bookId: string) {
        if (!this.index.books[bookId]) return;
        const old = await this.storage.getItem<object>(lookupBookKey(this.groupName, bookId));
        if (old) this.combined.addCounts(LookupSuggester.load(old), -1);
    }

    private saveIndex() {
        return this.storage.setItem(lookupIndexKey(this.groupName), this.index);
    }

    private async remove(key: string) {
        if (this.storage.removeItem) await this.storage.removeItem(key);
        else await this.storage.setItem(key, null);
    }
}
