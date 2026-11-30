/**
 * Phase 1 of plans/alignment-suggester-rewrite.md: makes an ISuggesterEngine usable as the
 * `suggester` prop of word-aligner-rcl's SuggestingWordAligner.
 *
 * SuggestingWordAligner calls `suggester(sourceTokens, targetTokens, maxSuggestions, manualAlignments)`
 * with wordmap-lexer Tokens and wordmap Alignments, and reads only:
 *   result[0].predictions
 *   prediction.alignment.sourceNgram.tokens / targetNgram.tokens (and .tokenLength)
 *   prediction.getScore('confidence')
 * It matches a prediction to a source word by its first source token's text and occurrence, so the
 * predictions here reuse the caller's own Token objects. Source words without a suggestion get no
 * prediction; the aligner leaves them empty.
 *
 * The wordmap classes used here are plain data containers, separate from WordMap's trained model.
 */
import Lexer, { Token } from 'wordmap-lexer';
import { Alignment, Ngram, Prediction, Suggestion } from 'wordmap';
import { ISuggesterEngine, TIndexAlignment, TSourceToken, TTargetToken } from './types';

/** the text of a wordmap-lexer Token (its `text` field is private in the typings) */
const tokenText = (t: any): string => (typeof t?.text === 'string' ? t.text : String(t ?? ''));

const num = (v: any, dflt = 1) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : dflt;
};

/** tokens from a sentence given as Tokens, plain word objects, or a string */
function toTokens(sentence: any): Token[] {
    if (typeof sentence === 'string') return Lexer.tokenize(sentence);
    return (sentence || []).map((t: any) => (t instanceof Token ? t : new Token({
        text: t.text ?? t.word ?? '',
        occurrence: num(t.occurrence),
        occurrences: num(t.occurrences),
        strong: t.strong,
        lemma: t.lemma,
        morph: t.morph,
    } as any)));
}

/** occurrence and occurrences counted from the sentence itself, for tokens that lack them */
function occurrenceInfo(tokens: Token[]): { occurrence: number; occurrences: number }[] {
    const texts = tokens.map(tokenText);
    return tokens.map((t, i) => ({
        occurrence: num((t as any).occurrence, texts.slice(0, i + 1).filter(x => x === texts[i]).length),
        occurrences: num((t as any).occurrences, texts.filter(x => x === texts[i]).length),
    }));
}

export function toSourceTokens(tokens: Token[]): TSourceToken[] {
    const occ = occurrenceInfo(tokens);
    return tokens.map((t: any, i) => ({
        text: tokenText(t),
        strong: t.strong || undefined,
        lemma: t.lemma || undefined,
        morph: t.morph || undefined,
        ...occ[i],
    }));
}

export function toTargetTokens(tokens: Token[]): TTargetToken[] {
    const occ = occurrenceInfo(tokens);
    return tokens.map((t, i) => ({ text: tokenText(t), ...occ[i] }));
}

/** index of the token with the same text and occurrence, or -1 */
function findToken(tokens: { text: string; occurrence: number }[], token: any): number {
    const text = tokenText(token);
    const occurrence = num(token?.occurrence);
    return tokens.findIndex(t => t.text === text && t.occurrence === occurrence);
}

/**
 * the user's alignments as indexes into the verse; words that can't be found are dropped.
 * SuggestingWordAligner passes every non-suggestion alignment, including unaligned source words
 * (empty target), so only alignments with both source and target words count as the user's.
 */
export function toIndexAlignments(
    manual: Alignment[] | undefined, source: TSourceToken[], target: TTargetToken[],
): TIndexAlignment[] {
    const out: TIndexAlignment[] = [];
    for (const a of manual || []) {
        const s = ((a as any)?.sourceNgram?.tokens || []).map((t: any) => findToken(source, t)).filter((i: number) => i >= 0);
        const t = ((a as any)?.targetNgram?.tokens || []).map((t: any) => findToken(target, t)).filter((i: number) => i >= 0);
        if (s.length && t.length) out.push([s, t]);
    }
    return out;
}

export type TWordMapStyleSuggester =
    (sourceSentence: any, targetSentence: any, maxSuggestions?: number, manuallyAligned?: Alignment[]) => Suggestion[];

/**
 * Wraps an engine as a suggester function in the shape SuggestingWordAligner expects.
 * @param engine - the suggestion engine (e.g. LookupSuggester)
 * @returns a function returning one Suggestion (the engine gives one best answer, so maxSuggestions
 *   above 1 still returns one)
 */
export function makeWordMapStyleSuggester(engine: ISuggesterEngine): TWordMapStyleSuggester {
    return (sourceSentence, targetSentence, _maxSuggestions = 1, manuallyAligned = []) => {
        const sourceTokens = toTokens(sourceSentence);
        const targetTokens = toTokens(targetSentence);
        const source = toSourceTokens(sourceTokens);
        const target = toTargetTokens(targetTokens);
        const manual = toIndexAlignments(manuallyAligned, source, target);

        const suggestion = new Suggestion();
        for (const result of engine.suggest(source, target, manual)) {
            const alignment = new Alignment(
                new Ngram(result.source.map(i => sourceTokens[i])),
                new Ngram(result.target.map(i => targetTokens[i])),
            );
            const prediction = new Prediction(alignment);
            prediction.setScore('confidence', result.confidence);
            suggestion.addPrediction(prediction);
        }
        return [suggestion];
    };
}
