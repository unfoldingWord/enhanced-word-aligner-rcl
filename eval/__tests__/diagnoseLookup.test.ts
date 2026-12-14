/**
 * Phase 5, step 1 (plans/alignment-suggester-rewrite.md): where does the lookup engine lose points?
 * Sorts every missed and wrong link. Two modes (EVAL_MODE), as in evalSuggesters.test.ts:
 *   bookHoldout (default) - the same split as evalSuggesters bookHoldout mode
 *   sequential            - each book walked in order, verse by verse, as a user aligns it; scenarios
 *                           alone and withOthers (EVAL_SCENARIOS), books from EVAL_PROJECTS
 *
 * Skipped unless EVAL_SUGGESTERS is set:
 *   EVAL_SUGGESTERS=1 node --expose-gc node_modules/.bin/jest eval/__tests__/diagnoseLookup.test.ts --coverage=false
 *
 * Environment: EVAL_GROUPS, EVAL_MAX_TEST, EVAL_MIN_TEST_VERSES, EVAL_OPTIONS, EVAL_OUT as in evalSuggesters;
 * EVAL_EXAMPLES (examples kept per kind); EVAL_FORMS=1 runs the word-form check (slower).
 * As in evalSuggesters, so the diagnosis is of what the app suggests: EVAL_COOC (1, or co-occurrence options as
 * JSON) adds co-occurrence suggestions from the book's text (sequential mode); EVAL_MEANING_PRESET=1 gives
 * meaning-based Bibles their settings; EVAL_OWN_WEIGHT (default OWN_BOOK_WEIGHT) counts the book's own verses
 * that many times (sequential mode). Sequential totals are also split into literal and meaning-based Bibles.
 *
 * Every answer link (source word, target word) that lookup did not suggest is put in the first kind it fits:
 *   unseenSource   - no key of the source word (Strong's, bare Strong's, lemma, surface) is in the history
 *   neverAligned   - the source word is in the history but was never aligned to anything
 *   pairUnknown    - the source word was aligned before, but never to this target word (nor its stem);
 *                    split into targetUnseen (the target word, or its stem, is not in the history at all)
 *                    and targetKnown (it is, with other source words)
 *   belowCutoff    - pair known; the link appears when minConfidence is 0
 *   lostOther      - pair known; still missing with minConfidence 0 (lost in assignment, or not matched);
 *                    split into
 *                    lost_levelSkipped  - no candidate has the link; the source word's lookup stops at the most
 *                                         specific key level with history, and the pair is known only at others
 *                    lost_lowProb       - no candidate has the link; known at the level used, but too rare
 *                                         there (below minWordProb) to start or extend a candidate
 *                    lost_noCandidate   - no candidate has the link, for another reason
 *                    lost_sourceTaken   - a candidate has it, but the source word was given other target words;
 *                                         also counted as sourceTakenPartial when some of those were right
 *                    lost_targetTaken   - a candidate has it, but the target word went to another source word
 *                    lost_candidateOther - a candidate has it, and neither word was used (overlap with others)
 * Every suggested link that is not in the answer is put in the first kind it fits:
 *   sourceUnaligned   - the answer leaves this source word unaligned
 *   extraWord         - the source word also got a right link; this one is an extra target word
 *   nearby            - no right link for the source word; this target is within 2 words of a right one
 *   far               - anything else
 * Missed links are also counted as partial when the source word got at least one right link, as
 * phraseEdge when the target word is next to a right suggested target of the same source word, and as
 * frequentTarget when the target word is one of the 30 most common aligned target words in the history.
 * Wrong links are also split by how the link was made: confident (>= 0.2), weak (< 0.2), gap-filled.
 *
 * Group check (results under `groups`): answer alignments with one source word vs a group of 2+, and
 * what lookup did with each group:
 *   exact    - one suggestion has exactly the group's source words
 *   superset - one suggestion has all of them plus other source words
 *   split    - the members were all suggested, but in 2+ different suggestions
 *   partial  - some members got a suggestion, some none
 *   none     - no member got a suggestion
 * Also whether the group (at any key level) was in the history, and for article + one other word
 * (G3588) what the article's own suggestion was: inside the answer's target words, partly outside, or none.
 *
 * Word-form check (results under `forms`): could matching similar word forms help? For each source word
 * with history and each target word in the verse that the source was never aligned to (not the word,
 * not its stem), find the most similar of the source's 30 most common target words: the longest run of
 * letters they share (lcs), and lcs over the longer word's length (ratio). Bucketed by both:
 *   pairs - such (source, target) pairs; right - those that are an answer link (precision = right / pairs)
 * Coverage: share of the answer links missed as pairUnknown whose target word falls in each bucket.
 */
import fs from 'fs';
import path from 'path';
import { CooccurrenceIndex } from '../../src/suggester/cooccurrence';
import { LookupSuggester, MEANING_BASED_LOOKUP_OPTIONS, normalizeTarget, sourceKeys, stem } from '../../src/suggester/LookupSuggester';
import { OWN_BOOK_WEIGHT } from '../../src/suggester/lookupStore';
import { TAlignedVerse, TScoredAlignment } from '../../src/suggester/types';
import {
    alignedVerses, isMeaningBased, isUsableTestVerse, listGroups, listProjects, loadProject, otherProjectsVerses, splitProject,
    stageLabel, TUNING_PROJECTS, usableTestVerseCount, versesInOrder,
} from '../evalUtils';

