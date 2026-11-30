import { toAlignedVerse } from '../fromTrainingData';

const w = (text: string, extra: object = {}) => ({ type: 'word', text, occurrence: 1, occurrences: 1, ...extra });

describe('toAlignedVerse', () => {
    test('maps alignment words to verse indexes', () => {
        const verse = toAlignedVerse({
            sourceVerse: [w('Παῦλος', { strong: 'G39720', lemma: 'Παῦλος' }), w('δοῦλος')],
            targetVerse: [w('Paul'), w('a'), w('servant')],
            alignments: [
                { sourceNgram: [w('Παῦλος')], targetNgram: [w('Paul')] },
                { sourceNgram: [w('δοῦλος')], targetNgram: [w('a'), w('servant')] },
            ],
        });
        expect(verse?.alignments).toEqual([[[0], [0]], [[1], [1, 2]]]);
        expect(verse?.source[0]).toEqual(
            { text: 'Παῦλος', strong: 'G39720', lemma: 'Παῦλος', morph: undefined, occurrence: 1, occurrences: 1 });
    });

    test('accepts word or text and string occurrences', () => {
        const verse = toAlignedVerse({
            sourceVerse: [w('Θεοῦ', { occurrence: '1', occurrences: '2' }), w('Θεοῦ', { occurrence: '2', occurrences: '2' })],
            targetVerse: [w('God'), w('and'), w('God', { occurrence: 2, occurrences: 2 })],
            alignments: [{ sourceNgram: [{ word: 'Θεοῦ', occurrence: 2 }], targetNgram: [{ text: 'God', occurrence: '2' }] }],
        });
        expect(verse?.alignments).toEqual([[[1], [2]]]);
    });

    test('counts occurrences when verse words have none', () => {
        // the hook's source verse words carry no occurrence, but its alignment words do
        const bare = (text: string) => ({ type: 'word', text });
        const verse = toAlignedVerse({
            sourceVerse: [bare('καὶ'), bare('Θεοῦ'), bare('καὶ')],
            targetVerse: [w('and'), w('God')],
            alignments: [{ sourceNgram: [w('καὶ', { occurrence: 2, occurrences: 2 })], targetNgram: [w('and')] }],
        });
        expect(verse?.source.map(t => [t.occurrence, t.occurrences])).toEqual([[1, 2], [1, 1], [2, 2]]);
        expect(verse?.alignments).toEqual([[[2], [0]]]);
    });

    test('returns null without usable alignments', () => {
        expect(toAlignedVerse({ sourceVerse: [w('Θεοῦ')], targetVerse: [w('God')], alignments: [] })).toBeNull();
        expect(toAlignedVerse({
            sourceVerse: [w('Θεοῦ')], targetVerse: [w('God')],
            alignments: [{ sourceNgram: [w('Θεοῦ')], targetNgram: [] }],
        })).toBeNull();
    });
});
