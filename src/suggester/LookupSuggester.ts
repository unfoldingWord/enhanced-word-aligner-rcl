/**
 * Option A of plans/alignment-suggester-rewrite.md: a count-based lookup table built from past alignments.
 *
 * Training counts, for each original-language word (or group of words) aligned in the history,
 * which target phrase it was aligned to. Words are keyed at several levels, from most to least
 * specific: full Strong's number, Strong's number without Hebrew prefixes, lemma, surface form.
 * A suggestion for a verse looks up each source word, keeps the target phrases that occur in the
 * verse, scores them, and assigns the best ones greedily without reusing any word.
 *
 * Memory is proportional to the number of distinct (source key, target phrase) pairs, not to the
 * number of verses, and a verse can be added at any time without retraining.
 */
import {
    ISuggesterEngine,
    TAlignedVerse,
    TSuggestionKind,
    TIndexAlignment,
    TScoredAlignment,
    TSourceToken,
    TTargetToken,
} from './types';

export interface TLookupSuggesterOptions {
    /** score multiplier per key level: [strong, strong without prefix, lemma, surface] */
    levelWeights: number[];
    /** added to the denominator of each count ratio, so rare words get lower confidence */
    smoothing: number;
    /** width of the relative-position prior (0..1 of the verse) */
    positionSigma: number;
    /** part of the score that doesn't depend on position (0..1) */
    positionFloor: number;
    /** multiplier when occurrence counts match but the occurrence index doesn't */
    occurrenceMismatch: number;
    /** suggestions below this confidence are dropped */
    minConfidence: number;
    /**
     * cutoffs for some kinds of candidate in place of minConfidence: phrase (a phrase seen in the
     * history) or word (built from word-level counts). A kind not listed uses minConfidence. Options
     * that set kindCutoffs replace the default's object as a whole.
     */
    kindCutoffs: Partial<Record<'phrase' | 'word', number>>;
    /** longest source group looked up */
    maxSourceGroup: number;
    /** largest gap (in words) allowed inside a non-contiguous target phrase */
    maxTargetGap: number;
    /** weight of candidates built from word-level counts, relative to whole-phrase matches */
    wordModelWeight: number;
    /** a target word joins a word-level candidate when its probability is at least this */
    minWordProb: number;
    /** weight of word-level matches made on word stems instead of whole words (0 turns stems off) */
    stemWeight: number;
    /**
     * weight of words learned from the source word's morphology (e.g. a postposition for a genitive,
     * a pronoun for a 1st person verb); they can extend a candidate but not start one (0 turns it off)
     */
    morphWeight: number;
    /**
     * after assignment, a target word left over is added to a neighboring suggestion when that
     * suggestion's source has at least this probability for it (0 turns it off). In a finished verse
     * every target word is aligned, so leftovers are almost always errors.
     */
    minAttachProb: number;
    /**
     * after attaching leftovers, a single unaligned source word between two alignments (suggested or the
     * user's) is aligned to the 1 to maxGapTargets unaligned target words between their targets, when the
     * order agrees and those words are next to each other (false turns it off)
     */
    fillGaps: boolean;
    /** most target words a gap may give its source word */
    maxGapTargets: number;
    /** confidence given to gap-filled suggestions */
    gapConfidence: number;
    /**
     * bonus per extra target word in a candidate (up to 3) when ordering candidates, so a whole phrase
     * ("of them") can win over a shorter one ("them") whose missing word another source word would then
     * take. It changes the order and the minConfidence cutoff, not the reported confidence (0 turns it off)
     */
    spanBonus: number;
    /**
     * after assignment, a source word is added to the next word's suggestion when the history groups it
     * with its next word at least this often (nextGrouped / nextSeen for its Strong's number and
     * morphology), e.g. an article in a language that translates it together with its noun (0 turns it off)
     */
    joinRate: number;
    /** times a word must have been seen before its grouping rate is used */
    joinMinSeen: number;
    /** whether a joined word may leave a suggestion of its own (single-word ones only) */
    joinReplace: boolean;
}

