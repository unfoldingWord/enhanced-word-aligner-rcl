import { buildCooccurrenceIndex, CooccurrenceIndex, cooccurrenceKey, withCooccurrence } from '../cooccurrence';
import { LookupSuggester } from '../LookupSuggester';
import { TSourceToken, TTargetToken } from '../types';

const src = (text: string, strong: string): TSourceToken => ({ text, strong, lemma: text, occurrence: 1, occurrences: 1 });
const tgt = (words: string): TTargetToken[] => words.split(' ').map(text => ({ text, occurrence: 1, occurrences: 1 }));

const GOD = src('Θεοῦ', 'G23160');
const LOVE = src('ἀγάπη', 'G00260');
const PEACE = src('εἰρήνη', 'G15150');

/** a small book: "God" and "love" each occur in several verses, always with the same target word */
function makeIndex(options = {}) {
    const index = new CooccurrenceIndex(options);
    index.addVerse([LOVE, GOD], tgt('love of God'));
    index.addVerse([GOD, PEACE], tgt('the peace of God'));
    index.addVerse([LOVE, PEACE], tgt('love and peace'));
    index.addVerse([GOD], tgt('God is'));
    return index;
}

describe('CooccurrenceIndex', () => {
    test('keys a source word by Strong\'s number without Hebrew prefixes', () => {
        expect(cooccurrenceKey({ text: 'x', strong: 'b:H3117', occurrence: 1, occurrences: 1 })).toBe('H3117');
        expect(cooccurrenceKey(GOD)).toBe('G23160');
    });

    test('scores over the other verses, not the current one', () => {
        const index = makeIndex();
        // God occurs in 3 verses and "god" in 3; leaving out the current verse: 2 together of 2 and 2
        expect(index.dice('G23160', 'god').dice).toBe(1);
        // "of" occurs with God in 2 verses, so only once besides the current verse
        expect(index.dice('G23160', 'of').dice).toBeLessThan(1);
        expect(index.dice('G23160', 'unknown').dice).toBe(0);
    });

    test('suggests a word for each source word without a suggestion', () => {
        const index = makeIndex();
        const out = index.extend([LOVE, GOD], tgt('love of God'), []);
        expect(out.find(a => a.source[0] === 0)?.target).toEqual([0]); // love
        expect(out.find(a => a.source[0] === 1)?.target).toEqual([2]); // God
        out.forEach(a => expect(a.confidence).toBeLessThanOrEqual(0.1));
    });

    test('keeps earlier suggestions and the words they and the user use', () => {
        const index = makeIndex();
        const earlier = [{ source: [0], target: [0], confidence: 0.9 }];
        const out = index.extend([LOVE, GOD], tgt('love of God'), earlier, [[[1], [2]]]);
        expect(out).toEqual(earlier); // love is taken, God is the user's, so nothing is added
    });

    test('with onlyUnseen, skips source words the history has seen', () => {
        const index = makeIndex({ onlyUnseen: true });
        const out = index.extend([LOVE, GOD], tgt('love of God'), [], [], t => t.strong !== 'G23160');
        expect(out.map(a => a.source[0])).toEqual([0]); // love only
    });

    test('by default, words the history has seen get a suggestion only when the pair scores high', () => {
        const isUnseen = (t: TSourceToken) => t.strong !== 'G23160'; // God has history, love has none
        const out = makeIndex().extend([LOVE, GOD], tgt('love of God'), [], [], isUnseen);
        expect(out.find(a => a.source[0] === 0)?.kind).toBe('cooc');
        expect(out.find(a => a.source[0] === 1)).toMatchObject({ target: [2], kind: 'coocKnown' });
        const strict = makeIndex({ knownMinScore: 1.1 }).extend([LOVE, GOD], tgt('love of God'), [], [], isUnseen);
        expect(strict.map(a => a.source[0])).toEqual([0]);
    });

    test('builds from source words and target text, including text with no word markers', () => {
        const index = buildCooccurrenceIndex([
            { sourceWords: [GOD], targetText: 'God,' },
            { sourceWords: [GOD], targetText: 'God is love.' },
            { sourceWords: [], targetText: 'skipped' },
            { sourceWords: [GOD], targetText: null },
        ]);
        expect(index.verseCount).toBe(2); // verses without source words or target text are skipped
        expect(index.targetVerses.get('god')?.size).toBe(2);
        expect(index.targetVerses.get('love')?.size).toBe(1);
    });

    test('works with the lookup engine, which goes first', () => {
        const lookup = new LookupSuggester({ fillGaps: false }); // gap filling would give God "of God" first
        lookup.addVerse({ source: [LOVE], target: tgt('love'), alignments: [[[0], [0]]] });
        const engine = withCooccurrence(lookup, makeIndex());
        const out = engine.suggest([LOVE, GOD], tgt('love of God'));
        expect(out.find(a => a.source[0] === 0)?.target).toEqual([0]); // from lookup
        expect(out.find(a => a.source[0] === 1)?.target).toEqual([2]); // from co-occurrence
    });
});
