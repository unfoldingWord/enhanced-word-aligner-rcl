/**
 * Scoring harness for alignment suggesters (plans/alignment-suggester-rewrite.md, Phase 0).
 * Reads trainingData/<project>.json (made by scripts/extractTrainingData.js).
 */
import fs from 'fs';
import path from 'path';
import { TAlignedVerse, TIndexAlignment } from '../src/suggester/types';
import { isMeaningBasedBible } from '../src/suggester/LookupSuggester';

export const TRAINING_DATA_DIR = path.join(__dirname, '..', 'trainingData');

export interface TProjectData {
    project: string;
    languageId: string;
    resourceId: string;
    bookId: string;
    origLang: 'ugnt' | 'uhb';
    verses: { [ref: string]: TAlignedVerse & { sourceOrder: string; targetOrder: string } };
}

export interface TRefVerse {
    project: string;
    bookId: string;
    ref: string; // chapter:verse
    verse: TAlignedVerse;
}

/** the 6 projects lookup's settings were tuned on; leave them out when judging a change */
export const TUNING_PROJECTS = ['en_ult_gal_book', 'hi_glt_heb_book', 'ta_irv_heb_book', 'es-419_glt_est_book', 'ne_glt_rut_book', 'fa_glt_jas_book'];

export function listProjects(): string[] {
    return fs.readdirSync(TRAINING_DATA_DIR)
        .filter(f => f.endsWith('.json') && f !== 'index.json')
        .map(f => f.replace(/\.json$/, ''))
        .sort();
}

const cache: { [project: string]: TProjectData } = {};
export function loadProject(project: string): TProjectData {
    if (!cache[project]) {
        cache[project] = JSON.parse(fs.readFileSync(path.join(TRAINING_DATA_DIR, `${project}.json`), 'utf8'));
    }
    return cache[project];
}

/**
 * a target token with no letter and no decimal digit. The aligner's lexer keeps some punctuation as
 * words, such as ৷ (U+09F7), which Bengali texts use as the danda; translators leave it unaligned.
 */
export function isPunctuationToken(text: string): boolean {
    return !/[\p{L}\p{Nd}]/u.test(text);
}

/**
 * every target word is aligned, so the verse is a reliable answer key. Punctuation tokens
 * (isPunctuationToken) may stay unaligned: they're not words the translator had to align.
 */
export function isComplete(verse: TAlignedVerse): boolean {
    if (!verse.alignments.length) return false;
    const used = new Set(verse.alignments.flatMap(a => a[1]));
    return verse.target.every((word, i) => used.has(i) || isPunctuationToken(word.text));
}

/** word order was found from the bible and the verse text, not guessed from file order */
export function hasReliableOrder(verse: any): boolean {
    return verse.sourceOrder === 'bible' && verse.targetOrder === 'text';
}

