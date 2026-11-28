/**
 * WordMap baseline: trains with the app's own createTrainedWordAlignerModel and its default
 * settings (n-gram lengths 3/5, 1000 train steps, maxComplexity 100,000 NT / 50,000 OT), as decided
 * in plans/alignment-suggester-rewrite.md Phase 0.
 */
import { Token } from 'wordmap-lexer';
import { updateTokenLocations } from 'uw-wordmapbooster';
import { createTrainedWordAlignerModel } from '../src/workers/utils/AlignmentTrainerUtils';
import { DEFAULT_MAX_COMPLEXITY, DEFAULT_MAX_COMPLEXITY_OT } from '../src/common/constants';
import { TAlignedVerse, TIndexAlignment } from '../src/suggester/types';
import { TRefVerse } from './evalUtils';

const toWord = (t: any) => ({
    type: 'word', text: t.text, occurrence: t.occurrence, occurrences: t.occurrences,
    strong: t.strong, lemma: t.lemma, morph: t.morph,
});

/**
 * key format the trimming code expects: verses of the current book start with `${bookId} `,
 * everything else must not
 */
const keyFor = (v: TRefVerse, current: { project: string; bookId: string }) =>
    (v.project === current.project ? `${v.bookId} ${v.ref}` : `${v.project} ${v.ref}`);

export interface TWordMapRun {
    suggest: (verse: TAlignedVerse) => TIndexAlignment[];
    trainedVerses: number;
    trimmedVerses: number;
    trainSeconds: number;
}

export async function trainWordMap(
    train: TRefVerse[], test: TRefVerse[], current: { project: string; bookId: string }, isNT: boolean,
): Promise<TWordMapRun> {
    const alignments: any = {};
    for (const v of train) {
        alignments[keyFor(v, current)] = {
            sourceVerse: v.verse.source.map(toWord),
            targetVerse: v.verse.target.map(toWord),
            alignments: v.verse.alignments.map(([s, t]) => ({
                sourceNgram: s.map(i => toWord(v.verse.source[i])),
                targetNgram: t.map(i => toWord(v.verse.target[i])),
            })),
        };
    }
    // the app adds the book's unaligned verses as corpus; the test verses are unaligned here
    const corpus: any = {};
    for (const v of test) {
        corpus[keyFor(v, current)] = {
            sourceTokens: v.verse.source.map(toWord),
            targetTokens: v.verse.target.map(toWord),
        };
    }
    const [chapter, verse] = (test[0]?.ref || '1:1').split(':');
    const start = Date.now();
    const result = await createTrainedWordAlignerModel(null as any, {
        alignments,
        corpus,
        config: {} as any,
        contextId: { reference: { bookId: current.bookId, chapter, verse } } as any,
        maxComplexity: isNT ? DEFAULT_MAX_COMPLEXITY : DEFAULT_MAX_COMPLEXITY_OT,
    } as any, () => {});
    const trainSeconds = (Date.now() - start) / 1000;
    const model: any = result.wordAlignerModel;
    const booksCount = result.trainingInfo?.alignmentMemoryVerseCounts?.trained?.booksCount || {};
    const trainedVerses = Object.values(booksCount).reduce((a: number, b: any) => a + b, 0) as number;

    const suggest = (v: TAlignedVerse): TIndexAlignment[] => {
        const src = v.source.map(t => new Token(toWord(t) as any));
        const tgt = v.target.map(t => new Token(toWord(t) as any));
        updateTokenLocations(src);
        updateTokenLocations(tgt);
        const suggestions = model.predict(src, tgt, 1, []);
        const out: TIndexAlignment[] = [];
        for (const p of suggestions?.[0]?.predictions || []) {
            const s = p.alignment.sourceNgram.getTokens().map((t: any) => t.position);
            const t = p.alignment.targetNgram.getTokens().map((t: any) => t.position);
            if (s.length && t.length) out.push([s, t]);
        }
        return out;
    };

    return {
        suggest,
        trainedVerses,
        trimmedVerses: Object.keys(alignments).length - trainedVerses,
        trainSeconds,
    };
}
