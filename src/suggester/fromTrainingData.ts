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

/** index of the word with the same text and occurrence */
function indexOf(words: { text: string; occurrence: number }[], w: any): number {
    const text = wordText(w);
    const occurrence = num(w?.occurrence);
    return words.findIndex(x => x.text === text && x.occurrence === occurrence);
}

/**
 * Converts one verse; alignment words that can't be found in the verse are dropped
 * @returns the verse, or null when it has no usable alignment
 */
export function toAlignedVerse(entry: TTrainingVerseEntry): TAlignedVerse | null {
    const source: TSourceToken[] = (entry?.sourceVerse || []).map(w => ({
        text: wordText(w),
        strong: w.strong,
        lemma: w.lemma,
        morph: w.morph,
        occurrence: num(w.occurrence),
        occurrences: num(w.occurrences),
    }));
    const target: TTargetToken[] = (entry?.targetVerse || []).map(w => ({
        text: wordText(w),
        occurrence: num(w.occurrence),
        occurrences: num(w.occurrences),
    }));
    const alignments: [number[], number[]][] = [];
    for (const a of entry?.alignments || []) {
        const s = (a.sourceNgram || []).map(w => indexOf(source, w)).filter(i => i >= 0);
        const t = (a.targetNgram || []).map(w => indexOf(target, w)).filter(i => i >= 0);
        if (s.length && t.length) alignments.push([s, t]);
    }
    return alignments.length ? { source, target, alignments } : null;
}