/** small deterministic hash (FNV-1a) */
function hash(s: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/**
 * Splits a project into training verses and test verses.
 * Test verses are complete, with reliable word order, chosen by a hash of the reference so every
 * engine and run sees the same split.
 */
export function splitProject(project: string, testFraction = 0.1, maxTest = 150): { train: TRefVerse[]; test: TRefVerse[] } {
    const data = loadProject(project);
    const entries = Object.entries(data.verses).map(([ref, verse]) => ({ project, bookId: data.bookId, ref, verse }));
    const candidates = entries
        .filter(e => isComplete(e.verse) && hasReliableOrder(e.verse))
        .map(e => ({ e, h: hash(`${project}|${e.ref}`) }))
        .sort((a, b) => a.h - b.h);
    const testCount = Math.min(maxTest, Math.max(1, Math.round(candidates.length * testFraction)));
    const testRefs = new Set(candidates.slice(0, testCount).map(c => c.e.ref));
    return {
        train: entries.filter(e => !testRefs.has(e.ref) && e.verse.alignments.length),
        test: entries.filter(e => testRefs.has(e.ref)),
    };
}

/**
 * The alignment-history group a project belongs to, as the app groups it: target language, Bible
 * (case-insensitive, since the projects spell some IDs both ways, e.g. ULT and ult) and testament.
 */
/**
 * true when the project's Bible is taken as a meaning-based translation, by the app's own rule: every
 * resource id but the literal ones (LITERAL_RESOURCE_IDS: ult, glt, rlob, avd). Meaning-based alignments
 * group words far more freely, so their scores are reported apart from the literal Bibles'.
 */
export function isMeaningBased(project: string): boolean {
    const resourceId = (loadProject(project).resourceId || '').toLowerCase();
    // ar_avt_psa's "avt" is a mistyped "avd" (user, 2026-12-13); trainingData/ keeps what the project says
    return isMeaningBasedBible(resourceId === 'avt' ? 'avd' : resourceId);
}

export function groupKey(project: string): string {
    const d = loadProject(project);
    return `${d.languageId}_${(d.resourceId || '').toLowerCase()}_${d.origLang === 'uhb' ? 'OT' : 'NT'}`;
}

/** projects grouped by groupKey */
export function listGroups(): { [group: string]: string[] } {
    const groups: { [group: string]: string[] } = {};
    for (const project of listProjects()) {
        const key = groupKey(project);
        (groups[key] = groups[key] || []).push(project);
    }
    return groups;
}

/** all aligned verses of a project */
export function alignedVerses(project: string): TRefVerse[] {
    const data = loadProject(project);
    return Object.entries(data.verses)
        .filter(([, verse]) => verse.alignments.length)
        .map(([ref, verse]) => ({ project, bookId: data.bookId, ref, verse }));
}

/** sort key for a chapter:verse reference; "front" comes first, a range sorts by its first verse */
export function refOrder(ref: string): [number, number] {
    const [chapter, verse] = ref.split(':');
    const v = verse === 'front' ? 0 : parseInt(verse, 10);
    return [parseInt(chapter, 10) || 0, Number.isNaN(v) ? 0 : v];
}

/** every verse of a project in book order, aligned or not, as a user would meet them */
export function versesInOrder(project: string): TRefVerse[] {
    const data = loadProject(project);
    return Object.entries(data.verses)
        .map(([ref, verse]) => ({ project, bookId: data.bookId, ref, verse }))
        .sort((a, b) => {
            const [ca, va] = refOrder(a.ref);
            const [cb, vb] = refOrder(b.ref);
            return ca - cb || va - vb;
        });
}

/** a verse usable as an answer key: complete, with reliable word order */
export function isUsableTestVerse(verse: TAlignedVerse): boolean {
    return isComplete(verse) && hasReliableOrder(verse);
}

/**
 * How many of the book's verses the user has aligned before this one, grouped, so results show how
 * suggestions improve as the user works through a book.
 */
export const STAGES = [[0, 9], [10, 49], [50, 99], [100, 249], [250, Infinity]] as const;
export function stageLabel(alignedBefore: number): string {
    const [lo, hi] = STAGES.find(([l, h]) => alignedBefore >= l && alignedBefore <= h)!;
    return hi === Infinity ? `${lo}+` : `${lo}-${hi}`;
}

/** test verses usable as an answer key: complete, with reliable word order */
export function usableTestVerseCount(project: string): number {
    return Object.values(loadProject(project).verses).filter(v => isComplete(v) && hasReliableOrder(v)).length;
}

/** aligned verses of the other projects in the same group (target language, Bible and testament) */
export function otherProjectsVerses(project: string): TRefVerse[] {
    const group = groupKey(project);
    return listProjects()
        .filter(other => other !== project && groupKey(other) === group)
        .flatMap(alignedVerses);
}

export interface TScore {
    verses: number;
    goldLinks: number;
    predLinks: number;
    correctLinks: number;
    sourceWords: number;
    sourceExact: number; // source words whose suggested target set equals the answer (both may be empty)
    sourceSuggested: number; // source words that got a suggestion
    sourceSuggestedCorrect: number; // of those, exact
}

export const emptyScore = (): TScore => ({
    verses: 0, goldLinks: 0, predLinks: 0, correctLinks: 0,
    sourceWords: 0, sourceExact: 0, sourceSuggested: 0, sourceSuggestedCorrect: 0,
});

const links = (alignments: TIndexAlignment[]) => {
    const set = new Set<string>();
    for (const [s, t] of alignments) for (const i of s) for (const j of t) set.add(`${i}-${j}`);
    return set;
};

const targetsBySource = (alignments: TIndexAlignment[]) => {
    const map = new Map<number, string>();
    for (const [s, t] of alignments) {
        const key = [...t].sort((a, b) => a - b).join(',');
        for (const i of s) map.set(i, key);
    }
    return map;
};

/** adds one verse's result to the running score */
export function scoreVerse(score: TScore, gold: TAlignedVerse, predicted: TIndexAlignment[]) {
    const g = links(gold.alignments);
    const p = links(predicted);
    score.verses++;
    score.goldLinks += g.size;
    score.predLinks += p.size;
    for (const l of p) if (g.has(l)) score.correctLinks++;

    const gm = targetsBySource(gold.alignments);
    const pm = targetsBySource(predicted);
    for (let i = 0; i < gold.source.length; i++) {
        const exact = (gm.get(i) || '') === (pm.get(i) || '');
        score.sourceWords++;
        if (exact) score.sourceExact++;
        if (pm.has(i)) {
            score.sourceSuggested++;
            if (exact) score.sourceSuggestedCorrect++;
        }
    }
}

export function addScores(a: TScore, b: TScore): TScore {
    const out = emptyScore();
    for (const k of Object.keys(out) as (keyof TScore)[]) out[k] = a[k] + b[k];
    return out;
}

export function summarize(s: TScore) {
    const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : 0);
    const precision = pct(s.correctLinks, s.predLinks);
    const recall = pct(s.correctLinks, s.goldLinks);
    const f1 = precision + recall ? Math.round((20 * precision * recall) / (precision + recall)) / 10 : 0;
    const incorrectLinks = s.predLinks - s.correctLinks;
    const matchScore = s.correctLinks - incorrectLinks; // +1 per correct suggested link, -1 per incorrect one
    return {
        verses: s.verses,
        matchScore,
        matchScorePct: pct(matchScore, s.goldLinks), // matchScore per answer link; 100 = every link found, none wrong
        precision,
        recall,
        f1,
        wordExact: pct(s.sourceExact, s.sourceWords), // per source word: suggestion equals the answer
        coverage: pct(s.sourceSuggested, s.sourceWords), // source words that got a suggestion
        suggestedCorrect: pct(s.sourceSuggestedCorrect, s.sourceSuggested), // of suggested words, exact
    };
}