const env = process.env;
const run = env.EVAL_SUGGESTERS ? describe : describe.skip;
const mode = env.EVAL_MODE || 'bookHoldout';
const maxTest = parseInt(env.EVAL_MAX_TEST || '150', 10);
const minTestVerses = parseInt(env.EVAL_MIN_TEST_VERSES || '100', 10);
const lookupOptions = env.EVAL_OPTIONS ? JSON.parse(env.EVAL_OPTIONS) : {};
const coocOptions = env.EVAL_COOC ? (env.EVAL_COOC === '1' ? {} : JSON.parse(env.EVAL_COOC)) : null;
const meaningPreset = env.EVAL_MEANING_PRESET === '1';
const ownWeight = env.EVAL_OWN_WEIGHT ? parseInt(env.EVAL_OWN_WEIGHT, 10) : OWN_BOOK_WEIGHT;
/** the lookup options for a project, with the meaning-based settings when EVAL_MEANING_PRESET=1 */
const optionsFor = (project: string) =>
    (meaningPreset && isMeaningBased(project) ? { ...MEANING_BASED_LOOKUP_OPTIONS, ...lookupOptions } : lookupOptions);
/** examples kept per kind of missed link, per group (EVAL_EXAMPLES, default 0) */
const maxExamples = parseInt(env.EVAL_EXAMPLES || '0', 10);

const MISS_KINDS = ['unseenSource', 'neverAligned', 'pairUnknown', 'belowCutoff', 'lostOther'] as const;
const WRONG_KINDS = ['sourceUnaligned', 'extraWord', 'nearby', 'far'] as const;
const CONF_KINDS = ['confident', 'weak', 'gapFilled', 'cooc'] as const;
/**
 * wrong links to the wrong occurrence of a right target word (wrongOccurrence), split by whether the
 * neighbor anchor (the mean target index the nearest suggested source neighbors got) is nearer the
 * right occurrence (occAnchorRight), nearer the suggested one (occAnchorWrong), equally near
 * (occAnchorTie), or missing because no neighbor within 3 source words got a target (occNoAnchor).
 * occGoldAnchor*: the same, with the answer's alignments of the neighbors, as if the user had aligned
 * them by hand. occGoldNear*: the same neighbors, but by the distance to the nearest of their target
 * words, not to their mean. occEarlier: the suggested occurrence comes before the right one.
 */
const OCC_KINDS = ['wrongOccurrence', 'occAnchorRight', 'occAnchorWrong', 'occAnchorTie', 'occNoAnchor',
    'occGoldAnchorRight', 'occGoldAnchorWrong', 'occGoldAnchorTie', 'occGoldNoAnchor', 'occEarlier',
    'occGoldNearRight', 'occGoldNearWrong', 'occGoldNearTie'] as const;
const LOST_KINDS = ['lost_levelSkipped', 'lost_lowProb', 'lost_noCandidate', 'lost_sourceTaken',
    'lost_targetTaken', 'lost_candidateOther'] as const;

type TTally = { [k: string]: number };
const newTally = (): TTally => Object.fromEntries(
    ['goldLinks', 'correct', 'predLinks', 'wrong', ...MISS_KINDS, ...WRONG_KINDS,
        ...CONF_KINDS.map(k => `wrong_${k}`), ...CONF_KINDS.map(k => `correct_${k}`),
        'goldSourceWords', 'goldSourceUnseen', 'sourceTakenPartial', 'partialLeftover', 'partialLeftoverAdjacent', ...LOST_KINDS, 'targetUnseen', 'targetKnown', 'missedPartial', 'phraseEdge', 'frequentTarget',
        ...OCC_KINDS,
        ...MISS_KINDS.map(k => `${k}_frequent`)].map(k => [k, 0]));

/** level keys of one source word, as LookupSuggester builds them */
function levelKeys(token: TAlignedVerse['source'][number]): string[] {
    const k = sourceKeys(token);
    return k.map((key, level) => {
        const v = key || (level === 1 ? k[0] : '');
        return v ? `${level}|${v}` : '';
    }).filter(Boolean);
}

/** level keys of one source word by level (0 strong .. 3 surface), '' where the level isn't available */
function keysByLevel(token: TAlignedVerse['source'][number]): string[] {
    const k = sourceKeys(token);
    return k.map((key, level) => {
        const v = key || (level === 1 ? k[0] : '');
        return v ? `${level}|${v}` : '';
    });
}

/** same as above for a group of words (keys joined with +) */
function groupKeys(tokens: TAlignedVerse['source']): string[] {
    const per = tokens.map(sourceKeys);
    const out: string[] = [];
    for (let level = 0; level < 4; level++) {
        const parts = per.map(k => k[level] || (level === 1 ? k[0] : ''));
        if (parts.every(Boolean)) out.push(`${level}|${parts.join('+')}`);
    }
    return out;
}

/** the gap-filled suggestions have exactly gapConfidence; treat them as their own kind */
function confKind(a: TScoredAlignment, gapConfidence: number): typeof CONF_KINDS[number] {
    if (a.kind === 'cooc' || a.kind === 'coocKnown') return 'cooc';
    if (Math.abs(a.confidence - gapConfidence) < 1e-9) return 'gapFilled';
    return a.confidence >= 0.2 ? 'confident' : 'weak';
}

