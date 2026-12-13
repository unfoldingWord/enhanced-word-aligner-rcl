/**
 * Compares alignment suggesters on trainingData/ (plans/alignment-suggester-rewrite.md, Phase 0).
 * Skipped unless EVAL_SUGGESTERS is set, so `yarn test` doesn't run it.
 *
 *   EVAL_SUGGESTERS=1 node --expose-gc node_modules/.bin/jest eval/__tests__/evalSuggesters.test.ts --coverage=false
 *
 * Options (environment variables):
 *   EVAL_MODE       verses (default), bookHoldout or sequential
 *   EVAL_PROJECTS   verses and sequential modes: space-separated project names (default: all in trainingData/)
 *   EVAL_GROUPS     bookHoldout mode: space-separated groups, e.g. en_ult_NT (default: all)
 *   EVAL_ENGINES    comma-separated: lookup (default: lookup). The WordMap baseline was removed in
 *                   version 2.0; its results are in eval/results/bookHoldout-wordmap+lookup.json
 *   EVAL_SCENARIOS  comma-separated; verses mode: sameBook, newBook, both; sequential mode: alone, withOthers
 *                   (default: all of the mode's scenarios)
 *   EVAL_MAX_TEST   test verses per project or test book (default 150)
 *   EVAL_TEST_FRACTION  verses mode: share of a project's complete verses held out (default 0.1)
 *   EVAL_MIN_TEST_VERSES  bookHoldout mode: usable verses a test book needs (default 100)
 *   EVAL_OPTIONS    JSON of LookupSuggester options to override
 *   EVAL_MANUAL     sequential mode: share (0..1) of each verse's answer alignments given to the suggester as
 *                   the user's own, picked by a hash of the reference; only the rest are scored (default 0)
 *   EVAL_COOC       sequential mode: add the co-occurrence fallback over the book's text; JSON of
 *                   CooccurrenceIndex options to override, or 1 for the defaults
 *   EVAL_OWN_WEIGHT  sequential mode: times each of the book's own verses is counted (default: the app's, OWN_BOOK_WEIGHT = 2)
 *   EVAL_MEANING_PRESET  1: meaning-based Bibles (all but ult, glt, rlob, avd) are suggested with MEANING_BASED_LOOKUP_OPTIONS, as
 *                   in the app when the settings dialog's meaning-based switch is on (default: off)
 *   EVAL_OUT        results file (default eval/results/<mode>-<engines>-<time>.json)
 *
 * Groups are target language + Bible (case-insensitive) + testament, as the app groups alignment history.
 *
 * verses mode - scenarios, all scored on the same held-out complete verses of each project:
 *   sameBook - learn from the rest of the book only
 *   newBook  - learn only from the other books in the group (a new book)
 *   both     - other books plus the rest of the book (what the app has)
 *
 * bookHoldout mode - per group with 2+ books: the test book is the smallest book, other than the
 *   group's largest, with at least EVAL_MIN_TEST_VERSES usable verses (complete, reliable word order).
 *   Learn from all the group's other books; score up to EVAL_MAX_TEST of the test book's usable verses.
 *   Results are written after each group.
 *
 * sequential mode - how a user works: start at the beginning of the book and align verse by verse.
 *   Every verse is suggested from the history the user has at that point, scored if it is usable as an
 *   answer key (complete, reliable word order), then its alignments are added to the history.
 *   Lookup only: WordMap would have to retrain after every verse.
 *   alone      - the history is only the book's earlier verses
 *   withOthers - the group's other books, plus the book's earlier verses (books in groups of 2+ only)
 *   Results are also split by how many of the book's verses were aligned before the scored verse
 *   (stages 0-9, 10-49, ...), and totals are given without the 6 tuning projects.
 *   Totals are also given for the literal Bibles alone ("literal") and the meaning-based ones alone
 *   ("meaning"; see isMeaningBased in evalUtils). Book holdout totals are split the same way.
 *   Results are written after each book.
 *
 * Calibration (sequential mode): every suggested link is tallied by how it was made (phrase, word, gap,
 * cooc, or attached for a leftover word added to a suggestion) and by its confidence band, with how many
 * were right. A link raises the match score only when links like it are right more than half the time.
 *
 * Scores (see summarize in evalUtils): matchScore is +1 per correct suggested link (source word,
 * target word) and -1 per incorrect one; missed links count 0. matchScorePct divides it by the answer's links.
 */
