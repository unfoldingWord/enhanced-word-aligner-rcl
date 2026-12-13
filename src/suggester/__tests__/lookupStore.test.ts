import { LookupSuggester } from '../LookupSuggester';
import {
    buildBookCounts, LOOKUP_STORE_VERSION, LookupStore, lookupBookKey, lookupIndexKey, TKeyValueStorage,
} from '../lookupStore';
import { TAlignedVerse, TSourceToken, TTargetToken } from '../types';

const src = (text: string, strong: string, lemma: string, morph = ''): TSourceToken =>
    ({ text, strong, lemma, morph, occurrence: 1, occurrences: 1 });
const tgt = (words: string): TTargetToken[] => {
    const list = words.split(' ');
    return list.map((text, i) => ({
        text,
        occurrence: list.slice(0, i + 1).filter(w => w === text).length,
        occurrences: list.filter(w => w === text).length,
    }));
};

const PAUL = src('Παῦλος', 'G39720', 'Παῦλος', 'Gr,N,,,,,NMS,');
const SERVANT = src('δοῦλος', 'G14010', 'δοῦλος', 'Gr,N,,,,,NMS,');
const GOD = src('Θεοῦ', 'G23160', 'θεός', 'Gr,N,,,,,GMS,');
const THE = src('τοῦ', 'G35880', 'ὁ', 'Gr,EA,,,,GMS,');
const LORD = src('Κυρίου', 'G29620', 'κύριος', 'Gr,N,,,,,GMS,');

// book A: "Paul, a servant of God"; "of the Lord" with a two-word source group
const bookA: TAlignedVerse[] = [
    { source: [PAUL, SERVANT, GOD], target: tgt('Paul a servant of God'), alignments: [[[0], [0]], [[1], [1, 2]], [[2], [3, 4]]] },
    { source: [THE, LORD], target: tgt('of the Lord'), alignments: [[[0, 1], [0, 1, 2]]] },
];
// book B: different counts for the same words, and an incomplete verse
const bookB: TAlignedVerse[] = [
    { source: [SERVANT, GOD], target: tgt('slave of God'), alignments: [[[0], [0]], [[1], [1, 2]]] },
    { source: [PAUL, LORD], target: tgt('Paul Lord Jesus'), alignments: [[[0], [0]]] },
];

/** in-memory storage like IndexedDBStorage, cloning values the way IndexedDB does */
function memoryStorage(): TKeyValueStorage & { data: Map<string, any> } {
    const data = new Map<string, any>();
    return {
        data,
        async getItem(key) { return data.has(key) ? structuredClone(data.get(key)) : null; },
        async setItem(key, value) { data.set(key, structuredClone(value)); },
        async removeItem(key) { data.delete(key); },
    };
}

/** serialized counts with keys sorted, so tables built in a different order compare equal */
function canonical(engine: LookupSuggester) {
    const sortDeep = (v: any): any => {
        if (Array.isArray(v)) return [...v].sort();
        if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortDeep(v[k])]));
        return v;
    };
    const { options, ...counts } = engine.serialize() as any;
    return sortDeep(counts);
}

describe('LookupSuggester.addCounts', () => {
    test('adding per-book tables equals building from all verses', () => {
        const merged = new LookupSuggester();
        merged.addCounts(buildBookCounts(bookA));
        merged.addCounts(buildBookCounts(bookB));
        expect(canonical(merged)).toEqual(canonical(buildBookCounts([...bookA, ...bookB])));
    });

    test('subtracting a book equals never adding it', () => {
        const merged = buildBookCounts([...bookA, ...bookB]);
        merged.addCounts(buildBookCounts(bookA), -1);
        expect(canonical(merged)).toEqual(canonical(buildBookCounts(bookB)));
        expect(merged.groupKeys.size).toBe(0); // the source group only occurred in book A
    });
});