export const DEFAULT_LOOKUP_OPTIONS: TLookupSuggesterOptions = {
    levelWeights: [1, 0.9, 0.8, 0.6],
    smoothing: 1,
    positionSigma: 0.25,
    positionFloor: 0.4,
    occurrenceMismatch: 0.3,
    minConfidence: 0.04,
    // phrases seen in the history stay right far more often than other kinds at low scores
    // (plans/alignment-suggestions-improvement.md, Step 2)
    kindCutoffs: { phrase: 0.02 },
    maxSourceGroup: 3,
    maxTargetGap: 3,
    wordModelWeight: 0.3,
    minWordProb: 0.1,
    stemWeight: 0.7,
    morphWeight: 0.8,
    minAttachProb: 0.02,
    fillGaps: true,
    maxGapTargets: 3,
    gapConfidence: 0.05,
    spanBonus: 0.6,
    // learned per language from the history (plans/alignment-suggestions-improvement.md, Step 4)
    joinRate: 0.8,
    joinMinSeen: 20,
    joinReplace: true,
};

/** key of a source word for grouping rates: Strong's number (or lemma, or text) and morphology */
export function joinKey(token: TSourceToken): string {
    return `${(token.strong || token.lemma || token.text || '').split(':').pop()}|${token.morph || ''}`;
}

/**
 * Options for meaning-based translations such as UST, used in place of the defaults when a Bible isn't
 * literal (the settings dialog's "Literal Bible Translation" switch is off). Their alignments group words
 * far more freely, so suggestions there are surer when fewer are made: no leftover words attached to a
 * suggestion (right 42-47% of the time on UST), and a higher cutoff for word-level candidates. Its
 * kindCutoffs replaces the default's, so it repeats the default's phrase cutoff: without it, Tamil irv
 * lost 4-6 points. Chosen on the English UST books in trainingData/ (plans/alignment-suggestions-improvement.md).
 */
export const MEANING_BASED_LOOKUP_OPTIONS: Partial<TLookupSuggesterOptions> = {
    minAttachProb: 0,
    kindCutoffs: { phrase: 0.02, word: 0.08 },
};

/** resource ids of literal Bibles; every other Bible is taken as meaning-based unless its setting says otherwise */
export const LITERAL_RESOURCE_IDS = ['ult', 'glt', 'rlob', 'avd'];

/**
 * the resource id at the end of a Bible id, lowercased: 'unfoldingWord/en/ult', 'unfoldingWord/en_ult'
 * and 'ult' all give 'ult'
 */
export function resourceIdOf(bibleId: string): string {
    const last = (bibleId || '').split('/').pop() || '';
    return (last.split('_').pop() || '').toLowerCase();
}

/**
 * true when a Bible is taken as meaning-based by default: its resource id is not one of
 * LITERAL_RESOURCE_IDS. A Bible id without a resource id is taken as literal.
 */
export function isMeaningBasedBible(bibleId: string): boolean {
    const resourceId = resourceIdOf(bibleId);
    return !!resourceId && !LITERAL_RESOURCE_IDS.includes(resourceId);
}

const LEVELS = 4;
const nfc = (s: string) => (s || '').normalize('NFC');

/** lowercased target word without surrounding punctuation */
export function normalizeTarget(text: string): string {
    return nfc(text)
        .toLowerCase()
        .replace(/[\u200b-\u200d\u2060\ufeff]/g, '') // zero-width characters and word joiners
        // Devanagari vowel signs typed as two parts (ा + े) instead of one (ो)
        .replace(/\u093e\u0947/g, '\u094b')
        .replace(/\u093e\u0948/g, '\u094c')
        .replace(/\u0905\u093e/g, '\u0906')
        // Arabic script: vowel marks change with grammatical case (كَلِمَةَ, كَلِمَةُ), so drop them and the
        // tatweel, and write alef wasla as plain alef
        .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
        .replace(/\u0671/g, '\u0627')
        .replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
}

/** rough stem: the first 60% of the word's characters, at least 3 (needs no language rules) */
export function stem(word: string): string {
    const chars = [...word];
    if (chars.length <= 3) return word;
    return chars.slice(0, Math.max(3, Math.ceil(chars.length * 0.6))).join('');
}

/** keys for a source word at each level; '' where the level isn't available */
export function sourceKeys(token: TSourceToken): string[] {
    const strong = nfc(token.strong || '');
    const bareStrong = strong.split(':').pop() || '';
    return [
        strong,
        bareStrong !== strong ? bareStrong : '', // only distinct when Hebrew prefixes were present
        nfc(token.lemma || ''),
        nfc(token.text || '').toLowerCase(),
    ];
}

type TCounts = Map<string, Map<string, number>>;

interface TCandidate {
    source: number[];
    target: number[];
    score: number;
    /** score used to order candidates and for the minConfidence cutoff: score with the span bonus */
    rank?: number;
    /** source key the candidate was made from */
    key: string;
    kind: TSuggestionKind;
    /** target words added by attachLeftovers */
    attached?: number[];
    /** a source word was added by joinToNext */
    joined?: boolean;
}

