/**
 * Converts the hook's alignment data (Group.getAlignmentDataAndCorpusForTrainingOrTesting) into the
 * index-based verses the suggester engines learn from.
 */
import { TAlignedVerse, TSourceToken, TTargetToken } from './types';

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