/** missed and wrong links per source word (Strong's number without prefixes, or lemma), over the whole run */
const bySource = new Map<string, { missed: number; wrong: number; correct: number; sourceTakenWrong: number }>();
function sourceTally(token: TAlignedVerse['source'][number]) {
    const k = (token.strong || '').split(':').pop() || token.lemma || token.text;
    let t = bySource.get(k);
    if (!t) bySource.set(k, t = { missed: 0, wrong: 0, correct: 0, sourceTakenWrong: 0 });
    return t;
}

function diagnoseVerse(engine: LookupSuggester, loose: LookupSuggester, known: KnownTargets,
    verse: TAlignedVerse, t: TTally, examples: { [kind: string]: string[] } = {}, cooc: CooccurrenceIndex | null = null) {
    const { source, target, alignments } = verse;
    const norm = target.map(w => normalizeTarget(w.text));
    const predicted = suggestAll(engine, verse, cooc);
    const candidateLinks = new Set<string>();
    for (const c of engine.getCandidates(source, target)) for (const i of c.source) for (const j of c.target) candidateLinks.add(`${i}-${j}`);
    const looseLinks = new Set<string>();
    for (const a of loose.suggest(source, target)) for (const i of a.source) for (const j of a.target) looseLinks.add(`${i}-${j}`);

    const gold = new Set<string>();
    const goldTargetsOf = new Map<number, number[]>(); // source index -> gold target indexes
    const goldGroupOf = new Map<number, number[]>(); // source index -> its gold source group
    for (const [s, tg] of alignments) {
        for (const i of s) {
            goldGroupOf.set(i, s);
            goldTargetsOf.set(i, [...(goldTargetsOf.get(i) || []), ...tg]);
            for (const j of tg) {
                gold.add(`${i}-${j}`);
            }
        }
    }

    const predLinks = new Map<string, TScoredAlignment>();
    for (const a of predicted) for (const i of a.source) for (const j of a.target) predLinks.set(`${i}-${j}`, a);

    // source words aligned in the answer, and how many have no history at all
    for (const i of goldTargetsOf.keys()) {
        t.goldSourceWords++;
        if (!levelKeys(source[i]).some(k => engine.seen.has(k) || engine.alignedCount.has(k))) t.goldSourceUnseen++;
    }

    for (const link of gold) {
        t.goldLinks++;
        if (predLinks.has(link)) {
            t.correct++;
            sourceTally(source[+link.split('-')[0]]).correct++;
            continue;
        }
        const [i, j] = link.split('-').map(Number);
        const keys = levelKeys(source[i]);
        const group = goldGroupOf.get(i) || [i];
        const allKeys = group.length > 1 ? [...keys, ...groupKeys(group.map(k => source[k]))] : keys;
        let kind: typeof MISS_KINDS[number];
        if (!keys.some(k => engine.seen.has(k) || engine.alignedCount.has(k))) kind = 'unseenSource';
        else if (!allKeys.some(k => engine.alignedCount.has(k))) kind = 'neverAligned';
        else if (!allKeys.some(k => engine.wordCounts.get(k)?.has(norm[j]) || engine.stemCounts.get(k)?.has(stem(norm[j])))) {
            kind = 'pairUnknown';
            if (known.words.has(norm[j]) || known.stems.has(stem(norm[j]))) t.targetKnown++;
            else t.targetUnseen++;
        } else kind = looseLinks.has(link) ? 'belowCutoff' : 'lostOther';
        t[kind]++;
        sourceTally(source[i]).missed++;
        if (kind === 'lostOther') {
            const lk = lostKind(engine, source, norm, i, j, link, candidateLinks, predLinks);
            t[lk]++;
            const partial = (goldTargetsOf.get(i) || []).some(jj => predLinks.has(`${i}-${jj}`));
            if (lk === 'lost_sourceTaken' && !partial) sourceTally(source[i]).sourceTakenWrong++;
            if (lk === 'lost_sourceTaken' && partial) {
                t.sourceTakenPartial++;
                // the missing word wasn't given to anything: attachLeftovers could have added it
                if (![...predLinks.keys()].some(l => l.endsWith(`-${j}`))) {
                    t.partialLeftover++;
                    const mine = new Set([...predLinks.keys()].filter(l => l.startsWith(`${i}-`)).map(l => +l.split('-')[1]));
                    if (mine.has(j - 1) || mine.has(j + 1)) t.partialLeftoverAdjacent++;
                }
            }
            const ex = examples[lk] = examples[lk] || [];
            if (ex.length < maxExamples) {
                const sug = predicted.filter(a => a.source.includes(i)).map(a => a.target.map(k => norm[k]).join(' ')).join(' | ');
                ex.push(`${source[i].text} (${source[i].strong}) -> "${norm[j]}"; answer "${(goldTargetsOf.get(i) || []).map(k => norm[k]).join(' ')}"`
                    + `; suggested "${sug}"; verse: ${norm.join(' ')}`);
            }
        }
        const ex = examples[kind] = examples[kind] || [];
        if (ex.length < maxExamples) {
            const sug = predicted.filter(a => a.source.includes(i)).map(a => a.target.map(k => norm[k]).join(' ')).join(' | ');
            ex.push(`${source[i].text} (${source[i].strong}) -> "${norm[j]}"; answer "${(goldTargetsOf.get(i) || []).map(k => norm[k]).join(' ')}"`
                + `; suggested "${sug}"; verse: ${norm.join(' ')}`);
        }
        const rightHere = (goldTargetsOf.get(i) || []).filter(jj => predLinks.has(`${i}-${jj}`));
        if (rightHere.length) t.missedPartial++;
        if (rightHere.some(jj => Math.abs(jj - j) === 1)) t.phraseEdge++;
        if (known.frequent.has(norm[j])) {
            t.frequentTarget++;
            t[`${kind}_frequent`]++;
        }
    }

    const gapConfidence = engine.options.gapConfidence;
    for (const [link, a] of predLinks) {
        t.predLinks++;
        const ck = confKind(a, gapConfidence);
        if (gold.has(link)) {
            t[`correct_${ck}`]++;
            continue;
        }
        t.wrong++;
        t[`wrong_${ck}`]++;
        sourceTally(source[+link.split('-')[0]]).wrong++;
        const [i, j] = link.split('-').map(Number);
        const right = goldTargetsOf.get(i);
        if (!right) t.sourceUnaligned++;
        else if (right.some(jj => predLinks.has(`${i}-${jj}`))) t.extraWord++;
        else if (right.some(jj => Math.abs(jj - j) <= 2)) t.nearby++;
        else t.far++;
        // the same target word is right at another place in the verse
        const sameWord = (right || []).filter(jj => jj !== j && norm[jj] === norm[j] && !predLinks.has(`${i}-${jj}`));
        if (sameWord.length) {
            t.wrongOccurrence++;
            if (j < Math.min(...sameWord)) t.occEarlier++;
            const ex = examples.wrongOccurrence = examples.wrongOccurrence || [];
            if (ex.length < maxExamples) {
                const mark = (k: number) => (k === j ? `[${norm[k]}]` : sameWord.includes(k) ? `{${norm[k]}}` : norm[k]);
                ex.push(`${source[i].text} (${source[i].strong}) conf ${a.confidence.toFixed(2)} src ${i}/${source.length}`
                    + ` suggested [${j}] right {${sameWord.join(',')}}: ${norm.map((_, k) => mark(k)).join(' ')}`);
            }
            const goldLinks = new Map<string, TScoredAlignment>();
            const goldGroupOfI = goldGroupOf.get(i) || [i];
            for (const [s, tg] of alignments) {
                if (s.some(k => goldGroupOfI.includes(k))) continue;
                const ga = { source: s, target: tg, confidence: 1 } as TScoredAlignment;
                for (const k of s) for (const jj of tg) goldLinks.set(`${k}-${jj}`, ga);
            }
            const goldAnchor = neighborAnchor(i, goldLinks, a);
            const near = neighborTargets(i, goldLinks, a);
            if (near.length) {
                const dist = (x: number) => Math.min(...near.map(k => Math.abs(k - x)));
                const dRight = Math.min(...sameWord.map(dist));
                const dWrong = dist(j);
                if (dRight < dWrong) t.occGoldNearRight++;
                else if (dRight > dWrong) t.occGoldNearWrong++;
                else t.occGoldNearTie++;
            }
            if (goldAnchor === undefined) t.occGoldNoAnchor++;
            else {
                const dRight = Math.min(...sameWord.map(jj => Math.abs(jj - goldAnchor)));
                const dWrong = Math.abs(j - goldAnchor);
                if (dRight < dWrong) t.occGoldAnchorRight++;
                else if (dRight > dWrong) t.occGoldAnchorWrong++;
                else t.occGoldAnchorTie++;
            }
            const anchor = neighborAnchor(i, predLinks, a);
            if (anchor === undefined) t.occNoAnchor++;
            else {
                const dRight = Math.min(...sameWord.map(jj => Math.abs(jj - anchor)));
                const dWrong = Math.abs(j - anchor);
                if (dRight < dWrong) t.occAnchorRight++;
                else if (dRight > dWrong) t.occAnchorWrong++;
                else t.occAnchorTie++;
            }
        }
    }
}