export class LookupSuggester implements ISuggesterEngine {
    options: TLookupSuggesterOptions;
    /** `${level}|${sourceKey}` -> target phrase -> count */
    phraseCounts: TCounts = new Map();
    /** `${level}|${sourceKey}` -> times the key was seen (aligned, or left unaligned in a finished verse) */
    seen: Map<string, number> = new Map();
    /** `${level}|${sourceKey}` -> target word -> times aligned together */
    wordCounts: TCounts = new Map();
    /** `${level}|${sourceKey}` -> target word stem -> times aligned together */
    stemCounts: TCounts = new Map();
    /** source morphology code -> target word -> times aligned together (single-word sources) */
    morphCounts: TCounts = new Map();
    /** source morphology code -> times aligned to anything (single-word sources) */
    morphAligned: Map<string, number> = new Map();
    /** `${level}|${sourceKey}` -> times the key was aligned to anything */
    alignedCount: Map<string, number> = new Map();
    /** keys of multi-word source groups seen in the history, per level, for fast lookup */
    groupKeys: Set<string> = new Set();
    /** joinKey -> times the word was aligned together with its next source word */
    nextGrouped: Map<string, number> = new Map();
    /** joinKey -> times the word was seen with a next word (aligned, or unaligned in a finished verse) */
    nextSeen: Map<string, number> = new Map();
    /** keys that start some multi-word group key (made from groupKeys when needed) */
    private groupPrefixes: Set<string> | null = null;
    verseCount = 0;

    constructor(options: Partial<TLookupSuggesterOptions> = {}) {
        this.options = { ...DEFAULT_LOOKUP_OPTIONS, ...options };
    }

    private bump(map: Map<string, number>, key: string, by = 1) {
        map.set(key, (map.get(key) || 0) + by);
    }

    private addTo(counts: TCounts, key: string, value: string) {
        let values = counts.get(key);
        if (!values) {
            values = new Map();
            counts.set(key, values);
        }
        this.bump(values, value);
    }

    /** level keys for a group of source words, joined in verse order; '' if any member lacks the level */
    private groupLevelKeys(tokens: TSourceToken[]): string[] {
        const perToken = tokens.map(sourceKeys);
        const keys: string[] = [];
        for (let level = 0; level < LEVELS; level++) {
            // fall back to the more specific key when this level isn't distinct (bare strong)
            const parts = perToken.map(k => k[level] || (level === 1 ? k[0] : ''));
            keys.push(parts.every(Boolean) ? `${level}|${parts.join('+')}` : '');
        }
        return keys;
    }

    addVerse(verse: TAlignedVerse) {
        const { source, target, alignments } = verse;
        if (!alignments?.length) return;
        this.verseCount++;
        const alignedTargets = new Set(alignments.flatMap(a => a[1]));
        const complete = alignedTargets.size === target.length;
        const alignedSources = new Set<number>();

        for (const [srcIdx, tgtIdx] of alignments) {
            if (!srcIdx.length || !tgtIdx.length) continue;
            srcIdx.forEach(i => alignedSources.add(i));
            const srcTokens = srcIdx.map(i => source[i]);
            const words = [...tgtIdx].sort((a, b) => a - b).map(i => normalizeTarget(target[i].text));
            const phrase = words.join(' ');
            const keys = this.groupLevelKeys(srcTokens);
            for (const key of keys) {
                if (!key) continue;
                this.addTo(this.phraseCounts, key, phrase);
                this.bump(this.alignedCount, key);
                for (const w of new Set(words)) this.addTo(this.wordCounts, key, w);
                for (const st of new Set(words.map(stem))) this.addTo(this.stemCounts, key, st);
                if (srcTokens.length > 1) {
                    this.groupKeys.add(key);
                    this.groupPrefixes = null;
                    this.bump(this.seen, key);
                }
            }
            const morph = srcTokens.length === 1 ? srcTokens[0].morph : '';
            if (morph) {
                this.bump(this.morphAligned, morph);
                for (const w of new Set(words)) this.addTo(this.morphCounts, morph, w);
            }
            // every member counts as seen once
            for (const token of srcTokens) {
                for (const key of this.groupLevelKeys([token])) {
                    if (key) this.bump(this.seen, key);
                }
            }
        }

        // how often each word is aligned together with its next word
        const alignmentOf = new Map<number, number>();
        alignments.forEach(([srcIdx, tgtIdx], k) => {
            if (srcIdx.length && tgtIdx.length) srcIdx.forEach(i => alignmentOf.set(i, k));
        });
        for (let i = 0; i + 1 < source.length; i++) {
            const a = alignmentOf.get(i);
            if (a === undefined && !complete) continue; // unaligned in an unfinished verse says nothing
            const key = joinKey(source[i]);
            this.bump(this.nextSeen, key);
            if (a !== undefined && alignmentOf.get(i + 1) === a) this.bump(this.nextGrouped, key);
        }

        // a source word left unaligned in a finished verse is evidence that it often has no target
        if (complete) {
            source.forEach((token, i) => {
                if (alignedSources.has(i)) return;
                for (const key of this.groupLevelKeys([token])) {
                    if (key) this.bump(this.seen, key);
                }
            });
        }
    }

