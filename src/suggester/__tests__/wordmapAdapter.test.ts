import { Token } from 'wordmap-lexer';
import { Alignment, Ngram } from 'wordmap';
import { LookupSuggester } from '../LookupSuggester';
import { makeWordMapStyleSuggester, toIndexAlignments, toSourceTokens, toTargetTokens } from '../wordmapAdapter';
import { TAlignedVerse } from '../types';

const greek = [
    { text: 'Παῦλος', strong: 'G39720', lemma: 'Παῦλος', morph: 'Gr,N,,,,,NMS,' },
    { text: 'δοῦλος', strong: 'G14010', lemma: 'δοῦλος', morph: 'Gr,N,,,,,NMS,' },
    { text: 'Θεοῦ', strong: 'G23160', lemma: 'θεός', morph: 'Gr,N,,,,,GMS,' },
];
const english = ['Paul', 'a', 'servant', 'of', 'God'];

// tokens as SuggestingWordAligner builds them: new Token(word) with occurrence data
const sourceTokens = () => greek.map(w => new Token({ ...w, occurrence: 1, occurrences: 1 } as any));
const targetTokens = () => english.map(text => new Token({ text, occurrence: 1, occurrences: 1 } as any));

const history: TAlignedVerse = {
    source: greek.map(w => ({ ...w, occurrence: 1, occurrences: 1 })),
    target: english.map(text => ({ text, occurrence: 1, occurrences: 1 })),
    alignments: [[[0], [0]], [[1], [1, 2]], [[2], [3, 4]]],
};

const trainedEngine = () => {
    const engine = new LookupSuggester();
    engine.addVerse(history);
    engine.addVerse(history);
    return engine;
};

describe('wordmapAdapter', () => {
    test('converts tokens to engine tokens', () => {
        expect(toSourceTokens(sourceTokens())[2]).toEqual(
            { text: 'Θεοῦ', strong: 'G23160', lemma: 'θεός', morph: 'Gr,N,,,,,GMS,', occurrence: 1, occurrences: 1 });
        expect(toTargetTokens(targetTokens()).map(t => t.text)).toEqual(english);
    });

    test('returns predictions in the shape SuggestingWordAligner reads', () => {
        const suggester = makeWordMapStyleSuggester(trainedEngine());
        const src = sourceTokens();
        const tgt = targetTokens();
        const suggestions = suggester(src, tgt, 1, []);
        expect(suggestions).toHaveLength(1);

        // as in SuggestingWordAligner: (await asyncSuggester(...))[0].predictions
        const predictions = (suggestions[0] as any).predictions;
        const byFirstSource = new Map<string, string[]>();
        for (const p of predictions) {
            expect(p.alignment.sourceNgram.tokenLength).toBeGreaterThan(0);
            expect(typeof p.getScore('confidence')).toBe('number');
            byFirstSource.set(p.alignment.sourceNgram.tokens[0].toString(),
                p.alignment.targetNgram.tokens.map((t: any) => t.toString()));
        }
        expect(byFirstSource.get('Παῦλος')).toEqual(['Paul']);
        expect(byFirstSource.get('δοῦλος')).toEqual(['a', 'servant']);
        expect(byFirstSource.get('Θεοῦ')).toEqual(['of', 'God']);
    });

    test('reuses the caller\'s Token objects', () => {
        const suggester = makeWordMapStyleSuggester(trainedEngine());
        const src = sourceTokens();
        const tgt = targetTokens();
        const predictions = (suggester(src, tgt)[0] as any).predictions;
        const paul = predictions.find((p: any) => p.alignment.sourceNgram.tokens[0] === src[0]);
        expect(paul.alignment.targetNgram.tokens[0]).toBe(tgt[0]);
    });

    test('leaves the user\'s alignments alone', () => {
        const suggester = makeWordMapStyleSuggester(trainedEngine());
        const src = sourceTokens();
        const tgt = targetTokens();
        const manual = [new Alignment(new Ngram([src[0]]), new Ngram([tgt[0]]))];
        const predictions = (suggester(src, tgt, 1, manual)[0] as any).predictions;
        for (const p of predictions) {
            expect(p.alignment.sourceNgram.tokens).not.toContain(src[0]);
            expect(p.alignment.targetNgram.tokens).not.toContain(tgt[0]);
        }
    });

    test('ignores unaligned source words passed as manual alignments', () => {
        // after "clear", SuggestingWordAligner passes each source word as an alignment with no target
        const suggester = makeWordMapStyleSuggester(trainedEngine());
        const src = sourceTokens();
        const tgt = targetTokens();
        const cleared = src.map(t => new Alignment(new Ngram([t]), new Ngram([])));
        const predictions = (suggester(src, tgt, 1, cleared)[0] as any).predictions;
        expect(predictions.map((p: any) => p.alignment.sourceNgram.tokens[0].toString()))
            .toEqual(expect.arrayContaining(['Παῦλος', 'δοῦλος', 'Θεοῦ']));
    });

    test('maps manual alignments to indexes by text and occurrence', () => {
        const src = sourceTokens();
        const tgt = targetTokens();
        const manual = [new Alignment(new Ngram([src[2]]), new Ngram([tgt[3], tgt[4]]))];
        expect(toIndexAlignments(manual, toSourceTokens(src), toTargetTokens(tgt))).toEqual([[[2], [3, 4]]]);
    });

    test('returns an empty suggestion without history', () => {
        const suggester = makeWordMapStyleSuggester(new LookupSuggester());
        expect((suggester(sourceTokens(), targetTokens())[0] as any).predictions).toEqual([]);
    });
});