/**
 * mean target index of the suggestions for the nearest source words on each side of source word i
 * (within 3 words), leaving out the suggestion that holds i; undefined when there are none
 */
function neighborAnchor(i: number, predLinks: Map<string, TScoredAlignment>, own: TScoredAlignment): number | undefined {
    const found = neighborTargets(i, predLinks, own);
    return found.length ? found.reduce((x, y) => x + y, 0) / found.length : undefined;
}

/** target indexes of the suggestions for the nearest source words on each side of i (within 3 words) */
function neighborTargets(i: number, predLinks: Map<string, TScoredAlignment>, own: TScoredAlignment): number[] {
    const targetsOf = new Map<number, number[]>();
    for (const [link, a] of predLinks) {
        if (a === own) continue;
        const [s, tg] = link.split('-').map(Number);
        targetsOf.set(s, [...(targetsOf.get(s) || []), tg]);
    }
    const found: number[] = [];
    for (const dir of [-1, 1]) {
        for (let k = i + dir; Math.abs(k - i) <= 3; k += dir) {
            if (targetsOf.has(k)) {
                found.push(...targetsOf.get(k)!);
                break;
            }
        }
    }
    return found;
}

/** why a known pair was neither suggested nor found with no confidence cutoff */
function lostKind(
    engine: LookupSuggester, source: TAlignedVerse['source'], norm: string[], i: number, j: number, link: string,
    candidateLinks: Set<string>, predLinks: Map<string, TScoredAlignment>,
): typeof LOST_KINDS[number] {
    if (candidateLinks.has(link)) {
        const sourceTaken = [...predLinks.keys()].some(l => l.startsWith(`${i}-`));
        if (sourceTaken) return 'lost_sourceTaken';
        const targetTaken = [...predLinks.keys()].some(l => l.endsWith(`-${j}`));
        return targetTaken ? 'lost_targetTaken' : 'lost_candidateOther';
    }
    // the level suggest() uses for this word on its own: the most specific one with phrase history
    const keys = keysByLevel(source[i]);
    const level = keys.findIndex(k => k && engine.phraseCounts.has(k));
    const key = level >= 0 ? keys[level] : '';
    const o = engine.options;
    const w = norm[j];
    const knownAt = (k: string) => !!k && (engine.wordCounts.get(k)?.has(w) || engine.stemCounts.get(k)?.has(stem(w)));
    if (!knownAt(key)) return 'lost_levelSkipped';
    const aligned = engine.alignedCount.get(key) || 0;
    const prob = Math.max((engine.wordCounts.get(key)?.get(w) || 0) / (aligned + o.smoothing),
        ((engine.stemCounts.get(key)?.get(stem(w)) || 0) / (aligned + o.smoothing)) * o.stemWeight);
    return prob < o.minWordProb ? 'lost_lowProb' : 'lost_noCandidate';
}