    /** keys of the proper multi-word starts of every group key, e.g. 0|a+b for 0|a+b+c */
    private getGroupPrefixes(): Set<string> {
        if (!this.groupPrefixes) {
            const prefixes = new Set<string>();
            for (const key of this.groupKeys) {
                const bar = key.indexOf('|');
                const parts = key.slice(bar + 1).split('+');
                for (let n = 2; n < parts.length; n++) prefixes.add(`${key.slice(0, bar)}|${parts.slice(0, n).join('+')}`);
            }
            this.groupPrefixes = prefixes;
        }
        return this.groupPrefixes;
    }

    /** all index lists where the phrase's words occur in order in the target */
    private findPhrase(words: string[], normTarget: string[], usedTarget: Set<number>): number[][] {
        const matches: number[][] = [];
        const { maxTargetGap } = this.options;
        const search = (wordI: number, from: number, acc: number[], gaps: number) => {
            if (matches.length > 20) return;
            if (wordI === words.length) {
                matches.push([...acc]);
                return;
            }
            const limit = wordI === 0 ? normTarget.length : Math.min(normTarget.length, from + maxTargetGap + 1);
            for (let i = from; i < limit; i++) {
                if (usedTarget.has(i) || normTarget[i] !== words[wordI]) continue;
                const gap = wordI === 0 ? 0 : i - from;
                acc.push(i);
                search(wordI + 1, i + 1, acc, gaps + gap);
                acc.pop();
            }
        };
        search(0, 0, [], 0);
        // prefer the tightest matches
        const span = (m: number[]) => m[m.length - 1] - m[0];
        const best = Math.min(...matches.map(span));
        return matches.filter(m => span(m) <= best + 0 || words.length === 1);
    }

    suggest(source: TSourceToken[], target: TTargetToken[], manual: TIndexAlignment[] = []): TScoredAlignment[] {
        const o = this.options;
        const usedSource = new Set(manual.flatMap(a => a[0]));
        const usedTarget = new Set(manual.flatMap(a => a[1]));
        const normTarget = target.map(t => normalizeTarget(t.text));
        const candidates = this.collectCandidates(source, normTarget, usedSource, usedTarget);

        let chosen = this.assign(candidates, usedSource, usedTarget);
        if (o.joinRate > 0) chosen = this.joinToNext(chosen, source, manual, usedSource, usedTarget);
        if (o.minAttachProb > 0) this.attachLeftovers(chosen, source, normTarget, usedTarget);
        if (o.fillGaps) this.fillGaps(chosen, manual, source.length, normTarget.length, usedSource, usedTarget);
        return chosen.map(c => ({
            source: c.source,
            target: [...c.target].sort((a, b) => a - b),
            confidence: c.score,
            kind: c.kind,
            ...(c.attached ? { attached: [...c.attached].sort((a, b) => a - b) } : {}),
        }));
    }

    /**
     * Picks candidates so no word is used twice: greedy, best first. (Improving on this by swaps was tried
     * and not kept; see plans/alignment-suggester-rewrite.md, Phase 5 step 2b.)
     * @param usedSource - source words already taken (manual alignments); chosen words are added
     * @param usedTarget - target words already taken (manual alignments); chosen words are added
     */
    private assign(candidates: TCandidate[], usedSource: Set<number>, usedTarget: Set<number>): TCandidate[] {
        const o = this.options;
        const chosen: TCandidate[] = [];
        const cutoff = (kind: TSuggestionKind) => o.kindCutoffs?.[kind as 'phrase' | 'word'] ?? o.minConfidence;
        // candidates are sorted by rank, so none after the lowest cutoff can pass
        const lowest = Math.min(o.minConfidence, ...Object.values(o.kindCutoffs || {}));
        for (const c of candidates) {
            const rank = c.rank ?? c.score;
            if (rank < lowest) break;
            if (rank < cutoff(c.kind)) continue;
            if (c.source.some(i => usedSource.has(i)) || c.target.some(i => usedTarget.has(i))) continue;
            c.source.forEach(i => usedSource.add(i));
            c.target.forEach(i => usedTarget.add(i));
            chosen.push({ ...c, target: [...c.target] });
        }
        return chosen;
    }

