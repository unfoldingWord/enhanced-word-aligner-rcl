/**
 * Could the literal Bible in the same language help suggestions for a meaning-based one (ULT for UST, GLT
 * for GST)? plans/alignment-suggestions-improvement.md, "Later: meaning-based texts", idea 3.
 * Measures only; nothing in src changes.
 *
 * Each meaning-based book is walked verse by verse as the app suggests (its group's other books, own-book
 * weight, the meaning-based settings, co-occurrence). The literal evidence is the count table of every
 * literal book with the same target language and testament: `all` includes the same book when the literal
 * Bible has it aligned too; `otherBooks` leaves it out.
 *   coverage - answer links by whether the suggestions had them, whether the meaning-based history knew the
 *              pair, and whether the literal counts know it
 *   fallback - for each source word left with no suggestion: the target word not used by any suggestion with
 *              the highest literal probability (the most specific key level with alignments, as lookup
 *              uses), bucketed by that probability; right or wrong against the answer. A bucket adds to the
 *              score only if its links are right more than half the time.
 *
 * Skipped unless EVAL_SUGGESTERS is set:
 *   EVAL_SUGGESTERS=1 node --expose-gc node_modules/.bin/jest eval/__tests__/measureLiteralEvidence.test.ts --coverage=false
 * Environment: EVAL_SCENARIOS (alone,withOthers), EVAL_OWN_WEIGHT, EVAL_OUT.
 */
import fs from 'fs';
import path from 'path';
import { CooccurrenceIndex } from '../../src/suggester/cooccurrence';
import { LookupSuggester, MEANING_BASED_LOOKUP_OPTIONS, normalizeTarget, sourceKeys } from '../../src/suggester/LookupSuggester';
import { OWN_BOOK_WEIGHT } from '../../src/suggester/lookupStore';
import { TSourceToken } from '../../src/suggester/types';
import { alignedVerses, isMeaningBased, isUsableTestVerse, listProjects, loadProject, otherProjectsVerses, versesInOrder } from '../evalUtils';

const env = process.env;
const run = env.EVAL_SUGGESTERS ? describe : describe.skip;
const ownWeight = env.EVAL_OWN_WEIGHT ? parseInt(env.EVAL_OWN_WEIGHT, 10) : OWN_BOOK_WEIGHT;
const BUCKETS = [0.05, 0.1, 0.2, 0.3, 0.5, 0.7, 1.01];
const bucketLabel = (p: number) => { const i = BUCKETS.findIndex(b => p < b); return i <= 0 ? '<0.05' : `${BUCKETS[i - 1]}-${BUCKETS[i] > 1 ? 1 : BUCKETS[i]}`; };

/** the word's probability for the source token at the most specific key level with alignments; -1 if no level has any */
function pairProb(engine: LookupSuggester, token: TSourceToken, word: string): number {
    const k = sourceKeys(token);
    for (let level = 0; level < 4; level++) {
        const v = k[level] || (level === 1 ? k[0] : '');
        if (!v) continue;
        const key = `${level}|${v}`;
        const aligned = engine.alignedCount.get(key) || 0;
        if (!aligned) continue;
        return (engine.wordCounts.get(key)?.get(word) || 0) / aligned;
    }
    return -1;
}

const inc = (t: { [k: string]: number }, k: string, by = 1) => { t[k] = (t[k] || 0) + by; };
const testament = (p: string) => (loadProject(p).origLang === 'uhb' ? 'OT' : 'NT');