import fs from 'fs';
import path from 'path';
import { CooccurrenceIndex } from '../../src/suggester/cooccurrence';
import { LookupSuggester, MEANING_BASED_LOOKUP_OPTIONS } from '../../src/suggester/LookupSuggester';
import { OWN_BOOK_WEIGHT } from '../../src/suggester/lookupStore';
import { TIndexAlignment, TScoredAlignment } from '../../src/suggester/types';
import {
    addScores, alignedVerses, emptyScore, groupKey, isMeaningBased, isUsableTestVerse, listGroups, listProjects, loadProject,
    otherProjectsVerses, scoreVerse, splitProject, stageLabel, summarize, TRefVerse, TScore, TUNING_PROJECTS,
    usableTestVerseCount, versesInOrder,
} from '../evalUtils';

const env = process.env;
const run = env.EVAL_SUGGESTERS ? describe : describe.skip;

const mode = env.EVAL_MODE || 'verses';
const engines = (env.EVAL_ENGINES || 'lookup').split(',').map(s => s.trim()).filter(Boolean);
const scenarios = (env.EVAL_SCENARIOS || 'sameBook,newBook,both').split(',').map(s => s.trim()).filter(Boolean);
const maxTest = parseInt(env.EVAL_MAX_TEST || '150', 10);
const testFraction = parseFloat(env.EVAL_TEST_FRACTION || '0.1');
const minTestVerses = parseInt(env.EVAL_MIN_TEST_VERSES || '100', 10);
const lookupOptions = env.EVAL_OPTIONS ? JSON.parse(env.EVAL_OPTIONS) : {};
const meaningPreset = env.EVAL_MEANING_PRESET === '1';

/**
 * the lookup options for a project: with EVAL_MEANING_PRESET=1, a meaning-based Bible (UST) gets
 * MEANING_BASED_LOOKUP_OPTIONS first, as the app does when its settings switch is on
 */
function optionsFor(project: string) {
    return meaningPreset && isMeaningBased(project) ? { ...MEANING_BASED_LOOKUP_OPTIONS, ...lookupOptions } : lookupOptions;
}
/**
 * times each of the book's own verses is counted (EVAL_OWN_WEIGHT), to weigh it above other books; the default
 * is the app's (OWN_BOOK_WEIGHT)
 */
const ownWeight = env.EVAL_OWN_WEIGHT ? parseInt(env.EVAL_OWN_WEIGHT, 10) : OWN_BOOK_WEIGHT;
const coocOptions = env.EVAL_COOC ? (env.EVAL_COOC === '1' ? {} : JSON.parse(env.EVAL_COOC)) : null;

function heapMB() {
    if ((global as any).gc) (global as any).gc();
    return Math.round(process.memoryUsage().heapUsed / 1e5) / 10;
}

const log = console.log;
const warn = console.warn;

/** trains one engine and scores it on the test verses */
async function runEngine(engine: string, trainSet: TRefVerse[], test: TRefVerse[], project: string)
    : Promise<{ info: any; score: TScore }> {
    const score = emptyScore();
    const info: any = { trainVerses: trainSet.length };
    let suggest: (v: TRefVerse) => TIndexAlignment[];
    const heapBefore = heapMB();

    if (engine === 'lookup') {
        const start = Date.now();
        const engineA = new LookupSuggester(optionsFor(project));
        trainSet.forEach(v => engineA.addVerse(v.verse));
        info.trainSeconds = (Date.now() - start) / 1000;
        info.heapMB = Math.round((heapMB() - heapBefore) * 10) / 10;
        info.serializedMB = Math.round(JSON.stringify(engineA.serialize()).length / 1e5) / 10;
        suggest = v => engineA.suggest(v.verse.source, v.verse.target)
            .map(a => [a.source, a.target] as TIndexAlignment);
    } else {
        throw new Error(`unknown engine ${engine}`);
    }

    const start = Date.now();
    for (const v of test) scoreVerse(score, v.verse, suggest(v));
    info.suggestMsPerVerse = Math.round((Date.now() - start) / test.length);
    return { info, score };
}

const manualShare = parseFloat(env.EVAL_MANUAL || '0');