    /** share of the times the word was aligned together with its next word, or -1 when seen too few times */
    nextGroupingRate(token: TSourceToken): number {
        const key = joinKey(token);
        const n = this.nextSeen.get(key) || 0;
        return n < this.options.joinMinSeen ? -1 : (this.nextGrouped.get(key) || 0) / n;
    }

    /**
     * Adds each source word whose grouping rate is at least joinRate to its next word's suggestion, right to
     * left so a run of such words joins the same suggestion. A word with a single-word suggestion of its own
     * gives it up (joinReplace); one in a larger suggestion, or aligned by the user, is left as it is.
     */
    private joinToNext(chosen: TCandidate[], source: TSourceToken[], manual: TIndexAlignment[],
        usedSource: Set<number>, usedTarget: Set<number>): TCandidate[] {
        const o = this.options;
        const manualSource = new Set(manual.flatMap(a => a[0]));
        const owner = new Map<number, TCandidate>();
        chosen.forEach(c => c.source.forEach(i => owner.set(i, c)));
        const dropped = new Set<TCandidate>();
        for (let i = source.length - 2; i >= 0; i--) {
            const next = owner.get(i + 1);
            if (!next || next.source.includes(i) || manualSource.has(i)) continue;
            if (this.nextGroupingRate(source[i]) < o.joinRate) continue;
            const own = owner.get(i);
            if (own) {
                if (!o.joinReplace || own.source.length > 1) continue;
                dropped.add(own);
                own.target.forEach(j => usedTarget.delete(j));
            }
            next.source = [...next.source, i].sort((a, b) => a - b);
            next.joined = true;
            usedSource.add(i);
            owner.set(i, next);
        }
        return dropped.size ? chosen.filter(c => !dropped.has(c)) : chosen;
    }

    /** true when the history has seen the source word, at any key level */
    hasHistory(token: TSourceToken): boolean {
        return this.groupLevelKeys([token]).some(k => k && this.seen.has(k));
    }

    /**
     * every candidate suggest() would weigh for a verse, best first, before assignment (for diagnostics)
     * @returns candidates with the key level they were made from (0 strong .. 3 surface), and the rank
     *   they are ordered by
     */
    getCandidates(source: TSourceToken[], target: TTargetToken[], manual: TIndexAlignment[] = [])
        : (TScoredAlignment & { level: number, rank: number })[] {
        const usedSource = new Set(manual.flatMap(a => a[0]));
        const usedTarget = new Set(manual.flatMap(a => a[1]));
        return this.collectCandidates(source, target.map(t => normalizeTarget(t.text)), usedSource, usedTarget)
            .map(c => ({ source: c.source, target: c.target, confidence: c.score, kind: c.kind,
                level: parseInt(c.key, 10), rank: c.rank ?? c.score }));
    }

