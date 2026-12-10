import { TTranslationMemoryType } from '@/common/classes';

/**
 * Creates a translation memory object for a single book.
 *
 * @param {string} bookId - The identifier for the book
 * @param {string} originalBibleBookUsfm - The USFM content for the original (source) Bible book
 * @param {string} targetBibleBookUsfm - The USFM content for the target Bible book
 * @returns {TTranslationMemoryType} A translation memory object with sourceUsfms and targetUsfms
 */
export function makeTranslationMemory(bookId: string, originalBibleBookUsfm: string, targetBibleBookUsfm: string): TTranslationMemoryType {
    const memory: TTranslationMemoryType = {
        sourceUsfms: {},
        targetUsfms: {}
    };

    if (bookId) {
        if (originalBibleBookUsfm) {
            memory.sourceUsfms = {
                [bookId]: originalBibleBookUsfm
            };
        }
        if (targetBibleBookUsfm) {
            memory.targetUsfms = {
                [bookId]: targetBibleBookUsfm
            };
        }
    }

    return memory;
}

/**
 * Retrieves the translation memory for a specific book from the provided translation memory object.
 *
 * @param {string} bookId - The identifier of the book for which the translation memory is being retrieved.
 * @param {TTranslationMemoryType} translationMemory - The translation memory object containing source and target USFMs.
 * @return {Object} An object containing `targetUsfm` and `sourceUsfm` for the specified book.
 */
export function getTranslationMemoryForBook(bookId: string, translationMemory: TTranslationMemoryType)  {
    let targetUsfm = null;
    let sourceUsfm = null;

    if (bookId) {
        targetUsfm = translationMemory?.targetUsfms?.[bookId] || null;
        sourceUsfm = translationMemory?.sourceUsfms?.[bookId] || null;
    }
    return {
        targetUsfm,
        sourceUsfm
    }
}