/** EVAL_MANUAL: the answer alignments given as the user's own (by a hash of reference and index), and the rest */
function splitManual(ref: string, alignments: TIndexAlignment[]): { manual: TIndexAlignment[]; rest: TIndexAlignment[] } {
    if (manualShare <= 0) return { manual: [], rest: alignments };
    const manual: TIndexAlignment[] = [];
    const rest: TIndexAlignment[] = [];
    alignments.forEach((a, k) => (fnv(`${ref}|${k}`) / 0x100000000 < manualShare ? manual : rest).push(a));
    return { manual, rest };
}

function fnv(s: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/** confidence bands for the calibration table: [from, to) */
const CONF_BANDS = [0, 0.02, 0.04, 0.06, 0.08, 0.1, 0.15, 0.2, 0.3, 0.4, 0.6, 0.8, 1.0001];
type TCalibration = { [kind: string]: { [band: string]: { links: number, correct: number } } };

function bandLabel(confidence: number): string {
    for (let b = 0; b + 1 < CONF_BANDS.length; b++) {
        if (confidence < CONF_BANDS[b + 1]) return `${CONF_BANDS[b]}-${Math.min(1, CONF_BANDS[b + 1])}`;
    }
    return '1';
}

/** tallies each suggested link by kind and confidence band, and whether the answer has it */
function tallyCalibration(cal: TCalibration, answer: TIndexAlignment[], suggestions: TScoredAlignment[]) {
    const gold = new Set(answer.flatMap(([src, tgt]) => src.flatMap(i => tgt.map(j => `${i}-${j}`))));
    for (const a of suggestions) {
        const attached = new Set(a.attached || []);
        const band = bandLabel(a.confidence);
        for (const i of a.source) {
            for (const j of a.target) {
                const kind = attached.has(j) ? 'attached' : (a.kind || 'unknown');
                const cell = ((cal[kind] = cal[kind] || {})[band] = cal[kind][band] || { links: 0, correct: 0 });
                cell.links++;
                if (gold.has(`${i}-${j}`)) cell.correct++;
            }
        }
    }
}

function addCalibration(to: TCalibration, from: TCalibration) {
    for (const [kind, bands] of Object.entries(from)) {
        for (const [band, c] of Object.entries(bands)) {
            const cell = ((to[kind] = to[kind] || {})[band] = to[kind][band] || { links: 0, correct: 0 });
            cell.links += c.links;
            cell.correct += c.correct;
        }
    }
}

/** precision and net links (right minus wrong) per kind and band, bands in order, plus a total per kind */
function summarizeCalibration(cal: TCalibration) {
    const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : 0);
    const bandOrder = (b: string) => parseFloat(b);
    return Object.fromEntries(Object.entries(cal).sort().map(([kind, bands]) => {
        const rows = Object.entries(bands).sort((x, y) => bandOrder(x[0]) - bandOrder(y[0]))
            .map(([band, c]) => [band, { links: c.links, precision: pct(c.correct, c.links), net: 2 * c.correct - c.links }]);
        const links = Object.values(bands).reduce((n, c) => n + c.links, 0);
        const correct = Object.values(bands).reduce((n, c) => n + c.correct, 0);
        return [kind, { total: { links, precision: pct(correct, links), net: 2 * correct - links }, ...Object.fromEntries(rows) }];
    }));
}

/**
 * sequential mode: walks a book in order with the lookup engine
 * @param others - verses of the group's other books, learned first ([] for none)
 */
