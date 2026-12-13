import 'fake-indexeddb/auto';
import IndexedDBStorage from '../IndexedDBStorage';

let dbCount = 0;

async function makeStorage() {
    const storage = new IndexedDBStorage(`test-db-${++dbCount}`, 'dataStore');
    await storage.initialize();
    return storage;
}

describe('IndexedDBStorage.removeItemsWithPrefix', () => {
    test('deletes only keys with the prefix', async () => {
        const storage = await makeStorage();
        const keep = [
            'Tmodel_unfoldingWord/en/ult_OT_gen', // other testament
            'Tmodel_unfoldingWord/en/ust_NT_tit', // other Bible
            'lookup_index_unfoldingWord/en/ult_NT',
            'settings_unfoldingWord/en/ult_NT',
            'XTmodel_unfoldingWord/en/ult_NT_tit',
        ];
        const remove = [
            'Tmodel_unfoldingWord/en/ult_NT_1jn',
            'Tmodel_unfoldingWord/en/ult_NT_tit',
            'Tmodel_unfoldingWord/en/ult_NT_',
        ];
        for (const key of [...keep, ...remove]) await storage.setItem(key, 'x');

        const removed = await storage.removeItemsWithPrefix('Tmodel_unfoldingWord/en/ult_NT_');

        expect(removed).toBe(remove.length);
        for (const key of remove) expect(await storage.getItem(key)).toBeNull();
        for (const key of keep) expect(await storage.getItem(key)).toBe('x');
    });

    test('returns 0 when nothing matches, and for an empty prefix deletes nothing', async () => {
        const storage = await makeStorage();
        await storage.setItem('a', '1');
        expect(await storage.removeItemsWithPrefix('zzz')).toBe(0);
        expect(await storage.removeItemsWithPrefix('')).toBe(0);
        expect(await storage.getItem('a')).toBe('1');
    });
});