describe('LookupStore', () => {
    test('saves per book and loads them back combined', async () => {
        const storage = memoryStorage();
        const store = new LookupStore(storage, 'g');
        await store.setBook('a', buildBookCounts(bookA), { sha: 'A1', alignedVerses: 2 });
        await store.setBook('b', buildBookCounts(bookB), { sha: 'B1', alignedVerses: 2 });

        const reloaded = new LookupStore(storage, 'g');
        expect((await reloaded.load()).sort()).toEqual(['a', 'b']);
        expect(canonical(reloaded.combined)).toEqual(canonical(buildBookCounts([...bookA, ...bookB])));
        expect(reloaded.needsUpdate('a', 'A1')).toBe(false);
        expect(reloaded.needsUpdate('a', 'A2')).toBe(true);
        expect(reloaded.needsUpdate('c', 'C1')).toBe(true);
    });

    test('replacing a book subtracts its old counts', async () => {
        const store = new LookupStore(memoryStorage(), 'g');
        await store.setBook('a', buildBookCounts(bookA), { sha: 'A1', alignedVerses: 2 });
        await store.setBook('b', buildBookCounts(bookB), { sha: 'B1', alignedVerses: 2 });
        await store.setBook('a', buildBookCounts(bookA.slice(0, 1)), { sha: 'A2', alignedVerses: 1 });
        expect(canonical(store.combined)).toEqual(canonical(buildBookCounts([bookA[0], ...bookB])));
    });

    test('removing a book removes its counts and storage', async () => {
        const storage = memoryStorage();
        const store = new LookupStore(storage, 'g');
        await store.setBook('a', buildBookCounts(bookA), { sha: 'A1', alignedVerses: 2 });
        await store.setBook('b', buildBookCounts(bookB), { sha: 'B1', alignedVerses: 2 });
        expect(await store.removeBook('a')).toBe(true);
        expect(await store.removeBook('a')).toBe(false);
        expect(canonical(store.combined)).toEqual(canonical(buildBookCounts(bookB)));
        expect(storage.data.has(lookupBookKey('g', 'a'))).toBe(false);
        expect(Object.keys(storage.data.get(lookupIndexKey('g')).books)).toEqual(['b']);
    });

    test('overlapping saves of the same book count it once', async () => {
        const store = new LookupStore(memoryStorage(), 'g');
        await Promise.all([
            store.setBook('a', buildBookCounts(bookA), { sha: 'A1', alignedVerses: 2 }),
            store.setBook('a', buildBookCounts(bookA), { sha: 'A1', alignedVerses: 2 }),
        ]);
        expect(canonical(store.combined)).toEqual(canonical(buildBookCounts(bookA)));
    });

    test('discards saved tables of another version', async () => {
        const storage = memoryStorage();
        const old = new LookupStore(storage, 'g');
        await old.setBook('a', buildBookCounts(bookA), { sha: 'A1', alignedVerses: 2 });
        storage.data.get(lookupIndexKey('g')).version = LOOKUP_STORE_VERSION - 1;

        const store = new LookupStore(storage, 'g');
        expect(await store.load()).toEqual([]);
        expect(store.combined.verseCount).toBe(0);
        expect(storage.data.size).toBe(0);
        expect(store.needsUpdate('a', 'A1')).toBe(true);
    });

    test('groups are kept apart', async () => {
        const storage = memoryStorage();
        await new LookupStore(storage, 'g1').setBook('a', buildBookCounts(bookA), { sha: 'A1', alignedVerses: 2 });
        expect(await new LookupStore(storage, 'g2').load()).toEqual([]);
    });
});

describe('LookupStore.updateVerse', () => {
    // verse 1 of book A realigned: "a servant" now goes with Paul's neighbor only as "servant"
    const editedA0: TAlignedVerse = { ...bookA[0], alignments: [[[0], [0]], [[1], [2]], [[2], [3, 4]]] };

    async function savedStore() {
        const storage = memoryStorage();
        const store = new LookupStore(storage, 'g');
        await store.setBook('a', buildBookCounts(bookA), { sha: 'A1', alignedVerses: 2 });
        await store.setBook('b', buildBookCounts(bookB), { sha: 'B1', alignedVerses: 2 });
        return { storage, store };
    }

    test('counts the changed verse in place of its saved version', async () => {
        const { store } = await savedStore();
        await store.updateVerse('a', '1:1', editedA0, bookA[0]);
        expect(canonical(store.combined)).toEqual(canonical(buildBookCounts([editedA0, bookA[1], ...bookB])));
        expect(store.liveVerseCount()).toBe(1);
    });

    test('later changes replace earlier ones, and the first original is kept', async () => {
        const { store } = await savedStore();
        await store.updateVerse('a', '1:1', editedA0, bookA[0]);
        // the host passes the edited verse back as the verse shown; it must not be taken as the original
        await store.updateVerse('a', '1:1', bookA[0], editedA0);
        expect(canonical(store.combined)).toEqual(canonical(buildBookCounts([...bookA, ...bookB])));
    });

    test('a verse with no alignment left takes its counts out', async () => {
        const { store } = await savedStore();
        await store.updateVerse('a', '1:1', null, bookA[0]);
        expect(canonical(store.combined)).toEqual(canonical(buildBookCounts([bookA[1], ...bookB])));
    });

    test('a newly aligned verse is added', async () => {
        const { store } = await savedStore();
        const fresh: TAlignedVerse = { source: [GOD], target: tgt('God'), alignments: [[[0], [0]]] };
        await store.updateVerse('a', '2:1', fresh, null);
        expect(canonical(store.combined)).toEqual(canonical(buildBookCounts([...bookA, ...bookB, fresh])));
    });

    test('nothing is subtracted for a book without saved counts', async () => {
        const { store } = await savedStore();
        await store.updateVerse('c', '1:1', editedA0, bookA[0]);
        expect(canonical(store.combined)).toEqual(canonical(buildBookCounts([...bookA, ...bookB, editedA0])));
    });

    test('saving the book again replaces the session changes exactly', async () => {
        const { store } = await savedStore();
        await store.updateVerse('a', '1:1', editedA0, bookA[0]);
        await store.setBook('a', buildBookCounts([editedA0, bookA[1]]), { sha: 'A2', alignedVerses: 2 });
        expect(canonical(store.combined)).toEqual(canonical(buildBookCounts([editedA0, bookA[1], ...bookB])));
        expect(store.liveVerseCount()).toBe(0);
    });

    test('removing the book removes its session changes too', async () => {
        const { store } = await savedStore();
        await store.updateVerse('a', '1:1', editedA0, bookA[0]);
        await store.removeBook('a');
        expect(canonical(store.combined)).toEqual(canonical(buildBookCounts(bookB)));
    });

    test('nothing is saved', async () => {
        const { storage, store } = await savedStore();
        const before = structuredClone([...storage.data]);
        await store.updateVerse('a', '1:1', editedA0, bookA[0]);
        expect([...storage.data]).toEqual(before);
    });
});

