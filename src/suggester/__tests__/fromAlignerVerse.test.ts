import usfm from 'usfm-js';
import { AlignmentHelpers, groupDataHelpers } from 'word-aligner-rcl';
import Book from '@/shared/Book';
import Group from '@/shared/Group';
import { fromAlignerVerse, toAlignedVerse } from '../fromTrainingData';
import { buildBookCounts } from '../lookupStore';
import { LookupSuggester } from '../LookupSuggester';

const translationMemory = require('../../__tests__/fixtures/alignments/full_books/translationMemory.json');

/** serialized counts with keys sorted, so tables compare equal regardless of order */
function canonical(engine: LookupSuggester) {
    const sortDeep = (v: any): any => {
        if (Array.isArray(v)) return [...v].sort();
        if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortDeep(v[k])]));
        return v;
    };
    const { options, ...counts } = engine.serialize() as any;
    return sortDeep(counts);
}

const toJson = (text: string) => usfm.toJSON(text, { convertToInt: ['occurrence', 'occurrences'] });

/** each verse's alignment data the way the hook makes counts from USFM (parseTargetBooks + Group.addSourceUsfm) */
function hookVerses(bookId: string): { [ref: string]: any } {
    const targetJson = toJson(translationMemory.targetUsfms[bookId]);
    const book = new Book({ chapters: {}, filename: bookId, toc3Name: bookId, targetUsfmBook: null, sourceUsfmBook: null })
        .addTargetUsfm({ filename: bookId, usfm_book: targetJson, toc3Name: bookId });
    const usfm_json = { [bookId]: toJson(translationMemory.sourceUsfms[bookId]) };
    const { newGroup } = new Group({ [bookId]: book }).addSourceUsfm({ usfm_json, isResourceSelected: () => true, group_name: 'g' });
    const { alignments } = newGroup.books[bookId].getAlignmentDataAndCorpusForTrainingOrTesting({ forTesting: false, getCorpus: false });
    return alignments;
}

/** a verse as SuggestingWordAligner gets it from the host (the demo's getAlignmentData) */
function alignerVerse(bookId: string, ref: string) {
    const [chapter, verse] = ref.split(':');
    const target = groupDataHelpers.getVerseUSFM(toJson(translationMemory.targetUsfms[bookId]).chapters, chapter, verse);
    const source = groupDataHelpers.getVerseUSFM(toJson(translationMemory.sourceUsfms[bookId]).chapters, chapter, verse);
    return AlignmentHelpers.parseUsfmToWordAlignerData(target, source);
}

describe('fromAlignerVerse', () => {
    // a verse's counts must be the same from the aligner as from USFM, so they can be subtracted exactly
    test.each(['tit', 'jas'])('gives the same counts as the USFM path for every verse of %s', (bookId) => {
        const verses = hookVerses(bookId);
        const refs = Object.keys(verses);
        expect(refs.length).toBeGreaterThan(40);
        const differ: string[] = [];
        let aligned = 0;
        for (const ref of refs) {
            const fromUsfm = toAlignedVerse(verses[ref]);
            const { verseAlignments, targetWords } = alignerVerse(bookId, ref);
            const fromAligner = fromAlignerVerse(verseAlignments, targetWords);
            const a = canonical(buildBookCounts(fromUsfm ? [fromUsfm] : []));
            const b = canonical(buildBookCounts(fromAligner ? [fromAligner] : []));
            if (fromAligner) aligned++;
            if (JSON.stringify(a) !== JSON.stringify(b)) differ.push(ref);
        }
        expect(differ).toEqual([]);
        expect(aligned).toBeGreaterThan(refs.length * 0.9); // not passing because the verses are empty
    });

    test('leaves out suggestions the user has not accepted', () => {
        const { verseAlignments, targetWords } = alignerVerse('tit', '1:1');
        const all = fromAlignerVerse(verseAlignments, targetWords)!;
        const marked = verseAlignments.map((a: any, i: number) => (i === 0 ? { ...a, isSuggestion: true } : a));
        const some = fromAlignerVerse(marked, targetWords)!;
        expect(some.alignments.length).toBe(all.alignments.length - 1);
        // the verse's words are all still there, so it is still a full verse
        expect(some.source.length).toBe(all.source.length);
        expect(some.target.length).toBe(all.target.length);
    });

    test('keys a source group in verse order, whatever order the card lists it in', () => {
        const src = (text: string, index: number) => ({ text, index, strong: text, lemma: text, morph: '', occurrence: 1, occurrences: 1 });
        const tgt = (text: string, index: number) => ({ text, index, occurrence: 1, occurrences: 1 });
        const targetWords = [tgt('of', 0), tgt('the', 1), tgt('law', 2)];
        const forward = fromAlignerVerse([{ sourceNgram: [src('τοῦ', 0), src('νόμου', 1)], targetNgram: targetWords }], targetWords)!;
        const reversed = fromAlignerVerse([{ sourceNgram: [src('νόμου', 1), src('τοῦ', 0)], targetNgram: targetWords }], targetWords)!;
        expect(canonical(buildBookCounts([reversed]))).toEqual(canonical(buildBookCounts([forward])));
    });

    test('returns null when nothing is aligned by the user', () => {
        const { verseAlignments, targetWords } = alignerVerse('tit', '1:1');
        const suggestedOnly = verseAlignments.map((a: any) => ({ ...a, isSuggestion: true }));
        expect(fromAlignerVerse(suggestedOnly, targetWords)).toBeNull();
    });
});