/** longest run of letters (code points) two words share */
function longestCommonRun(a: string[], b: string[]): number {
    let best = 0;
    let prev = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
        const cur = new Array(b.length + 1).fill(0);
        for (let j = 1; j <= b.length; j++) {
            if (a[i - 1] === b[j - 1]) {
                cur[j] = prev[j - 1] + 1;
                if (cur[j] > best) best = cur[j];
            }
        }
        prev = cur;
    }
    return best;
}

const LCS_BUCKETS = ['<3', '3', '4', '5', '6+'];
const RATIO_BUCKETS = ['<0.5', '0.5-0.7', '0.7+'];
const lcsBucket = (n: number) => (n < 3 ? '<3' : n >= 6 ? '6+' : String(n));
const ratioBucket = (r: number) => (r < 0.5 ? '<0.5' : r < 0.7 ? '0.5-0.7' : '0.7+');

/** best match of a word among a source key's common target words, cached per engine and key */
const formCache = new WeakMap<LookupSuggester, Map<string, { top: string[][]; best: Map<string, [number, number]> }>>();
function bestForm(engine: LookupSuggester, key: string, word: string): [number, number] {
    let perEngine = formCache.get(engine);
    if (!perEngine) formCache.set(engine, perEngine = new Map());
    let entry = perEngine.get(key);
    const counts = engine.wordCounts.get(key);
    if (!counts) return [0, 0];
    // the engine grows as verses are added: refresh when the key's word list changed size
    if (!entry || (entry as any).size !== counts.size) {
        const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([w]) => [...w]);
        entry = { top, best: new Map() };
        (entry as any).size = counts.size;
        perEngine.set(key, entry);
    }
    let hit = entry.best.get(word);
    if (!hit) {
        const chars = [...word];
        hit = [0, 0];
        for (const known of entry.top) {
            const lcs = longestCommonRun(chars, known);
            const ratio = lcs / Math.max(chars.length, known.length);
            if (lcs > hit[0] || (lcs === hit[0] && ratio > hit[1])) hit = [lcs, ratio];
        }
        entry.best.set(word, hit);
    }
    return hit;
}

/** the word-form check for one verse; f is tallied over the run */
function formCheck(engine: LookupSuggester, verse: TAlignedVerse, f: { [k: string]: number }) {
    const { source, target, alignments } = verse;
    const norm = target.map(w => normalizeTarget(w.text));
    const gold = new Set<string>();
    for (const [s, t] of alignments) for (const i of s) for (const j of t) gold.add(`${i}-${j}`);
    const bump = (k: string) => { f[k] = (f[k] || 0) + 1; };
    source.forEach((token, i) => {
        const keys = keysByLevel(token);
        const key = keys.find(k => k && engine.wordCounts.has(k));
        if (!key) return;
        const allKeys = keys.filter(Boolean);
        norm.forEach((w, j) => {
            if (!w) return;
            const known = allKeys.some(k => engine.wordCounts.get(k)?.has(w) || engine.stemCounts.get(k)?.has(stem(w)));
            if (known) return;
            const [lcs, ratio] = bestForm(engine, key, w);
            const bucket = `${lcsBucket(lcs)}|${ratioBucket(ratio)}`;
            bump(`pairs|${bucket}`);
            if (gold.has(`${i}-${j}`)) bump(`right|${bucket}`);
        });
    });
}

function formSummary(f: { [k: string]: number }, pairUnknownLinks: number) {
    const table: any = {};
    for (const l of LCS_BUCKETS) {
        for (const r of RATIO_BUCKETS) {
            const b = `${l}|${r}`;
            const pairs = f[`pairs|${b}`] || 0;
            const right = f[`right|${b}`] || 0;
            table[b] = { pairs, right, precision: pct(right, pairs), coverageOfPairUnknown: pct(right, pairUnknownLinks) };
        }
    }
    return table;
}

const GROUP_OUTCOMES = ['exact', 'superset', 'split', 'partial', 'none'] as const;
const ARTICLE = 'G35880';

/** tallies for the group check, kept over the whole run per scenario */
type TGroupTally = { [k: string]: number };

