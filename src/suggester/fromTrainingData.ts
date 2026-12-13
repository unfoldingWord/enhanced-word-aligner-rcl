/**
 * Converts the hook's alignment data (Group.getAlignmentDataAndCorpusForTrainingOrTesting) into the
 * index-based verses the suggester engines learn from.
 */
import { TAlignedVerse, TSourceToken, TTargetToken } from './types';

// the aligner's verse (fromAlignerVerse) is converted by the same code as the USFM path (toAlignedVerse),
// so a verse's counts are the same either way and can be subtracted exactly

const num = (v: any, dflt = 1) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : dflt;
};

const wordText = (w: any): string => w?.text ?? w?.word ?? '';

/** one verse entry: words in verse order, and alignments of word objects */
export interface TTrainingVerseEntry {
    sourceVerse: any[];
    targetVerse: any[];
    alignments: { sourceNgram: any[]; targetNgram: any[] }[];
}

/**
 * occurrence and occurrences for each word; counted from the verse when missing (the hook's source
 * verse words have none, though its alignment words do)
 */
function occurrences(words: any[]): { occurrence: number; occurrences: number }[] {
    const texts = words.map(wordText);
    const totals = new Map<string, number>();
    texts.forEach(t => totals.set(t, (totals.get(t) || 0) + 1));
    const seen = new Map<string, number>();
    return words.map((w, i) => {
        const n = (seen.get(texts[i]) || 0) + 1;
        seen.set(texts[i], n);
        return { occurrence: num(w?.occurrence, n), occurrences: num(w?.occurrences, totals.get(texts[i])) };
    });
}

/** index of the word with the same text and occurrence */
function indexOf(words: { text: string; occurrence: number }[], w: any): number {
    const text = wordText(w);
    const occurrence = num(w?.occurrence);
    return words.findIndex(x => x.text === text && x.occurrence === occurrence);
}

/** a verse's words as suggester tokens, in verse order */
export function toVerseTokens(sourceWords: any[], targetWords: any[]): { source: TSourceToken[]; target: TTargetToken[] } {
    const sourceOcc = occurrences(sourceWords || []);
    const targetOcc = occurrences(targetWords || []);
    const source: TSourceToken[] = (sourceWords || []).map((w, i) => ({
        text: wordText(w),
        strong: w.strong,
        lemma: w.lemma,
        morph: w.morph,
        ...sourceOcc[i],
    }));
    const target: TTargetToken[] = (targetWords || []).map((w, i) => ({ text: wordText(w), ...targetOcc[i] }));
    return { source, target };
}

/** words sorted by their verse position (`index`), keeping the given order where it is missing */
function byVersePosition(words: any[]): any[] {
    return words
        .map((w, i) => ({ w, i, pos: Number.isFinite(w?.index) ? w.index : null }))
        .sort((a, b) => (a.pos !== null && b.pos !== null ? a.pos - b.pos : a.i - b.i))
        .map(x => x.w);
}

/**
 * Converts the verse the aligner shows (SuggestingWordAligner's verseAlignments and targetWords, as its
 * onChange reports them) into a verse to count. Suggestions the user hasn't accepted (`isSuggestion`)
 * are left out, so the suggester never learns from its own guesses.
 *
 * @param verseAlignments - one entry per source word group; every source word of the verse is in one
 * @param targetWords - the word bank: every target word of the verse
 * @returns the verse, or null when it has no alignment made by the user
 */
export function fromAlignerVerse(verseAlignments: any[], targetWords: any[]): TAlignedVerse | null {
    const sourceVerse = byVersePosition((verseAlignments || []).flatMap(a => a?.sourceNgram || []));
    const targetVerse = byVersePosition(targetWords || []);
    const alignments = (verseAlignments || [])
        .filter(a => !a?.isSuggestion && a?.targetNgram?.length)
        // groups are keyed in verse order, as the USFM path gives them
        .map(a => ({ sourceNgram: byVersePosition(a.sourceNgram || []), targetNgram: a.targetNgram }));
    return toAlignedVerse({ sourceVerse, targetVerse, alignments });
}

/**
 * Converts one verse; alignment words that can't be found in the verse are dropped
 * @returns the verse, or null when it has no usable alignment
 */
export function toAlignedVerse(entry: TTrainingVerseEntry): TAlignedVerse | null {
    const { source, target } = toVerseTokens(entry?.sourceVerse, entry?.targetVerse);
    const alignments: [number[], number[]][] = [];
    for (const a of entry?.alignments || []) {
        const s = (a.sourceNgram || []).map(w => indexOf(source, w)).filter(i => i >= 0);
        const t = (a.targetNgram || []).map(w => indexOf(target, w)).filter(i => i >= 0);
        if (s.length && t.length) alignments.push([s, t]);
    }
    return alignments.length ? { source, target, alignments } : null;
}