    /** looks up every source word and group, and returns the scored candidates, best first */
    private collectCandidates(
        source: TSourceToken[], normTarget: string[], usedSource: Set<number>, usedTarget: Set<number>,
    ): TCandidate[] {
        const o = this.options;
        const candidates: TCandidate[] = [];

        // source groups to look up: single words, and nearby words seen grouped in the history
        const prefixes = this.getGroupPrefixes();
        const groups: number[][] = [];
        for (let i = 0; i < source.length; i++) {
            if (usedSource.has(i)) continue;
            groups.push([i]);
            const extend = (acc: number[]) => {
                if (acc.length >= o.maxSourceGroup) return;
                const last = acc[acc.length - 1];
                for (let j = last + 1; j < Math.min(source.length, last + 4); j++) {
                    if (usedSource.has(j)) continue;
                    const next = [...acc, j];
                    const keys = this.groupLevelKeys(next.map(k => source[k]));
                    if (keys.some(k => k && this.groupKeys.has(k))) groups.push(next);
                    // only grow groups that start a group seen in the history
                    if (keys.some(k => k && prefixes.has(k))) extend(next);
                }
            };
            extend([i]);
        }

        for (const group of groups) {
            const tokens = group.map(i => source[i]);
            const keys = this.groupLevelKeys(tokens);
            // denominator for a group: the least-seen member, so groups compete fairly with single words
            const memberSeen = (level: number) => Math.min(...tokens.map(t => {
                const k = this.groupLevelKeys([t])[level];
                return k ? (this.seen.get(k) || 0) : 0;
            }));
            const first = tokens[0];
            // use the most specific level that has history
            for (let level = 0; level < LEVELS; level++) {
                const key = keys[level];
                const phrases = key && this.phraseCounts.get(key);
                if (!phrases) continue;
                const denom = (group.length > 1 ? memberSeen(level) : (this.seen.get(key) || 0)) + o.smoothing;
                for (const [phrase, count] of phrases) {
                    const words = phrase.split(' ');
                    const matches = this.findPhrase(words, normTarget, usedTarget);
                    if (!matches.length) continue;
                    const prob = Math.min(1, count / denom) * o.levelWeights[level];
                    matches.forEach((match, ordinal) => {
                        let score = prob * this.positionScore(group, match, source.length, normTarget.length);
                        // when the word and the phrase occur equally often, pair them in order
                        if (matches.length > 1 && matches.length === first.occurrences && ordinal + 1 !== first.occurrence) {
                            score *= o.occurrenceMismatch;
                        }
                        candidates.push({ source: group, target: match, score, key, kind: 'phrase' });
                    });
                }
                this.wordCandidates(key, denom, group, tokens, source.length, normTarget, usedTarget, candidates);
                break;
            }
        }

        // the bonus orders candidates; the reported confidence stays the plain score (0..1)
        for (const c of candidates) c.rank = c.score * (1 + o.spanBonus * Math.min(3, c.target.length - 1));
        candidates.sort((a, b) => b.rank! - a.rank! || b.source.length - a.source.length);
        return candidates;
    }

    /** probability that the target word goes with this source group, from its words or its morphology */
    private targetWordProb(key: string, tokens: TSourceToken[], word: string): number {
        const o = this.options;
        const aligned = this.alignedCount.get(key) || 0;
        const exact = (this.wordCounts.get(key)?.get(word) || 0) / (aligned + o.smoothing);
        const st = o.stemWeight > 0
            ? ((this.stemCounts.get(key)?.get(stem(word)) || 0) / (aligned + o.smoothing)) * o.stemWeight : 0;
        let morph = 0;
        if (o.morphWeight > 0) {
            for (const t of tokens) {
                const counts = t.morph && this.morphCounts.get(t.morph);
                if (!counts) continue;
                morph = Math.max(morph,
                    ((counts.get(word) || 0) / ((this.morphAligned.get(t.morph) || 0) + o.smoothing)) * o.morphWeight);
            }
        }
        return Math.max(exact, st, morph);
    }

    /**
     * aligns a single unaligned source word to the unaligned target words in the matching gap between
     * two neighboring alignments (or a verse edge), when source and target order agree and those target
     * words are next to each other. The user's own alignments bound gaps as suggestions do, so a gap
     * can't reach past them to stray words elsewhere in the verse (e.g. a "the" left out of "the son of").
     */
    private fillGaps(chosen: TCandidate[], manual: TIndexAlignment[], nSource: number, nTarget: number,
        usedSource: Set<number>, usedTarget: Set<number>) {
        const anchors = [...chosen.map(c => ({ source: c.source, target: c.target })),
            ...manual.filter(([s, t]) => s.length && t.length).map(([s, t]) => ({ source: s, target: t }))]
            .sort((a, b) => Math.min(...a.source) - Math.min(...b.source));
        const bounds = [
            { srcEnd: -1, tgtEnd: -1 },
            ...anchors.map(a => ({ srcStart: Math.min(...a.source), srcEnd: Math.max(...a.source),
                tgtStart: Math.min(...a.target), tgtEnd: Math.max(...a.target) })),
            { srcStart: nSource, tgtStart: nTarget },
        ] as any[];
        for (let k = 0; k + 1 < bounds.length; k++) {
            const left = bounds[k];
            const right = bounds[k + 1];
            if (left.tgtEnd >= right.tgtStart) continue; // order doesn't agree
            const src: number[] = [];
            for (let i = left.srcEnd + 1; i < right.srcStart; i++) if (!usedSource.has(i)) src.push(i);
            const tgt: number[] = [];
            for (let j = left.tgtEnd + 1; j < right.tgtStart; j++) if (!usedTarget.has(j)) tgt.push(j);
            if (src.length !== 1 || !tgt.length || tgt.length > this.options.maxGapTargets) continue;
            if (tgt[tgt.length - 1] - tgt[0] + 1 !== tgt.length) continue; // only words next to each other
            src.forEach(i => usedSource.add(i));
            tgt.forEach(j => usedTarget.add(j));
            chosen.push({ source: src, target: tgt, score: this.options.gapConfidence, key: '', kind: 'gap' });
        }
    }

