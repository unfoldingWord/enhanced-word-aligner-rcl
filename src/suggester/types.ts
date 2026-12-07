/**
 * Shared types for the low-memory alignment suggesters (plans/alignment-suggester-rewrite.md).
 * These are plain data shapes, independent of WordMap, so engines can be tested in node.
 */

/** an original-language word, in verse order */
export interface TSourceToken {
    text: string;
    strong?: string;
    lemma?: string;
    morph?: string;
    occurrence: number;
    occurrences: number;
}

/** a target-language word, in verse order */
export interface TTargetToken {
    text: string;
    occurrence: number;
    occurrences: number;
}

/** one alignment: indexes into the verse's source and target tokens */
export type TIndexAlignment = [number[], number[]];

/** an aligned verse used for training or as an answer key */
export interface TAlignedVerse {
    source: TSourceToken[];
    target: TTargetToken[];
    alignments: TIndexAlignment[];
}

/** one suggested alignment with its confidence (0..1) */
export interface TScoredAlignment {
    source: number[];
    target: number[];
    confidence: number;
}

/** a suggestion engine; implementations must keep memory proportional to their statistics, not the verses */
export interface ISuggesterEngine {
    /** adds one verse's alignments to the statistics */
    addVerse(verse: TAlignedVerse): void;
    /**
     * suggests alignments for a verse
     * @param source - source tokens in verse order
     * @param target - target tokens in verse order
     * @param manual - alignments the user already made; their words are not suggested again
     */
    suggest(source: TSourceToken[], target: TTargetToken[], manual?: TIndexAlignment[]): TScoredAlignment[];
    /** plain-JSON snapshot of the statistics */
    serialize(): object;
}