/** compares each answer alignment with what lookup suggested for its source words */
function groupCheck(engine: LookupSuggester, verse: TAlignedVerse, predicted: TScoredAlignment[], g: TGroupTally,
    examples: string[]) {
    const { source, target, alignments } = verse;
    const norm = target.map(w => normalizeTarget(w.text));
    const bump = (k: string, by = 1) => { g[k] = (g[k] || 0) + by; };
    const predLinks = new Set<string>();
    const suggestionOf = new Map<number, TScoredAlignment>();
    for (const a of predicted) {
        for (const i of a.source) {
            suggestionOf.set(i, a);
            for (const j of a.target) predLinks.add(`${i}-${j}`);
        }
    }
    for (const [s, t] of alignments) {
        if (!s.length || !t.length) continue;
        const nLinks = s.length * t.length;
        const right = s.reduce((n, i) => n + t.filter(j => predLinks.has(`${i}-${j}`)).length, 0);
        if (s.length === 1) {
            bump('single_alignments');
            bump('single_links', nLinks);
            bump('single_right', right);
            const own = suggestionOf.get(s[0]);
            if (own && own.source.length > 1) bump('single_suggestedInGroup');
            continue;
        }
        const size = s.length === 2 ? '2' : '3+';
        const seen = groupKeys(s.map(i => source[i])).some(k => engine.groupKeys.has(k));
        const sugs = s.map(i => suggestionOf.get(i));
        const distinct = new Set(sugs.filter(Boolean));
        let outcome: typeof GROUP_OUTCOMES[number];
        if (!distinct.size) outcome = 'none';
        else if (sugs.some(x => !x)) outcome = 'partial';
        else if (distinct.size > 1) outcome = 'split';
        else outcome = [...distinct][0]!.source.length === s.length ? 'exact' : 'superset';
        for (const prefix of ['group', `group${size}`, `group_${seen ? 'seen' : 'unseen'}`]) {
            bump(`${prefix}_alignments`);
            bump(`${prefix}_links`, nLinks);
            bump(`${prefix}_right`, right);
            bump(`${prefix}_${outcome}`);
            bump(`${prefix}_${outcome}_links`, nLinks);
            bump(`${prefix}_${outcome}_right`, right);
        }
        // article + one other word
        const articleAt = s.filter(i => (source[i].strong || '').split(':').pop() === ARTICLE);
        if (s.length === 2 && articleAt.length === 1) {
            const a = articleAt[0];
            const other = s.find(i => i !== a)!;
            const own = suggestionOf.get(a);
            const kind = !own ? 'none' : own.target.every(j => t.includes(j)) ? 'inside' : 'outside';
            bump('article_pairs');
            bump(`article_own_${kind}`);
            bump(`article_outcome_${outcome}`);
            bump('article_links', nLinks);
            bump('article_right', right);
            const otherSug = suggestionOf.get(other);
            if (otherSug && otherSug.target.every(j => t.includes(j))) bump('article_partner_inside');
            if (examples.length < maxExamples && outcome !== 'exact') {
                const show = (x?: TScoredAlignment) => (x ? `"${x.target.map(j => norm[j]).join(' ')}"` : 'none');
                examples.push(`${outcome}: ${source[a].text} ${source[other].text} -> "${t.map(j => norm[j]).join(' ')}"`
                    + `; article got ${show(own)}, ${source[other].text} got ${show(otherSug)}; group seen: ${seen}`);
            }
        }
    }
}

function groupSummary(g: TGroupTally) {
    const r = (k: string) => pct(g[`${k}_right`] || 0, g[`${k}_links`] || 0);
    const out: any = {
        linksFound: { single: r('single'), group: r('group'), group2: r('group2'), group3plus: r('group3+'),
            groupSeen: r('group_seen'), groupUnseen: r('group_unseen') },
        shareOfLinks: { single: pct(g.single_links || 0, (g.single_links || 0) + (g.group_links || 0)) },
        groupSeenPct: pct(g.group_seen_alignments || 0, g.group_alignments || 0),
        outcomes: {}, outcomesSeen: {}, outcomesUnseen: {},
        singleSuggestedInGroupPct: pct(g.single_suggestedInGroup || 0, g.single_alignments || 0),
    };
    for (const o of GROUP_OUTCOMES) {
        out.outcomes[o] = { share: pct(g[`group_${o}`] || 0, g.group_alignments || 0), linksFound: r(`group_${o}`) };
        out.outcomesSeen[o] = pct(g[`group_seen_${o}`] || 0, g.group_seen_alignments || 0);
        out.outcomesUnseen[o] = pct(g[`group_unseen_${o}`] || 0, g.group_unseen_alignments || 0);
    }
    const n = g.article_pairs || 0;
    out.articlePairs = {
        pairs: n, linksFound: pct(g.article_right || 0, g.article_links || 0),
        articleOwn: { inside: pct(g.article_own_inside || 0, n), outside: pct(g.article_own_outside || 0, n), none: pct(g.article_own_none || 0, n) },
        outcomes: Object.fromEntries(GROUP_OUTCOMES.map(o => [o, pct(g[`article_outcome_${o}`] || 0, n)])),
        partnerInside: pct(g.article_partner_inside || 0, n),
    };
    return out;
}

const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : 0);

