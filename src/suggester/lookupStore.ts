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
 * Verses the user aligns in this session are counted at once (updateVerse), in memory only: the host app
 * saves them in its USFM, and the book's counts are made again from that when its SHA changes.
 *
 * When LOOKUP_STORE_VERSION changes, the saved tables are thrown away and rebuilt from the books the
 * host app loads next (the host app holds the real USFM, so the saved counts are only a cache).
 */
import { LookupSuggester, TLookupSuggesterOptions } from './LookupSuggester';
import { TAlignedVerse } from './types';

/**
 * bump when the saved count format or the way counts are made changes
 * 2: target words in Arabic script are saved without vowel marks (normalizeTarget)
 * 3: how often each word is aligned together with its next word (nextGrouped, nextSeen; for joinRate)
 */
export const LOOKUP_STORE_VERSION = 3;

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

/**
 * times the current book's counts are counted in the combined table, so its own alignments weigh more
 * than other books' (books of one Bible can be aligned in different styles). Measured in
 * plans/alignment-suggestions-improvement.md ("Later: meaning-based texts").
 */
export const OWN_BOOK_WEIGHT = 2;

export class LookupStore {
    readonly groupName: string;
    /** the combined counts of all saved books; suggestions come from this */
    readonly combined: LookupSuggester;
    index: TLookupIndex = { version: LOOKUP_STORE_VERSION, books: {} };
    private storage: TKeyValueStorage;
    /** mutating calls run one at a time, so overlapping loads can't count a book twice */
    private queue: Promise<any> = Promise.resolve();
    /**
     * verses changed in this session, by book and reference: the counts of the version the saved book
     * table has (taken out of the combined table) and of the version counted in its place
     */
    private live = new Map<string, { bookId: string, original: LookupSuggester | null, current: LookupSuggester | null }>();
    /** the book being aligned: its counts are in the combined table ownBookWeight times */
    private currentBook: string | null = null;
    readonly ownBookWeight: number;

    constructor(storage: TKeyValueStorage, groupName: string, options: Partial<TLookupSuggesterOptions> = {},
        ownBookWeight = OWN_BOOK_WEIGHT) {
        this.storage = storage;
        this.groupName = groupName;
        this.combined = new LookupSuggester(options);
        this.ownBookWeight = Math.max(1, Math.round(ownBookWeight));
    }

    /** times a book's counts are in the combined table */
    private weightOf(bookId: string): number {
        return bookId === this.currentBook ? this.ownBookWeight : 1;
    }

    /**
     * adds (sign 1) or subtracts (sign -1) counts `times` times. combined.verseCount counts each verse
     * once, whatever the weight: only the first time, and not at all for extra copies (extra true).
     */
    private addTimes(counts: LookupSuggester, sign: 1 | -1, times: number, extra = false) {
        for (let k = 0; k < times; k++) {
            const verses = this.combined.verseCount;
            this.combined.addCounts(counts, sign);
            if (k > 0 || extra) this.combined.verseCount = verses;
        }
    }

    /**
     * adds or subtracts a book's counts as the combined table has them (its saved table, with this
     * session's verse changes) `times` times (call inside run)
     */
    private async addBookTimes(bookId: string, sign: 1 | -1, times: number) {
        if (times <= 0) return;
        if (this.index.books[bookId]) {
            const saved = await this.storage.getItem<object>(lookupBookKey(this.groupName, bookId));
            if (saved) this.addTimes(LookupSuggester.load(saved), sign, times, true);
        }
        for (const entry of this.live.values()) {
            if (entry.bookId !== bookId) continue;
            if (entry.original) this.addTimes(entry.original, sign === 1 ? -1 : 1, times, true);
            if (entry.current) this.addTimes(entry.current, sign, times, true);
        }
    }

    /**
     * Sets the book being aligned, whose counts weigh ownBookWeight times in the combined table; the
     * previous one goes back to weighing once.
     */
    setCurrentBook(bookId: string | null): Promise<void> {
        return this.run(async () => {
            const next = bookId || null;
            if (next === this.currentBook) return;
            const extra = this.ownBookWeight - 1;
            if (this.currentBook) await this.addBookTimes(this.currentBook, -1, extra);
            this.currentBook = next;
            if (next) await this.addBookTimes(next, 1, extra);
        });
    }

    /** the book whose counts weigh more (setCurrentBook) */
    getCurrentBook(): string | null {
        return this.currentBook;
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
                this.index.books[bookId] = entry;
                this.addTimes(LookupSuggester.load(data), 1, this.weightOf(bookId));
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

    /**
     * Counts a verse the user changed in this session in place of the version counted before. Nothing is
     * saved: the host app saves the verse in its USFM, and the book is counted again when that loads.
     *
     * @param bookId - the verse's book
     * @param ref - the verse reference, e.g. "1:4"
     * @param current - the verse as it is now (null when the user has no alignment left in it)
     * @param original - the verse before this session's changes, as the book's saved counts have it.
     *   Used only the first time a verse changes, and only when the book has saved counts.
     */
    updateVerse(bookId: string, ref: string, current: TAlignedVerse | null, original: TAlignedVerse | null): Promise<void> {
        return this.run(async () => {
            const key = `${bookId} ${ref}`;
            const times = this.weightOf(bookId);
            let entry = this.live.get(key);
            if (!entry) {
                const counted = this.index.books[bookId] && original ? buildBookCounts([original]) : null;
                if (counted) this.addTimes(counted, -1, times);
                entry = { bookId, original: counted, current: null };
                this.live.set(key, entry);
            }
            if (entry.current) this.addTimes(entry.current, -1, times);
            entry.current = current ? buildBookCounts([current]) : null;
            if (entry.current) this.addTimes(entry.current, 1, times);
        });
    }

    /** number of verses changed in this session that are counted in memory only */
    liveVerseCount(): number {
        return this.live.size;
    }

    /** puts back the saved counts of a book's verses changed in this session (call inside run) */
    private revertLive(bookId: string) {
        const times = this.weightOf(bookId);
        for (const [key, entry] of this.live) {
            if (entry.bookId !== bookId) continue;
            if (entry.current) this.addTimes(entry.current, -1, times);
            if (entry.original) this.addTimes(entry.original, 1, times);
            this.live.delete(key);
        }
    }

    /** saves a book's counts, replacing any saved before */
    setBook(bookId: string, counts: LookupSuggester, entry: Omit<TLookupBookEntry, 'savedAt'>): Promise<void> {
        return this.run(async () => {
            this.revertLive(bookId);
            await this.subtractSaved(bookId);
            await this.storage.setItem(lookupBookKey(this.groupName, bookId), counts.serialize());
            this.addTimes(counts, 1, this.weightOf(bookId));
            this.index.books[bookId] = { ...entry, savedAt: new Date().toISOString() };
            await this.saveIndex();
        });
    }

    /** removes a book's counts */
    removeBook(bookId: string): Promise<boolean> {
        return this.run(async () => {
            this.revertLive(bookId);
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
        if (old) this.addTimes(LookupSuggester.load(old), -1, this.weightOf(bookId));
    }

    private saveIndex() {
        return this.storage.setItem(lookupIndexKey(this.groupName), this.index);
    }

    private async remove(key: string) {
        if (this.storage.removeItem) await this.storage.removeItem(key);
        else await this.storage.setItem(key, null);
    }
}