function walkBook(project: string, others: TRefVerse[]) {
    const engine = new LookupSuggester(optionsFor(project));
    let start = Date.now();
    others.forEach(v => engine.addVerse(v.verse));
    const otherBooksSeconds = (Date.now() - start) / 1000;
    // the whole book's text, aligned or not, as the host app has it
    let cooc: CooccurrenceIndex | null = null;
    let coocSeconds = 0;
    let coocHeapMB = 0;
    if (coocOptions) {
        const book = versesInOrder(project);
        const heapBefore = heapMB();
        start = Date.now();
        cooc = new CooccurrenceIndex(coocOptions);
        for (const v of book) cooc.addVerse(v.verse.source, v.verse.target);
        coocSeconds = (Date.now() - start) / 1000;
        coocHeapMB = Math.round((heapMB() - heapBefore) * 10) / 10;
    }
    const score = emptyScore();
    const stages: { [stage: string]: TScore } = {};
    const calibration: TCalibration = {};
    let alignedBefore = 0;
    let suggestMs = 0;
    let addMs = 0;
    for (const v of versesInOrder(project)) {
        if (isUsableTestVerse(v.verse)) {
            start = Date.now();
            const { manual, rest } = splitManual(v.ref, v.verse.alignments);
            let suggestions = engine.suggest(v.verse.source, v.verse.target, manual);
            if (cooc) suggestions = cooc.extend(v.verse.source, v.verse.target, suggestions, manual, t => !engine.hasHistory(t));
            const predicted = suggestions.map(a => [a.source, a.target] as TIndexAlignment);
            suggestMs += Date.now() - start;
            const answer = manual.length ? { ...v.verse, alignments: rest } : v.verse;
            scoreVerse(score, answer, predicted);
            const stage = stageLabel(alignedBefore);
            scoreVerse(stages[stage] = stages[stage] || emptyScore(), answer, predicted);
            tallyCalibration(calibration, answer.alignments, suggestions);
        }
        if (v.verse.alignments.length) {
            start = Date.now();
            for (let k = 0; k < ownWeight; k++) engine.addVerse(v.verse);
            addMs += Date.now() - start;
            alignedBefore++;
        }
    }
    const info = {
        otherBooksVerses: others.length,
        otherBooksSeconds,
        ...(cooc ? { coocSeconds, coocHeapMB, coocVerses: cooc.verseCount } : {}),
        alignedVerses: alignedBefore,
        suggestMsPerVerse: score.verses ? Math.round((10 * suggestMs) / score.verses) / 10 : 0,
        addMsPerVerse: alignedBefore ? Math.round((100 * addMs) / alignedBefore) / 100 : 0,
        serializedMB: Math.round(JSON.stringify(engine.serialize()).length / 1e5) / 10,
    };
    return { info, score, stages, calibration };
}

function writeResults(results: any, totals: { [key: string]: TScore }, out: string) {
    results.totals = {};
    for (const [key, score] of Object.entries(totals)) results.totals[key] = summarize(score);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(results, null, 2));
}

/**
 * bookHoldout mode: picks the test book of a group
 * @returns the test project, or a reason the group is skipped
 */
export function pickTestBook(projects: string[]): { project?: string; skipped?: string } {
    if (projects.length < 2) return { skipped: 'only one book' };
    const size = (p: string) => alignedVerses(p).length;
    const bySize = [...projects].sort((a, b) => size(a) - size(b));
    const largest = bySize[bySize.length - 1];
    const project = bySize.find(p => p !== largest && usableTestVerseCount(p) >= minTestVerses);
    return project ? { project } : { skipped: `no book besides the largest has ${minTestVerses}+ usable verses` };
}