function summary(t: TTally) {
    const missed = t.goldLinks - t.correct;
    return {
        goldLinks: t.goldLinks,
        correct: t.correct,
        wrong: t.wrong,
        missed,
        matchScorePct: pct(t.correct - t.wrong, t.goldLinks),
        // shares of the missed links
        missedPct: Object.fromEntries(MISS_KINDS.map(k => [k, pct(t[k], missed)])),
        // shares of the wrong links
        wrongPct: Object.fromEntries(WRONG_KINDS.map(k => [k, pct(t[k], t.wrong)])),
        // wrong links to the wrong occurrence of a right word, and whether the neighbor anchor would fix them
        wrongOccurrence: { links: t.wrongOccurrence, pctOfWrong: pct(t.wrongOccurrence, t.wrong),
            ...Object.fromEntries(OCC_KINDS.slice(1).map(k => [k, pct(t[k], t.wrongOccurrence)])) },
        // precision of each kind of suggested link
        precisionByKind: Object.fromEntries(CONF_KINDS.map(k => [k,
            { links: t[`correct_${k}`] + t[`wrong_${k}`], precision: pct(t[`correct_${k}`], t[`correct_${k}`] + t[`wrong_${k}`]) }])),
        goldSourceUnseenPct: pct(t.goldSourceUnseen, t.goldSourceWords),
        // pairUnknown split: target word new to the history, or known with other source words
        pairUnknownTargetUnseenPct: pct(t.targetUnseen, t.pairUnknown),
        // missed links whose source word got at least one right link
        missedPartialPct: pct(t.missedPartial, missed),
        // missed links next to a right suggested target of the same source word
        phraseEdgePct: pct(t.phraseEdge, missed),
        // missed links to one of the 30 most common target words, overall and within each kind
        frequentTargetPct: pct(t.frequentTarget, missed),
        // the lostOther kind split by cause, as shares of all missed links
        lostPct: Object.fromEntries(LOST_KINDS.map(k => [k, pct(t[k], missed)])),
        sourceTakenPartialPct: pct(t.sourceTakenPartial, t.lost_sourceTaken),
        // of those partial ones: the missing target word was left unused, and next to the source's suggestion
        partialLeftoverPct: pct(t.partialLeftover, t.sourceTakenPartial),
        partialLeftoverAdjacentPct: pct(t.partialLeftoverAdjacent, t.sourceTakenPartial),
        frequentWithinKindPct: Object.fromEntries(MISS_KINDS.map(k => [k, pct(t[`${k}_frequent`], t[k])])),
    };
}

/** target words in the history, kept up to date as verses are added */
class KnownTargets {
    words = new Set<string>();
    stems = new Set<string>();
    private counts = new Map<string, number>();
    private top: Set<string> | null = null;

    /** counts each distinct target word once per alignment, as LookupSuggester's word counts do */
    add(verse: TAlignedVerse) {
        for (const [s, t] of verse.alignments) {
            if (!s.length || !t.length) continue;
            for (const w of new Set(t.map(j => normalizeTarget(verse.target[j].text)))) {
                this.words.add(w);
                this.stems.add(stem(w));
                this.counts.set(w, (this.counts.get(w) || 0) + 1);
            }
        }
        this.top = null;
    }

    /** the 30 most common aligned target words */
    get frequent(): Set<string> {
        if (!this.top) this.top = new Set([...this.counts].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([w]) => w));
        return this.top;
    }
}

/** the app's suggestions for a verse: lookup, then co-occurrence when an index is given */
function suggestAll(engine: LookupSuggester, verse: TAlignedVerse, cooc: CooccurrenceIndex | null): TScoredAlignment[] {
    const suggestions = engine.suggest(verse.source, verse.target);
    return cooc ? cooc.extend(verse.source, verse.target, suggestions, [], tok => !engine.hasHistory(tok)) : suggestions;
}

/**
 * a lookup engine, the same engine with no confidence cutoff, and the known target words, fed together.
 * add(verse, times) counts a verse that many times in the engines (the book's own verses weigh more).
 */
function makeHistory(verses: TAlignedVerse[], options: object = lookupOptions) {
    const engine = new LookupSuggester(options);
    const loose = new LookupSuggester({ ...options, minConfidence: 0 });
    const known = new KnownTargets();
    const add = (v: TAlignedVerse, times = 1) => {
        if (!v.alignments.length) return;
        for (let k = 0; k < times; k++) {
            engine.addVerse(v);
            loose.addVerse(v);
        }
        known.add(v);
    };
    verses.forEach(v => add(v));
    return { engine, loose, known, add };
}

const addTally = (to: TTally, from: TTally) => { for (const k of Object.keys(from)) to[k] = (to[k] || 0) + from[k]; };