    /** adds leftover target words to the neighboring suggestion that most often has them */
    private attachLeftovers(chosen: TCandidate[], source: TSourceToken[], normTarget: string[], usedTarget: Set<number>) {
        const owner = new Map<number, TCandidate>();
        chosen.forEach(c => c.target.forEach(j => owner.set(j, c)));
        let changed = true;
        while (changed) {
            changed = false;
            for (let j = 0; j < normTarget.length; j++) {
                if (usedTarget.has(j)) continue;
                let best: TCandidate | undefined;
                let bestP = this.options.minAttachProb;
                for (const n of [owner.get(j - 1), owner.get(j + 1)]) {
                    if (!n) continue;
                    const p = this.targetWordProb(n.key, n.source.map(i => source[i]), normTarget[j]);
                    if (p >= bestP) {
                        best = n;
                        bestP = p;
                    }
                }
                if (best) {
                    best.target.push(j);
                    (best.attached = best.attached || []).push(j);
                    usedTarget.add(j);
                    owner.set(j, best);
                    changed = true;
                }
            }
        }
    }

    /**
     * Candidates built from word-level counts: each target word that often aligns to the source key
     * starts a candidate, and adjacent words that also do are added to it. This finds answers whose
     * exact phrase was never seen (an extra pronoun or particle, another word form).
     */
    private wordCandidates(
        key: string, denom: number, group: number[], tokens: TSourceToken[], nSource: number,
        normTarget: string[], usedTarget: Set<number>, candidates: TCandidate[],
    ) {
        const o = this.options;
        const words = this.wordCounts.get(key);
        if (!words || o.wordModelWeight <= 0) return;
        const stems = o.stemWeight > 0 ? this.stemCounts.get(key) : undefined;
        const aligned = this.alignedCount.get(key) || 0;
        // chance that the source word is aligned at all, times the chance of each target word
        const pAligned = aligned / denom;
        const wordProb = (j: number) => {
            const w = normTarget[j];
            const exact = (words.get(w) || 0) / (aligned + o.smoothing);
            const st = stems ? ((stems.get(stem(w)) || 0) / (aligned + o.smoothing)) * o.stemWeight : 0;
            return Math.max(exact, st);
        };
        const probs = normTarget.map((_, j) => (usedTarget.has(j) ? 0 : wordProb(j)));
        // words the source's morphology often brings along; only used to extend a candidate
        const morphProb = (j: number) => {
            if (o.morphWeight <= 0 || usedTarget.has(j)) return 0;
            let best = 0;
            for (const t of tokens) {
                const counts = t.morph && this.morphCounts.get(t.morph);
                if (!counts) continue;
                const p = (counts.get(normTarget[j]) || 0) / ((this.morphAligned.get(t.morph) || 0) + o.smoothing);
                best = Math.max(best, p * o.morphWeight);
            }
            return best;
        };
        const extendProbs = probs.map((p, j) => (p >= o.minWordProb ? p : Math.max(p, morphProb(j))));
        for (let j = 0; j < normTarget.length; j++) {
            if (probs[j] < o.minWordProb) continue;
            const span = [j];
            for (let k = j + 1; k < normTarget.length && extendProbs[k] >= o.minWordProb; k++) span.push(k);
            for (let k = j - 1; k >= 0 && extendProbs[k] >= o.minWordProb; k--) span.unshift(k);
            const mean = span.reduce((a, k) => a + extendProbs[k], 0) / span.length;
            const score = Math.min(1, pAligned) * mean * o.wordModelWeight
                * this.positionScore(group, span, nSource, normTarget.length);
            candidates.push({ source: group, target: span, score, key, kind: 'word' });
            if (span.length > 1) { // the anchor word alone is also a candidate
                const single = Math.min(1, pAligned) * probs[j] * o.wordModelWeight
                    * this.positionScore(group, [j], nSource, normTarget.length);
                candidates.push({ source: group, target: [j], score: single, key, kind: 'word' });
            }
        }
    }

