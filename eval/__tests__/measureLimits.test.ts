/**
 * Step 7 (plans/alignment-suggestions-improvement.md): the suggester's costs in Node, per group of books
 * (Bible and testament), as the app's store has them:
 *   bookBuildMs      - counting one book's aligned verses (buildBookCounts), the slowest book of the group
 *   bookSavedMB      - one book's saved table (JSON), the largest; groupSavedMB - all the group's tables
 *   combineMs        - adding every book's saved table into the combined one (LookupSuggester.load + addCounts)
 *   heapMB           - heap held by the combined table and the largest book's co-occurrence index
 *   coocBuildMs      - building the co-occurrence index for the largest book (and training its model, if any)
 *   suggestMs        - suggesting each verse of the largest book with the combined table and the index:
 *                      mean, 95th percentile and slowest, which verse was slowest and its time when
 *                      suggested again (a much lower time means the process was paused, not the verse slow)
 * Browsers on slow computers are slower: the plan's limits are for Chrome with the CPU slowed 4x, which
 * these numbers don't replace.
 *
 *   EVAL_LIMITS=1 node --expose-gc node_modules/.bin/jest eval/__tests__/measureLimits.test.ts --coverage=false
 *
 * Environment: EVAL_COOC (co-occurrence options as JSON), EVAL_GROUPS (space-separated group names; default all), EVAL_OUT (default
 * eval/results/limits.json). Uses only functions that existed before the improvement plan (af676dd), so the
 * same file can measure that version for comparison.
 */
import fs from 'fs';
import path from 'path';
import { CooccurrenceIndex } from '../../src/suggester/cooccurrence';
import { LookupSuggester } from '../../src/suggester/LookupSuggester';
import { buildBookCounts } from '../../src/suggester/lookupStore';
import { alignedVerses, listGroups, versesInOrder } from '../evalUtils';

const env = process.env;
/** co-occurrence options (EVAL_COOC as JSON), e.g. {"knownMinScore":0.5} */
const coocOptions = env.EVAL_COOC ? JSON.parse(env.EVAL_COOC) : {};

function heapMB(): number {
    if ((global as any).gc) (global as any).gc();
    return process.memoryUsage().heapUsed / 1e6;
}

const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

(env.EVAL_LIMITS ? describe : describe.skip)('Step 7: suggester costs per group', () => {
    test('measure build, size, heap and suggestion time', () => {
        const all = listGroups();
        const names = env.EVAL_GROUPS ? env.EVAL_GROUPS.split(/\s+/).filter(Boolean) : Object.keys(all);
        const results: any = { groups: {} };
        for (const name of names) {
            const projects = all[name];
            if (!projects) continue;
            let bookBuildMs = 0;
            let bookSaved = 0;
            let groupSaved = 0;
            const saved: string[] = [];
            let largest = projects[0];
            let largestVerses = 0;
            for (const project of projects) {
                const verses = alignedVerses(project).map(v => v.verse);
                if (verses.length > largestVerses) {
                    largest = project;
                    largestVerses = verses.length;
                }
                const start = performance.now();
                const counts = buildBookCounts(verses);
                bookBuildMs = Math.max(bookBuildMs, performance.now() - start);
                const json = JSON.stringify(counts.serialize());
                bookSaved = Math.max(bookSaved, json.length);
                groupSaved += json.length;
                saved.push(json);
            }

            const heapBefore = heapMB();
            let start = performance.now();
            const combined = new LookupSuggester();
            for (const json of saved) combined.addCounts(LookupSuggester.load(JSON.parse(json)));
            const combineMs = performance.now() - start;

            const book = versesInOrder(largest);
            start = performance.now();
            const cooc = new CooccurrenceIndex(coocOptions);
            for (const v of book) cooc.addVerse(v.verse.source, v.verse.target);
            let coocBuildMs = performance.now() - start;
            // a model trained on first use (ibm1) is trained here, as part of building
            start = performance.now();
            cooc.extend(book[0].verse.source, book[0].verse.target, [], []);
            coocBuildMs += performance.now() - start;
            const heap = heapMB() - heapBefore;

            const suggestOne = (v: typeof book[number]) => {
                const t0 = performance.now();
                const s = combined.suggest(v.verse.source, v.verse.target, []);
                cooc.extend(v.verse.source, v.verse.target, s, [], tok => !combined.hasHistory(tok));
                return performance.now() - t0;
            };
            const times: number[] = [];
            let slowest = { ref: '', ms: 0 };
            for (const v of book) {
                const ms = suggestOne(v);
                times.push(ms);
                if (ms > slowest.ms) slowest = { ref: v.ref, ms };
            }
            // timed again, to tell a slow verse from a pause of the process
            const again = suggestOne(book.find(v => v.ref === slowest.ref)!);
            times.sort((a, b) => a - b);
            results.groups[name] = {
                books: projects.length,
                largestBook: largest,
                largestBookVerses: book.length,
                bookBuildMs: round(bookBuildMs),
                bookSavedMB: round(bookSaved / 1e6, 2),
                groupSavedMB: round(groupSaved / 1e6, 2),
                combineMs: round(combineMs),
                heapMB: round(heap),
                coocBuildMs: round(coocBuildMs),
                suggestMs: {
                    mean: round(times.reduce((a, b) => a + b, 0) / times.length, 2),
                    p95: round(times[Math.floor(times.length * 0.95)], 2),
                    max: round(times[times.length - 1], 2),
                    slowestVerse: slowest.ref,
                    slowestAgain: round(again, 2),
                },
            };
        }
        const out = env.EVAL_OUT || path.join(__dirname, '..', 'results', 'limits.json');
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, JSON.stringify(results, null, 1));
        console.log(`results written to ${out}`);
    });
});
