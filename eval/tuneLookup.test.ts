/**
 * Grid search of LookupSuggester options for the match score (+1 per correct link, -1 per incorrect one),
 * on the tuning projects only. Skipped unless EVAL_TUNE is set.
 *
 *   EVAL_TUNE=1 npx jest eval/tuneLookup.test.ts --coverage=false
 *
 * Options (environment variables):
 *   EVAL_TUNE_PROJECTS  space-separated tuning projects (default: the 6 used for the original tuning)
 *   EVAL_SCENARIOS      comma-separated: sameBook, newBook, both (default: newBook,both)
 *   EVAL_TEST_FRACTION  share of each project's complete verses held out for testing (default 0.5)
 *   EVAL_MAX_TEST       test verses per project (default 150)
 *   EVAL_AXES           JSON of option values to try, replacing the default grid
 *   EVAL_OUT            results file (default eval/results/tune-matchScore.json)
 *
 * Options only affect suggesting, not training, so each engine is trained once and the options swapped.
 */
import fs from 'fs';
import path from 'path';
import { DEFAULT_LOOKUP_OPTIONS, LookupSuggester } from '../src/suggester/LookupSuggester';
import { TIndexAlignment } from '../src/suggester/types';
import { addScores, emptyScore, otherProjectsVerses, scoreVerse, splitProject, summarize, TRefVerse, TScore } from './evalUtils';

const env = process.env;
const run = env.EVAL_TUNE ? describe : describe.skip;

export const TUNING_PROJECTS = ['en_ult_gal_book', 'hi_glt_heb_book', 'ta_irv_heb_book', 'es-419_glt_est_book', 'ne_glt_rut_book', 'fa_glt_jas_book'];

/** every combination of the listed values */
function grid(axes: { [k: string]: any[] }): any[] {
    return Object.entries(axes).reduce<any[]>(
        (acc, [k, values]) => acc.flatMap(o => values.map(v => ({ ...o, [k]: v }))), [{}]);
}

const AXES = env.EVAL_AXES ? JSON.parse(env.EVAL_AXES) : {
    minConfidence: [0.04, 0.08, 0.12, 0.2, 0.3, 0.4, 0.5],
    fillGaps: [true, false],
    minAttachProb: [0, 0.02, 0.05, 0.1, 0.2, 0.3],
    minWordProb: [0.1, 0.2, 0.3],
    wordModelWeight: [0.8, 0.5, 0.3],
};

run('tune lookup options for the match score', () => {
    jest.setTimeout(4 * 60 * 60 * 1000);

    test('grid', () => {
        const projects = env.EVAL_TUNE_PROJECTS ? env.EVAL_TUNE_PROJECTS.split(/\s+/).filter(Boolean) : TUNING_PROJECTS;
        const testFraction = parseFloat(env.EVAL_TEST_FRACTION || '0.5');
        const maxTest = parseInt(env.EVAL_MAX_TEST || '150', 10);
        const scenarios = (env.EVAL_SCENARIOS || 'newBook,both').split(',').map(s => s.trim()).filter(Boolean);

        // train once per project and scenario
        const cases: { engine: LookupSuggester; test: TRefVerse[] }[] = [];
        for (const project of projects) {
            const { train, test } = splitProject(project, testFraction, maxTest);
            const others = otherProjectsVerses(project);
            for (const scenario of scenarios) {
                const trainSet = scenario === 'sameBook' ? train : scenario === 'newBook' ? others : [...others, ...train];
                if (!trainSet.length || !test.length) continue;
                const engine = new LookupSuggester();
                trainSet.forEach(v => engine.addVerse(v.verse));
                cases.push({ engine, test });
            }
        }

        const rows: any[] = [];
        for (const options of grid(AXES)) {
            let total: TScore = emptyScore();
            for (const { engine, test } of cases) {
                (engine as any).options = { ...DEFAULT_LOOKUP_OPTIONS, ...options };
                const score = emptyScore();
                for (const v of test) {
                    scoreVerse(score, v.verse, engine.suggest(v.verse.source, v.verse.target)
                        .map(a => [a.source, a.target] as TIndexAlignment));
                }
                total = addScores(total, score);
            }
            rows.push({ options, ...summarize(total) });
        }
        rows.sort((a, b) => b.matchScore - a.matchScore);

        const out = env.EVAL_OUT || path.join(__dirname, 'results', 'tune-matchScore.json');
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, JSON.stringify({ projects, scenarios, testFraction, maxTest, axes: AXES, cases: cases.length, rows }, null, 2));
        const defaults = rows.find(r => Object.entries(r.options).every(([k, v]) => (DEFAULT_LOOKUP_OPTIONS as any)[k] === v));
        console.log('DEFAULTS', JSON.stringify(defaults));
        console.log('TOP 15\n' + rows.slice(0, 15).map(r => JSON.stringify(r)).join('\n'));
    });
});
