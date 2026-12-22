import { LookupSuggester } from '../LookupSuggester';
import { buildBookCounts, LOOKUP_STORE_VERSION, LookupStore, lookupIndexKey, TKeyValueStorage } from '../lookupStore';
import { getLookupGroupName, loadSavedLookupCounts } from '../savedCounts';
import { TAlignedVerse, TSourceToken, TTargetToken } from '../types';

const src = (text: string, strong: string, lemma: string): TSourceToken =>
    ({ text, strong, lemma, morph: '', occurrence: 1, occurrences: 1 });
const tgt = (words: string): TTargetToken[] => words.split(' ').map(text => ({ text, occurrence: 1, occurrences: 1 }));

const PAUL = src('Παῦλος', 'G39720', 'Παῦλος');
const SERVANT = src('δοῦλος', 'G14010', 'δοῦλος');
const bookA: TAlignedVerse[] = [{ source: [PAUL, SERVANT], target: tgt('Paul a servant'), alignments: [[[0], [0]], [[1], [1, 2]]] }];
const bookB: TAlignedVerse[] = [{ source: [SERVANT], target: tgt('slave'), alignments: [[[0], [0]]] }];

function memoryStorage(): TKeyValueStorage & { data: Map<string, any> } {
    const data = new Map<string, any>();
    return {
        data,
        async getItem(key) { return data.has(key) ? structuredClone(data.get(key)) : null; },
        async setItem(key, value) { data.set(key, structuredClone(value)); },
        async removeItem(key) { data.delete(key); },
    };
}

const GROUP = 'unfoldingWord/en/ult_NT';

async function saveBooks(storage: TKeyValueStorage) {
    const store = new LookupStore(storage, GROUP);
    await store.setBook('tit', buildBookCounts(bookA), { sha: 'sha-tit', alignedVerses: 1 });
    await store.setBook('phm', buildBookCounts(bookB), { sha: 'sha-phm', alignedVerses: 1 });
    await store.flush();
}

describe('getLookupGroupName', () => {
    test('names the group by Bible and testament', () => {
        expect(getLookupGroupName('unfoldingWord/en/ult', 'tit')).toEqual('unfoldingWord/en/ult_NT');
        expect(getLookupGroupName('unfoldingWord/en/ult', 'gen')).toEqual('unfoldingWord/en/ult_OT');
        expect(getLookupGroupName('', 'tit')).toEqual('');
    });
});

describe('loadSavedLookupCounts', () => {
    test('adds the saved books together, each once', async () => {
        const storage = memoryStorage();
        await saveBooks(storage);
        const { counts, bookIds, shas } = await loadSavedLookupCounts(GROUP, storage);
        expect(bookIds.sort()).toEqual(['phm', 'tit']);
        expect(shas).toEqual({ tit: 'sha-tit', phm: 'sha-phm' });
        const expected = new LookupSuggester();
        expected.addCounts(buildBookCounts(bookA));
        expected.addCounts(buildBookCounts(bookB));
        expect(counts!.phraseCounts).toEqual(expected.phraseCounts);
        expect(counts!.phraseCounts.get('0|G14010')).toEqual(new Map([['a servant', 1], ['slave', 1]]));
    });

    test('returns nothing for an unknown group', async () => {
        expect(await loadSavedLookupCounts('other_NT', memoryStorage())).toEqual({ counts: null, bookIds: [], shas: {} });
    });

    test('ignores, and does not delete, a saved index of another version', async () => {
        const storage = memoryStorage();
        await saveBooks(storage);
        const index = await storage.getItem<any>(lookupIndexKey(GROUP));
        await storage.setItem(lookupIndexKey(GROUP), { ...index, version: LOOKUP_STORE_VERSION + 1 });
        const sizeBefore = storage.data.size;
        expect((await loadSavedLookupCounts(GROUP, storage)).counts).toBeNull();
        expect(storage.data.size).toEqual(sizeBefore);
    });
});