run('diagnose lookup suggester', () => {
    jest.setTimeout(2 * 60 * 60 * 1000);

    test('sort missed and wrong links', () => {
        const out = env.EVAL_OUT || path.join(__dirname, '..', 'results', `diagnose-lookup-${mode}.json`);
        const results: any = { started: new Date().toISOString(), mode, lookupOptions };
        const totals: { [key: string]: TTally } = {};
        const groupTotals: { [key: string]: TGroupTally } = {};
        const formTotals: { [key: string]: { [k: string]: number } } = {};
        const addTotal = (key: string, t: TTally) => addTally(totals[key] = totals[key] || newTally(), t);

        if (mode === 'sequential') {
            const scenarios = env.EVAL_SCENARIOS ? env.EVAL_SCENARIOS.split(',').map(x => x.trim()) : ['alone', 'withOthers'];
            const projects = env.EVAL_PROJECTS ? env.EVAL_PROJECTS.split(/\s+/).filter(Boolean) : listProjects();
            Object.assign(results, { scenarios, projects: {}, coocOptions, meaningPreset, ownWeight });
            for (const project of projects) {
                const others = otherProjectsVerses(project);
                const tuning = TUNING_PROJECTS.includes(project);
                const style = isMeaningBased(project) ? 'meaning' : 'literal';
                const entry: any = results.projects[project] = { tuning, style };
                // the whole book's text, aligned or not, as the host app has it
                let cooc: CooccurrenceIndex | null = null;
                if (coocOptions) {
                    cooc = new CooccurrenceIndex(coocOptions);
                    for (const v of versesInOrder(project)) cooc.addVerse(v.verse.source, v.verse.target);
                }
                for (const scenario of scenarios) {
                    if (scenario === 'withOthers' && !others.length) continue;
                    const h = makeHistory(scenario === 'withOthers' ? others.map(v => v.verse) : [], optionsFor(project));
                    const t = newTally();
                    const stages: { [stage: string]: TTally } = {};
                    const examples: { [kind: string]: string[] } = {};
                    const g: TGroupTally = {};
                    const f: { [k: string]: number } = {};
                    const groupExamples: string[] = [];
                    let alignedBefore = 0;
                    for (const v of versesInOrder(project)) {
                        if (isUsableTestVerse(v.verse)) {
                            const vt = newTally();
                            diagnoseVerse(h.engine, h.loose, h.known, v.verse, vt, examples, cooc);
                            groupCheck(h.engine, v.verse, suggestAll(h.engine, v.verse, cooc), g, groupExamples);
                            if (env.EVAL_FORMS) formCheck(h.engine, v.verse, f);
                            addTally(t, vt);
                            addTally(stages[stageLabel(alignedBefore)] = stages[stageLabel(alignedBefore)] || newTally(), vt);
                        }
                        if (v.verse.alignments.length) {
                            h.add(v.verse, ownWeight);
                            alignedBefore++;
                        }
                    }
                    if (!t.goldLinks) continue;
                    entry[scenario] = {
                        ...summary(t), raw: t, groups: groupSummary(g), groupRaw: g,
                        ...(maxExamples ? { examples, groupExamples } : {}),
                    };
                    for (const key of [scenario, ...(entry.tuning ? [] : [`${scenario} (not tuning)`])]) {
                        const all = groupTotals[key] = groupTotals[key] || {};
                        for (const [k, n] of Object.entries(g)) all[k] = (all[k] || 0) + n;
                        const allForms = formTotals[key] = formTotals[key] || {};
                        for (const [k, n] of Object.entries(f)) allForms[k] = (allForms[k] || 0) + n;
                    }
                    const keys = [scenario, ...(tuning ? [] : [`${scenario} (not tuning)`]), `${scenario} (${style})`,
                        ...(style === 'literal' && !tuning ? [`${scenario} (literal, not tuning)`] : []),
                        ...(scenario === 'alone' && others.length ? ['alone (books with other books)'] : [])];
                    for (const key of keys) {
                        addTotal(key, t);
                        for (const [stage, st] of Object.entries(stages)) addTotal(`${key} @${stage}`, st);
                    }
                    console.log(project, scenario, entry[scenario].matchScorePct, JSON.stringify(entry[scenario].missedPct));
                }
            }
        } else {
            const allGroups = listGroups();
            const groups = env.EVAL_GROUPS ? env.EVAL_GROUPS.split(/\s+/).filter(Boolean) : Object.keys(allGroups).sort();
            Object.assign(results, { maxTest, minTestVerses, groups: {} });
            for (const group of groups) {
                const projects = allGroups[group] || [];
                if (projects.length < 2) continue;
                // same choice of test book as evalSuggesters pickTestBook
                const size = (p: string) => alignedVerses(p).length;
                const bySize = [...projects].sort((a, b) => size(a) - size(b));
                const largest = bySize[bySize.length - 1];
                const project = bySize.find(p => p !== largest && usableTestVerseCount(p) >= minTestVerses);
                if (!project) continue;

                const h = makeHistory(projects.filter(p => p !== project).flatMap(alignedVerses).map(v => v.verse));
                const { test } = splitProject(project, 1, maxTest);
                const t = newTally();
                const examples: { [kind: string]: string[] } = {};
                for (const v of test) diagnoseVerse(h.engine, h.loose, h.known, v.verse, t, examples);
                addTotal('total', t);
                results.groups[group] = {
                    testBook: loadProject(project).bookId, testVerses: test.length, ...summary(t), raw: t,
                    ...(maxExamples ? { examples } : {}),
                };
                const g = results.groups[group];
                console.log(group, g.matchScorePct, JSON.stringify(g.missedPct), JSON.stringify(g.wrongPct));
            }
        }
        // the source words that lose the most: missed plus wrong links
        results.bySource = [...bySource].map(([k, v]) => ({ source: k, ...v, lost: v.missed + v.wrong }))
            .sort((a, b) => b.lost - a.lost).slice(0, 40);
        results.groupTotals = Object.fromEntries(Object.entries(groupTotals).map(([k, g]) => [k, groupSummary(g)]));
        if (env.EVAL_FORMS) {
            results.forms = Object.fromEntries(Object.entries(formTotals)
                .map(([k, f]) => [k, formSummary(f, totals[k]?.pairUnknown || 0)]));
        }
        results.totals = Object.fromEntries(Object.entries(totals).map(([k, t]) => [k, { ...summary(t), raw: t }]));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, JSON.stringify(results, null, 2));
        console.log('TOTALS', JSON.stringify(Object.fromEntries(Object.entries(results.totals)
            .map(([k, v]: [string, any]) => [k, { matchScorePct: v.matchScorePct, missedPct: v.missedPct }])), null, 1));
    });
});