describe('LookupStore current book weight', () => {
    /** counts of the verses given, with verseCount set to the real number of verses */
    const expected = (verses: TAlignedVerse[], realVerses: number) => {
        const e = buildBookCounts(verses);
        e.verseCount = realVerses;
        return canonical(e);
    };
    const twoBooks = async (weight = 2) => {
        const store = new LookupStore(memoryStorage(), 'g', {}, weight);
        await store.setBook('a', buildBookCounts(bookA), { sha: '1', alignedVerses: 2 });
        await store.setBook('b', buildBookCounts(bookB), { sha: '2', alignedVerses: 2 });
        return store;
    };

    test('the current book counts twice; the verse count stays real', async () => {
        const store = await twoBooks();
        await store.setCurrentBook('a');
        expect(canonical(store.combined)).toEqual(expected([...bookA, ...bookA, ...bookB], 4));
        expect(store.combined.verseCount).toBe(4);
    });

    test('changing the current book moves the weight', async () => {
        const store = await twoBooks();
        await store.setCurrentBook('a');
        await store.setCurrentBook('b');
        expect(canonical(store.combined)).toEqual(expected([...bookA, ...bookB, ...bookB], 4));
        await store.setCurrentBook(null);
        expect(canonical(store.combined)).toEqual(expected([...bookA, ...bookB], 4));
    });

    test('saving, changing a verse of, and removing the current book keep the weight right', async () => {
        const store = await twoBooks();
        await store.setCurrentBook('a');
        const changed: TAlignedVerse = { ...bookA[0], alignments: [[[0], [0]], [[1], [1, 2]]] };
        await store.updateVerse('a', '1:1', changed, bookA[0]);
        expect(canonical(store.combined)).toEqual(expected([changed, bookA[1], changed, bookA[1], ...bookB], 4));
        await store.setBook('a', buildBookCounts(bookA), { sha: '3', alignedVerses: 2 });
        expect(canonical(store.combined)).toEqual(expected([...bookA, ...bookA, ...bookB], 4));
        await store.removeBook('a');
        expect(canonical(store.combined)).toEqual(expected(bookB, 2));
    });

    test('a session change made before the book becomes current is weighed when it does', async () => {
        const store = await twoBooks();
        const changed: TAlignedVerse = { ...bookB[0], alignments: [[[0], [0]]] };
        await store.updateVerse('b', '1:1', changed, bookB[0]);
        await store.setCurrentBook('b');
        expect(canonical(store.combined)).toEqual(expected([...bookA, changed, bookB[1], changed, bookB[1]], 4));
        await store.setCurrentBook('a');
        expect(canonical(store.combined)).toEqual(expected([...bookA, ...bookA, changed, bookB[1]], 4));
    });

    test('weight 1 changes nothing', async () => {
        const store = await twoBooks(1);
        await store.setCurrentBook('a');
        expect(canonical(store.combined)).toEqual(expected([...bookA, ...bookB], 4));
    });
});