run('evaluate alignment suggesters', () => {
    jest.setTimeout(12 * 60 * 60 * 1000);

    test('score', async () => {
        const out = env.EVAL_OUT || path.join(__dirname, '..', 'results',
            `${mode}-${engines.join('+')}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
        const results: any = {
            started: new Date().toISOString(), mode, engines, maxTest, lookupOptions, meaningPreset, totals: {},
        };
        const totals: { [key: string]: TScore } = {};

        if (mode === 'bookHoldout') {
            Object.assign(results, { minTestVerses, groups: {} });
            const allGroups = listGroups();
            const groups = env.EVAL_GROUPS ? env.EVAL_GROUPS.split(/\s+/).filter(Boolean) : Object.keys(allGroups).sort();
            for (const group of groups) {
                const projects = allGroups[group] || [];
                const { project, skipped } = pickTestBook(projects);
                if (!project) {
                    results.groups[group] = { books: projects, skipped };
                    log(`${group}: skipped, ${skipped}`);
                    continue;
                }
                const trainSet = projects.filter(p => p !== project).flatMap(alignedVerses);
                const { test } = splitProject(project, 1, maxTest);
                const trainBooks = projects.filter(p => p !== project).map(p => loadProject(p).bookId);
                const entry: any = results.groups[group] = {
                    testBook: loadProject(project).bookId, trainBooks, testVerses: test.length,
                };
                const style = isMeaningBased(project) ? 'meaning' : 'literal';
                entry.style = style;
                for (const engine of engines) {
                    const { info, score } = await runEngine(engine, trainSet, test, project);
                    entry[engine] = { ...info, ...summarize(score), raw: score };
                    totals[engine] = addScores(totals[engine] || emptyScore(), score);
                    totals[`${engine} (${style})`] = addScores(totals[`${engine} (${style})`] || emptyScore(), score);
                    log(`${group} test ${entry.testBook} ${engine}: ${JSON.stringify({ ...info, ...summarize(score) })}`);
                }
                writeResults(results, totals, out); // keep what's done if the run stops
            }
        } else if (mode === 'sequential') {
            if (engines.some(e => e !== 'lookup')) throw new Error('sequential mode runs the lookup engine only');
            const seqScenarios = env.EVAL_SCENARIOS ? scenarios : ['alone', 'withOthers'];
            Object.assign(results, { scenarios: seqScenarios, manualShare, tuningProjects: TUNING_PROJECTS, coocOptions, projects: {} });
            const projects = env.EVAL_PROJECTS ? env.EVAL_PROJECTS.split(/\s+/).filter(Boolean) : listProjects();
            const add = (key: string, score: TScore) => { totals[key] = addScores(totals[key] || emptyScore(), score); };
            const calibrations: { [key: string]: TCalibration } = {};
            for (const project of projects) {
                const others = otherProjectsVerses(project);
                const tuning = TUNING_PROJECTS.includes(project);
                const style = isMeaningBased(project) ? 'meaning' : 'literal';
                const entry: any = results.projects[project] = { group: groupKey(project), tuning, style };
                for (const scenario of seqScenarios) {
                    if (scenario === 'withOthers' && !others.length) {
                        entry[scenario] = { skipped: 'no other books in the group' };
                        continue;
                    }
                    const { info, score, stages, calibration } = walkBook(project, scenario === 'withOthers' ? others : []);
                    if (!score.verses) {
                        entry[scenario] = { ...info, skipped: 'no usable verses' };
                        continue;
                    }
                    entry[scenario] = {
                        ...info, ...summarize(score), raw: score,
                        stages: Object.fromEntries(Object.entries(stages).map(([k, v]) => [k, summarize(v)])),
                    };
                    const keys = [scenario, ...(tuning ? [] : [`${scenario} (not tuning)`]),
                        `${scenario} (${style})`, ...(tuning || style !== 'literal' ? [] : [`${scenario} (literal, not tuning)`]),
                        ...(scenario === 'alone' && others.length ? ['alone (books with other books)'] : [])];
                    for (const key of keys) {
                        add(key, score);
                        for (const [stage, st] of Object.entries(stages)) add(`${key} @${stage}`, st);
                        addCalibration(calibrations[key] = calibrations[key] || {}, calibration);
                    }
                    log(`${project} ${scenario}: ${JSON.stringify({ ...info, ...summarize(score) })}`);
                }
                results.calibration = Object.fromEntries(Object.entries(calibrations)
                    .map(([key, cal]) => [key, summarizeCalibration(cal)]));
                writeResults(results, totals, out); // keep what's done if the run stops
            }
        } else {
            Object.assign(results, { scenarios, testFraction, projects: {} });
            const projects = env.EVAL_PROJECTS ? env.EVAL_PROJECTS.split(/\s+/).filter(Boolean) : listProjects();
            for (const project of projects) {
                const { train, test } = splitProject(project, testFraction, maxTest);
                if (!test.length) continue;
                const others = scenarios.some(s => s !== 'sameBook') ? otherProjectsVerses(project) : [];
                results.projects[project] = { group: groupKey(project), testVerses: test.length };

                for (const scenario of scenarios) {
                    const trainSet: TRefVerse[] = scenario === 'sameBook' ? train
                        : scenario === 'newBook' ? others : [...others, ...train];
                    if (!trainSet.length) continue;
                    for (const engine of engines) {
                        const key = `${engine}/${scenario}`;
                        const { info, score } = await runEngine(engine, trainSet, test, project);
                        results.projects[project][key] = { ...info, ...summarize(score), raw: score };
                        totals[key] = addScores(totals[key] || emptyScore(), score);
                        log(`${project} ${key}: ${JSON.stringify({ ...info, ...summarize(score) })}`);
                    }
                }
            }
        }

        writeResults(results, totals, out);
        log('TOTALS', JSON.stringify(results.totals, null, 2));
        log(`results written to ${out}`);
    });
});
