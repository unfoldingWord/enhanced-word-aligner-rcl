/**
 * Phase 5 of plans/alignment-suggester-rewrite.md: a co-occurrence fallback for source words the lookup
 * engine leaves without a suggestion, mostly words never aligned before (common at the start of a book).
 * Words the history has seen get one only when the pair scores at least knownMinScore (kind coocKnown).
 *
 * The index holds the text of one book, aligned or not: for each source word key and each target word,
 * the verses it occurs in. Nothing is saved; the host app has the book's text and the index is rebuilt
 * from it. Memory is about one number per word of the book.
 *
 * For a verse, each source word without a suggestion is scored against each target word still free by
 * the Dice coefficient over the book's other verses: 2 × (verses with both) / (verses with the source
 * word + verses with the target word), times a position score. The best pairs are assigned greedily.
 */
import Lexer from 'wordmap-lexer';
import { LookupSuggester, normalizeTarget, sourceKeys } from './LookupSuggester';
import { toVerseTokens } from './fromTrainingData';
import { toTargetTokens } from './wordmapAdapter';
import { ISuggesterEngine, TIndexAlignment, TScoredAlignment, TSourceToken, TTargetToken } from './types';

export interface TCooccurrenceOptions {
    /** pairs below this Dice score (over the other verses) are not suggested */
    minDice: number;
    /** the source word must occur in at least this many other verses */
    minSourceVerses: number;
    /** the pair must occur together in at least this many other verses */
    minTogether: number;
    /** width of the relative-position prior (0..1 of the verse) */
    positionSigma: number;
    /** part of the score that doesn't depend on position (0..1) */
    positionFloor: number;
    /** pairs scoring below this after the position score are not suggested */
    minScore: number;
    /** confidence reported for a suggestion is its score times this */
    confidenceScale: number;
    /** only for source words the lookup history has never seen (true), or any word left unsuggested (false) */
    onlyUnseen: boolean;
    /**
     * with onlyUnseen false: pairs for source words the history has seen must score at least this
     * (their suggestions are of kind coocKnown)
     */
    knownMinScore: number;
}

export const DEFAULT_COOCCURRENCE_OPTIONS: TCooccurrenceOptions = {
    minDice: 0.3,
    minSourceVerses: 1,
    minTogether: 1,
    positionSigma: 0.25,
    positionFloor: 0.4,
    minScore: 0.2,
    confidenceScale: 0.1,
    // words with history but no suggestion: only pairs right 70-90% of the time
    // (plans/alignment-suggestions-improvement.md, Step 5)
    onlyUnseen: false,
    knownMinScore: 0.6,
};

/** the key a source word is indexed by: Strong's number without Hebrew prefixes, else lemma, else text */
export function cooccurrenceKey(token: TSourceToken): string {
    const [strong, bare, lemma, surface] = sourceKeys(token);
    return bare || strong || lemma || surface;
}

export class CooccurrenceIndex {
    options: TCooccurrenceOptions;
    /** source key -> ids of the verses it occurs in */
    sourceVerses: Map<string, Set<number>> = new Map();
    /** normalized target word -> ids of the verses it occurs in */
    targetVerses: Map<string, Set<number>> = new Map();
    verseCount = 0;

    constructor(options: Partial<TCooccurrenceOptions> = {}) {
        this.options = { ...DEFAULT_COOCCURRENCE_OPTIONS, ...options };
    }

    private addTo(map: Map<string, Set<number>>, key: string, id: number) {
        let ids = map.get(key);
        if (!ids) map.set(key, ids = new Set());
        ids.add(id);
    }

    /** adds one verse's text; alignments are not needed */
    addVerse(source: TSourceToken[], target: TTargetToken[]) {
        const id = this.verseCount++;
        for (const token of source) {
            const key = cooccurrenceKey(token);
            if (key) this.addTo(this.sourceVerses, key, id);
        }
        for (const token of target) {
            const word = normalizeTarget(token.text);
            if (word) this.addTo(this.targetVerses, word, id);
        }
    }

    private positionScore(i: number, j: number, nSource: number, nTarget: number): number {
        const { positionSigma, positionFloor } = this.options;
        const d = j / Math.max(1, nTarget - 1) - i / Math.max(1, nSource - 1);
        return positionFloor + (1 - positionFloor) * Math.exp(-(d * d) / (2 * positionSigma * positionSigma));
    }