    private positionScore(src: number[], tgt: number[], nSource: number, nTarget: number): number {
        const { positionSigma, positionFloor } = this.options;
        const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
        const s = mean(src) / Math.max(1, nSource - 1);
        const t = mean(tgt) / Math.max(1, nTarget - 1);
        const d = t - s;
        return positionFloor + (1 - positionFloor) * Math.exp(-(d * d) / (2 * positionSigma * positionSigma));
    }

    /**
     * Adds (sign 1) or subtracts (sign -1) another table's counts, so per-book tables can be combined
     * and a book's counts taken out again without rebuilding. Entries that reach zero are removed.
     * The options are not changed.
     */
    addCounts(other: LookupSuggester, sign: 1 | -1 = 1) {
        const addMap = (to: Map<string, number>, from: Map<string, number>) => {
            for (const [k, v] of from) {
                const n = (to.get(k) || 0) + sign * v;
                if (n > 0) to.set(k, n);
                else to.delete(k);
            }
        };
        const addNested = (to: TCounts, from: TCounts) => {
            for (const [k, values] of from) {
                let target = to.get(k);
                if (!target) {
                    if (sign < 0) continue;
                    target = new Map();
                    to.set(k, target);
                }
                addMap(target, values);
                if (!target.size) to.delete(k);
            }
        };
        addNested(this.phraseCounts, other.phraseCounts);
        addNested(this.wordCounts, other.wordCounts);
        addNested(this.stemCounts, other.stemCounts);
        addNested(this.morphCounts, other.morphCounts);
        addMap(this.seen, other.seen);
        addMap(this.alignedCount, other.alignedCount);
        addMap(this.morphAligned, other.morphAligned);
        addMap(this.nextGrouped, other.nextGrouped);
        addMap(this.nextSeen, other.nextSeen);
        if (sign > 0) {
            other.groupKeys.forEach(k => this.groupKeys.add(k));
        } else {
            // a group key stays while some book still has a phrase for it
            other.groupKeys.forEach(k => {
                if (!this.phraseCounts.has(k)) this.groupKeys.delete(k);
            });
        }
        this.verseCount = Math.max(0, this.verseCount + sign * other.verseCount);
        this.groupPrefixes = null;
    }

    serialize(): object {
        return {
            version: 1,
            options: this.options,
            verseCount: this.verseCount,
            phraseCounts: Object.fromEntries([...this.phraseCounts].map(([k, v]) => [k, Object.fromEntries(v)])),
            wordCounts: Object.fromEntries([...this.wordCounts].map(([k, v]) => [k, Object.fromEntries(v)])),
            stemCounts: Object.fromEntries([...this.stemCounts].map(([k, v]) => [k, Object.fromEntries(v)])),
            alignedCount: Object.fromEntries(this.alignedCount),
            morphCounts: Object.fromEntries([...this.morphCounts].map(([k, v]) => [k, Object.fromEntries(v)])),
            morphAligned: Object.fromEntries(this.morphAligned),
            seen: Object.fromEntries(this.seen),
            groupKeys: [...this.groupKeys],
            nextGrouped: Object.fromEntries(this.nextGrouped),
            nextSeen: Object.fromEntries(this.nextSeen),
        };
    }

    static load(data: any): LookupSuggester {
        const s = new LookupSuggester(data.options);
        s.verseCount = data.verseCount || 0;
        s.phraseCounts = new Map(Object.entries(data.phraseCounts || {}).map(([k, v]) => [k, new Map(Object.entries(v as object))]));
        const toCounts = (o: any): TCounts => new Map(Object.entries(o || {}).map(([k, v]) => [k, new Map(Object.entries(v as object))]));
        s.wordCounts = toCounts(data.wordCounts);
        s.stemCounts = toCounts(data.stemCounts);
        s.alignedCount = new Map(Object.entries(data.alignedCount || {}));
        s.morphCounts = toCounts(data.morphCounts);
        s.morphAligned = new Map(Object.entries(data.morphAligned || {}));
        s.seen = new Map(Object.entries(data.seen || {}));
        s.groupKeys = new Set(data.groupKeys || []);
        s.nextGrouped = new Map(Object.entries(data.nextGrouped || {}));
        s.nextSeen = new Map(Object.entries(data.nextSeen || {}));
        return s;
    }
}
