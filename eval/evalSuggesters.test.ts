/**
 * Compares alignment suggesters on trainingData/ (plans/alignment-suggester-rewrite.md, Phase 0).
 * Skipped unless EVAL_SUGGESTERS is set, so `yarn test` doesn't run it.
 *
 *   EVAL_SUGGESTERS=1 npx jest eval/evalSuggesters.test.ts --coverage=false
 *
 * Options (environment variables):
 *   EVAL_PROJECTS   space-separated project names (default: all in trainingData/)
 *   EVAL_ENGINES    comma-separated: lookup, wordmap (default: lookup)
 *   EVAL_SCENARIOS  comma-separated: sameBook, newBook, both (default: all)
 *   EVAL_MAX_TEST   test verses per project (default 150)
 *   EVAL_TEST_FRACTION  share of a project's complete verses held out for testing (default 0.1)
 *   EVAL_OPTIONS    JSON of LookupSuggester options to override
 *   EVAL_OUT        results file (default eval/results/<engines>-<time>.json)
 *
 * Scenarios, all scored on the same held-out complete verses of each project:
 *   sameBook - learn from the rest of the book only
 *   newBook  - learn only from the other projects in the same target language (a new book)
 *   both     - other projects plus the rest of the book (what the app has)
 */
import fs from 'fs';
import path from 'path';
import { LookupSuggester } from '../src/suggester/LookupSuggester';
import { TIndexAlignment } from '../src/suggester/types';
import {
    addScores, emptyScore, listProjects, loadProject, otherProjectsVerses, scoreVerse, splitProject, summarize,
    TRefVerse, TScore,
} from './evalUtils';
import { trainWordMap } from './wordmapBaseline';

const env = process.env;
const run = env.EVAL_SUGGESTERS ? describe : describe.skip;

const engines = (env.EVAL_ENGINES || 'lookup').split(',').map(s => s.trim()).filter(Boolean);
const scenarios = (env.EVAL_SCENARIOS || 'sameBook,newBook,both').split(',').map(s => s.trim()).filter(Boolean);
const maxTest = parseInt(env.EVAL_MAX_TEST || '150', 10);
const testFraction = parseFloat(env.EVAL_TEST_FRACTION || '0.1');
const lookupOptions = env.EVAL_OPTIONS ? JSON.parse(env.EVAL_OPTIONS) : {};

function heapMB() {
    if ((global as any).gc) (global as any).gc();
    return Math.round(process.memoryUsage().heapUsed / 1e5) / 10;
}

run('evaluate alignment suggesters', () => {
    jest.setTimeout(6 * 60 * 60 * 1000);

    test('score', async () => {
        const projects = env.EVAL_PROJECTS ? env.EVAL_PROJECTS.split(/\s+/).filter(Boolean) : listProjects();
        const results: any = {
            started: new Date().toISOString(), engines, scenarios, maxTest, testFraction, lookupOptions, projects: {}, totals: {},
        };
        const totals: { [key: string]: TScore } = {};
        // silence the training code's console output
        const log = console.log;
        const warn = console.warn;

        for (const project of projects) {
            const data = loadProject(project);
            const isNT = data.origLang === 'ugnt';
            const { train, test } = splitProject(project, testFraction, maxTest);
            if (!test.length) continue;
            const others = scenarios.some(s => s !== 'sameBook') ? otherProjectsVerses(project) : [];
            results.projects[project] = { languageId: data.languageId, testVerses: test.length };

            for (const scenario of scenarios) {
                const trainSet: TRefVerse[] = scenario === 'sameBook' ? train
                    : scenario === 'newBook' ? others : [...others, ...train];
                if (!trainSet.length) continue;

                for (const engine of engines) {
                    const key = `${engine}/${scenario}`;
                    const score = emptyScore();
                    const info: any = { trainVerses: trainSet.length };
                    let suggest: (v: TRefVerse) => TIndexAlignment[];
                    const heapBefore = heapMB();

                    if (engine === 'lookup') {
                        const start = Date.now();
                        const engineA = new LookupSuggester(lookupOptions);
                        trainSet.forEach(v => engineA.addVerse(v.verse));
                        info.trainSeconds = (Date.now() - start) / 1000;
                        info.heapMB = Math.round((heapMB() - heapBefore) * 10) / 10;
                        info.serializedMB = Math.round(JSON.stringify(engineA.serialize()).length / 1e5) / 10;
                        suggest = v => engineA.suggest(v.verse.source, v.verse.target)
                            .map(a => [a.source, a.target] as TIndexAlignment);
                    } else if (engine === 'wordmap') {
                        console.log = () => {};
                        console.warn = () => {};
                        try {
                            const wm = await trainWordMap(trainSet, test, { project, bookId: data.bookId }, isNT);
                            info.trainSeconds = wm.trainSeconds;
                            info.trainedVerses = wm.trainedVerses;
                            info.trimmedVerses = wm.trimmedVerses;
                            info.heapMB = Math.round((heapMB() - heapBefore) * 10) / 10;
                            suggest = v => wm.suggest(v.verse);
                        } finally {
                            console.log = log;
                            console.warn = warn;
                        }
                    } else {
                        throw new Error(`unknown engine ${engine}`);
                    }

                    const start = Date.now();
                    for (const v of test) scoreVerse(score, v.verse, suggest(v));
                    info.suggestMsPerVerse = Math.round((Date.now() - start) / test.length);
                    results.projects[project][key] = { ...info, ...summarize(score), raw: score };
                    totals[key] = addScores(totals[key] || emptyScore(), score);
                    log(`${project} ${key}: ${JSON.stringify({ ...info, ...summarize(score) })}`);
                }
            }
        }

        for (const [key, score] of Object.entries(totals)) results.totals[key] = summarize(score);
        log('TOTALS', JSON.stringify(results.totals, null, 2));
        const out = env.EVAL_OUT || path.join(__dirname, 'results',
            `${engines.join('+')}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, JSON.stringify(results, null, 2));
        log(`results written to ${out}`);
    });
});