    /**
     * Dice score of a source key and a target word over the book's verses other than the current one.
     * The current verse is assumed to be in the index (it is part of the book), so 1 is taken off each count.
     */
    dice(key: string, word: string): { dice: number; sourceVerses: number; together: number } {
        const s = this.sourceVerses.get(key);
        const t = this.targetVerses.get(word);
        if (!s || !t) return { dice: 0, sourceVerses: 0, together: 0 };
        const [small, large] = s.size < t.size ? [s, t] : [t, s];
        let both = 0;
        for (const id of small) if (large.has(id)) both++;
        const sourceVerses = s.size - 1;
        const together = both - 1;
        const denom = sourceVerses + (t.size - 1);
        return { dice: denom > 0 ? (2 * together) / denom : 0, sourceVerses, together };
    }

    /**
     * Adds co-occurrence suggestions to the lookup engine's: one target word per source word without a
     * suggestion, among target words no suggestion or manual alignment uses.
     * @param suggestions - the lookup engine's suggestions for the verse; not changed
     * @param manual - alignments the user already made
     * @param isUnseen - tells whether the lookup history has never seen a source word (for onlyUnseen)
     */
    extend(
        source: TSourceToken[], target: TTargetToken[], suggestions: TScoredAlignment[],
        manual: TIndexAlignment[] = [], isUnseen?: (token: TSourceToken) => boolean,
    ): TScoredAlignment[] {
        const o = this.options;
        const usedSource = new Set([...manual.flatMap(a => a[0]), ...suggestions.flatMap(a => a.source)]);
        const usedTarget = new Set([...manual.flatMap(a => a[1]), ...suggestions.flatMap(a => a.target)]);
        const norm = target.map(t => normalizeTarget(t.text));
        const pairs: { i: number; j: number; score: number; known: boolean }[] = [];
        source.forEach((token, i) => {
            if (usedSource.has(i)) return;
            const known = !!isUnseen && !isUnseen(token);
            if (o.onlyUnseen && known) return;
            const minScore = known ? Math.max(o.minScore, o.knownMinScore) : o.minScore;
            const key = cooccurrenceKey(token);
            if (!key) return;
            norm.forEach((word, j) => {
                if (!word || usedTarget.has(j)) return;
                const d = this.dice(key, word);
                if (d.dice < o.minDice || d.sourceVerses < o.minSourceVerses || d.together < o.minTogether) return;
                const score = d.dice * this.positionScore(i, j, source.length, target.length);
                if (score >= minScore) pairs.push({ i, j, score, known });
            });
        });
        pairs.sort((a, b) => b.score - a.score);
        const added: TScoredAlignment[] = [];
        for (const p of pairs) {
            if (usedSource.has(p.i) || usedTarget.has(p.j)) continue;
            usedSource.add(p.i);
            usedTarget.add(p.j);
            added.push({ source: [p.i], target: [p.j], confidence: p.score * o.confidenceScale,
                kind: p.known ? 'coocKnown' : 'cooc' });
        }
        return [...suggestions, ...added];
    }
}

/**
 * Builds the index from a book's verses, aligned or not.
 * The target side is the verse's text split into words with wordmap-lexer, as the aligner splits it: the
 * target verse's word objects can't be used, since text that isn't aligned yet has no \w word markers.
 * Verses missing source words or target text are skipped.
 * @param verses - per verse, the source words (with strong, lemma) and the target text
 */
export function buildCooccurrenceIndex(
    verses: { sourceWords: any[]; targetText: string | null }[],
    options: Partial<TCooccurrenceOptions> = {},
): CooccurrenceIndex {
    const index = new CooccurrenceIndex(options);
    for (const { sourceWords, targetText } of verses) {
        if (!sourceWords?.length || !targetText) continue;
        const target = toTargetTokens(Lexer.tokenize(targetText));
        if (!target.length) continue;
        index.addVerse(toVerseTokens(sourceWords, []).source, target);
    }
    return index;
}

/**
 * The lookup engine with the co-occurrence fallback after it: source words the lookup leaves without a
 * suggestion get one from the index when the book's text supports it.
 */
export function withCooccurrence(lookup: LookupSuggester, index: CooccurrenceIndex): ISuggesterEngine {
    return {
        addVerse: verse => lookup.addVerse(verse),
        serialize: () => lookup.serialize(),
        suggest: (source, target, manual = []) => index.extend(
            source, target, lookup.suggest(source, target, manual), manual, token => !lookup.hasHistory(token)),
    };
}