run('measure the literal Bible as evidence for a meaning-based one', () => {
    jest.setTimeout(2 * 60 * 60 * 1000);

    test('coverage and fallback precision', () => {
        const out = env.EVAL_OUT || path.join(__dirname, '..', 'results', 'measure-literal-evidence.json');
        const scenarios = env.EVAL_SCENARIOS ? env.EVAL_SCENARIOS.split(',').map(x => x.trim()) : ['alone', 'withOthers'];
        const results: any = { started: new Date().toISOString(), ownWeight, scenarios, projects: {}, totals: {} };
        const projects = listProjects();
        for (const project of projects.filter(isMeaningBased)) {
            const d = loadProject(project);
            const literal = projects.filter(p => !isMeaningBased(p) && loadProject(p).languageId === d.languageId
                && testament(p) === testament(project));
            if (!literal.length) continue;
            const sameBook = literal.filter(p => loadProject(p).bookId === d.bookId);
            const lit = {
                all: new LookupSuggester(),
                otherBooks: new LookupSuggester(),
            };
            for (const p of literal) {
                for (const v of alignedVerses(p)) {
                    lit.all.addVerse(v.verse);
                    if (!sameBook.includes(p)) lit.otherBooks.addVerse(v.verse);
                }
            }
            const cooc = new CooccurrenceIndex();
            for (const v of versesInOrder(project)) cooc.addVerse(v.verse.source, v.verse.target);
            const others = otherProjectsVerses(project);
            results.projects[project] = { literal, sameBook };
            for (const scenario of scenarios) {
                if (scenario === 'withOthers' && !others.length) continue;
                const engine = new LookupSuggester(MEANING_BASED_LOOKUP_OPTIONS);
                if (scenario === 'withOthers') others.forEach(v => engine.addVerse(v.verse));
                const t: { [k: string]: number } = {};
                for (const v of versesInOrder(project)) {
                    if (isUsableTestVerse(v.verse)) {
                        const { source, target, alignments } = v.verse;
                        const norm = target.map(w => normalizeTarget(w.text));
                        const predicted = cooc.extend(source, target, engine.suggest(source, target), [], tok => !engine.hasHistory(tok));
                        const predLinks = new Set(predicted.flatMap(a => a.source.flatMap(i => a.target.map(j => `${i}-${j}`))));
                        const usedSource = new Set(predicted.flatMap(a => a.source));
                        const usedTarget = new Set(predicted.flatMap(a => a.target));
                        const gold = new Set<string>();
                        for (const [s, tg] of alignments) for (const i of s) for (const j of tg) gold.add(`${i}-${j}`);
                        for (const link of gold) {
                            const [i, j] = link.split('-').map(Number);
                            inc(t, 'answerLinks');
                            if (predLinks.has(link)) { inc(t, 'cov:suggested'); continue; }
                            const own = pairProb(engine, source[i], norm[j]) > 0 ? 'ownKnown' : 'ownUnknown';
                            for (const which of ['all', 'otherBooks'] as const) {
                                const known = pairProb(lit[which], source[i], norm[j]) > 0 ? 'litKnown' : 'litUnknown';
                                inc(t, `cov:${which}:missed ${own} ${known}`);
                                if (!usedSource.has(i)) inc(t, `cov:${which}:missed, source unsuggested, ${own} ${known}`);
                            }
                        }
                        for (let i = 0; i < source.length; i++) {
                            if (usedSource.has(i)) continue;
                            for (const which of ['all', 'otherBooks'] as const) {
                                let best = -1;
                                let bestJ = -1;
                                for (let j = 0; j < norm.length; j++) {
                                    if (usedTarget.has(j)) continue;
                                    const p = pairProb(lit[which], source[i], norm[j]);
                                    if (p > best) { best = p; bestJ = j; }
                                }
                                if (best <= 0) continue;
                                const key = `fallback:${which} ${bucketLabel(best)}`;
                                inc(t, `${key} links`);
                                if (gold.has(`${i}-${bestJ}`)) inc(t, `${key} right`);
                            }
                        }
                    }
                    if (v.verse.alignments.length) for (let k = 0; k < ownWeight; k++) engine.addVerse(v.verse);
                }
                results.projects[project][scenario] = t;
                for (const key of [`${scenario} (all)`, `${scenario} ${d.languageId}`,
                    `${scenario} (${sameBook.length ? 'literal has this book' : 'literal lacks this book'})`]) {
                    const tot = results.totals[key] = results.totals[key] || {};
                    for (const [k, n] of Object.entries(t)) inc(tot, k, n);
                }
            }
            console.log(project, literal.join(','));
        }
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, JSON.stringify(results, null, 2));
    });
});
