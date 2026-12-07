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
