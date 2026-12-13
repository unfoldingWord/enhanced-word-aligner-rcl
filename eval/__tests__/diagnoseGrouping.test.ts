/**
 * Step 4 diagnostic (plans/alignment-suggestions-improvement.md): would joining a source word to the next
 * word's suggestion add more right links than wrong ones, and can that be told apart in advance?
 *
 * Each book is walked verse by verse as in evalSuggesters sequential mode (suggestions with the co-occurrence
 * fallback, then the verse is counted). In every test verse, for each source word i whose next word i+1 has a
 * suggestion S (not covering i), the join "add i to S's source words" is scored against the answer:
 *   addRight / addWrong - links (i, t) for t in S's targets that are / aren't in the answer
 *   remRight / remWrong - i's own suggested links, which the join replaces (case "replace")
 *   net = addRight - addWrong - remRight + remWrong (the change in the match score's numerator)
 * Joins are tallied by:
 *   family   - article (G3588) or other
 *   case     - unsuggested (i had no suggestion) or replace (i had its own)
 *   rate     - how often i's key (Strong's + morphology) was grouped with its next word in the history
 *              so far: few (< EVAL_MIN_SEEN times seen, default 20), <0.5, 0.5-0.8, 0.8-0.9, >=0.9
 *   conf     - S's confidence: <0.2, 0.2-0.5, >=0.5
 *   neighbor - (from the answer, so not usable as a gate) whether S's targets equal the answer's targets
 *              for i+1: exact, partial, wrong
 * Only rate and conf are known when suggesting; neighbor shows what a perfect gate would gain.
 * Merges are also tallied (merge|style|...): when word i has its own suggestion, making it and the next
 * word's suggestion one alignment adds every source × target pair between them; by style (literal or
 * meaning), rate, and how far apart their target words are (touching, gap<=2 words between, apart).
 *
 *   EVAL_SUGGESTERS=1 EVAL_MEANING_PRESET=1 node node_modules/.bin/jest eval/__tests__/diagnoseGrouping.test.ts --coverage=false
 *
 * Environment: EVAL_PROJECTS, EVAL_SCENARIOS (alone, withOthers), EVAL_OPTIONS, EVAL_MEANING_PRESET as in
 * evalSuggesters; EVAL_MIN_SEEN; EVAL_OUT (default eval/results/diagnose-grouping.json).
 */
import fs from 'fs';
import path from 'path';
import { CooccurrenceIndex } from '../../src/suggester/cooccurrence';
import { LookupSuggester, MEANING_BASED_LOOKUP_OPTIONS } from '../../src/suggester/LookupSuggester';
import { TAlignedVerse, TScoredAlignment } from '../../src/suggester/types';
import {
    groupKey, isMeaningBased, isUsableTestVerse, listProjects, otherProjectsVerses, TRefVerse, versesInOrder,
} from '../evalUtils';

const env = process.env;
const lookupOptions = env.EVAL_OPTIONS ? JSON.parse(env.EVAL_OPTIONS) : {};
const meaningPreset = env.EVAL_MEANING_PRESET === '1';
const minSeen = parseInt(env.EVAL_MIN_SEEN || '20', 10);
const ARTICLE = 'G35880';

function optionsFor(project: string) {
    return meaningPreset && isMeaningBased(project) ? { ...MEANING_BASED_LOOKUP_OPTIONS, ...lookupOptions } : lookupOptions;
}

type TTally = { joins: number; addRight: number; addWrong: number; remRight: number; remWrong: number };
type TTallies = { [bucket: string]: TTally };

/** how often each key was grouped with its next source word, learned from the verses counted so far */
class GroupingRates {
    grouped = new Map<string, number>();
    seen = new Map<string, number>();

    static key(verse: TAlignedVerse, i: number): string {
        const t = verse.source[i];
        return `${(t.strong || t.lemma || t.text || '').split(':').pop()}|${t.morph || ''}`;
    }

    addVerse(verse: TAlignedVerse) {
        const alignmentOf = new Map<number, number>();
        verse.alignments.forEach(([s, t], k) => { if (s.length && t.length) s.forEach(i => alignmentOf.set(i, k)); });
        const complete = new Set(verse.alignments.flatMap(a => a[1])).size === verse.target.length;
        for (let i = 0; i + 1 < verse.source.length; i++) {
            const a = alignmentOf.get(i);
            if (a === undefined && !complete) continue; // unaligned in an unfinished verse says nothing
            const key = GroupingRates.key(verse, i);
            this.seen.set(key, (this.seen.get(key) || 0) + 1);
            if (a !== undefined && alignmentOf.get(i + 1) === a) this.grouped.set(key, (this.grouped.get(key) || 0) + 1);
        }
    }

    bucket(key: string): string {
        const n = this.seen.get(key) || 0;
        if (n < minSeen) return 'few';
        const r = (this.grouped.get(key) || 0) / n;
        return r >= 0.9 ? '>=0.9' : r >= 0.8 ? '0.8-0.9' : r >= 0.5 ? '0.5-0.8' : '<0.5';
    }
}

function confBand(c: number): string {
    return c >= 0.5 ? '>=0.5' : c >= 0.2 ? '0.2-0.5' : '<0.2';
}

function tally(t: TTallies, bucket: string, add: { right: number; wrong: number }, rem: { right: number; wrong: number }) {
    const x = t[bucket] = t[bucket] || { joins: 0, addRight: 0, addWrong: 0, remRight: 0, remWrong: 0 };
    x.joins++;
    x.addRight += add.right;
    x.addWrong += add.wrong;
    x.remRight += rem.right;
    x.remWrong += rem.wrong;
}

/** tries every join in one verse and tallies it under each bucket combination used in the report */
function scoreJoins(t: TTallies, verse: TAlignedVerse, suggestions: TScoredAlignment[], rates: GroupingRates,
    style: string) {
    const answer = new Set(verse.alignments.flatMap(([s, tg]) => s.flatMap(i => tg.map(j => `${i}-${j}`))));
    const answerTargets = new Map<number, string>();
    verse.alignments.forEach(([s, tg]) => s.forEach(i => answerTargets.set(i, [...tg].sort((a, b) => a - b).join(','))));
    const suggestionOf = new Map<number, TScoredAlignment>();
    suggestions.forEach(sg => sg.source.forEach(i => suggestionOf.set(i, sg)));
    const count = (i: number, targets: number[]) => {
        let right = 0;
        for (const j of targets) if (answer.has(`${i}-${j}`)) right++;
        return { right, wrong: targets.length - right };
    };
    for (let i = 0; i + 1 < verse.source.length; i++) {
        const s = suggestionOf.get(i + 1);
        if (!s || s.source.includes(i)) continue;
        const own = suggestionOf.get(i);
        if (own) {
            // merge: i's suggestion and the next word's become one alignment (all sources × all targets)
            let right = 0, wrong = 0;
            for (const a of own.source) for (const j of s.target) answer.has(`${a}-${j}`) ? right++ : wrong++;
            for (const b of s.source) for (const j of own.target) answer.has(`${b}-${j}`) ? right++ : wrong++;
            const lo = Math.max(...own.target) < Math.min(...s.target)
                ? Math.min(...s.target) - Math.max(...own.target)
                : Math.min(...own.target) - Math.max(...s.target);
            const gap = lo === 1 ? 'touching' : lo > 1 && lo <= 3 ? 'gap<=2' : 'apart';
            const rate = rates.bucket(GroupingRates.key(verse, i));
            tally(t, `merge|${style}|rate ${rate}|${gap}`, { right, wrong }, { right: 0, wrong: 0 });
            tally(t, `merge|${style}|${gap}`, { right, wrong }, { right: 0, wrong: 0 });
        }
        const add = count(i, s.target);
        const rem = own ? count(i, own.target) : { right: 0, wrong: 0 };
        const strong = (verse.source[i].strong || '').split(':').pop();
        const family = strong === ARTICLE ? 'article' : 'other';
        const kase = own ? 'replace' : 'unsuggested';
        const rate = rates.bucket(GroupingRates.key(verse, i));
        const conf = confBand(s.confidence);
        const want = answerTargets.get(i + 1) || '';
        const got = [...s.target].sort((a, b) => a - b).join(',');
        const neighbor = want === got ? 'exact' : want.split(',').some(j => s.target.includes(+j)) ? 'partial' : 'wrong';
        tally(t, `${family}|${kase}|rate ${rate}|conf ${conf}`, add, rem);
        tally(t, `${family}|${kase}|neighbor ${neighbor}`, add, rem);
        tally(t, `${family}|${kase}|rate ${rate}|neighbor ${neighbor}`, add, rem);
    }
}

function walkBook(project: string, others: TRefVerse[], t: TTallies) {
    const engine = new LookupSuggester(optionsFor(project));
    const rates = new GroupingRates();
    for (const v of others) {
        engine.addVerse(v.verse);
        rates.addVerse(v.verse);
    }
    const book = versesInOrder(project);
    const cooc = new CooccurrenceIndex({});
    for (const v of book) cooc.addVerse(v.verse.source, v.verse.target);
    for (const v of book) {
        if (isUsableTestVerse(v.verse)) {
            let suggestions = engine.suggest(v.verse.source, v.verse.target, []);
            suggestions = cooc.extend(v.verse.source, v.verse.target, suggestions, [], tok => !engine.hasHistory(tok));
            scoreJoins(t, v.verse, suggestions, rates, isMeaningBased(project) ? 'meaning' : 'literal');
        }
        if (v.verse.alignments.length) {
            engine.addVerse(v.verse);
            rates.addVerse(v.verse);
        }
    }
}

const net = (x: TTally) => x.addRight - x.addWrong - x.remRight + x.remWrong;

(env.EVAL_SUGGESTERS ? describe : describe.skip)('Step 4: joining a source word to the next word\'s suggestion', () => {
    test('tally joins by grouping rate, confidence and neighbor', () => {
        const scenarios = (env.EVAL_SCENARIOS || 'alone,withOthers').split(',');
        const projects = env.EVAL_PROJECTS ? env.EVAL_PROJECTS.split(/\s+/).filter(Boolean) : listProjects();
        const results: any = { options: lookupOptions, meaningPreset, minSeen, groups: {} };
        for (const project of projects) {
            const others = otherProjectsVerses(project);
            const group = groupKey(project);
            for (const scenario of scenarios) {
                if (scenario === 'withOthers' && !others.length) continue;
                const g = results.groups[group] = results.groups[group] || {};
                walkBook(project, scenario === 'withOthers' ? others : [], g[scenario] = g[scenario] || {});
            }
        }
        for (const g of Object.values(results.groups) as any[]) {
            for (const t of Object.values(g) as TTallies[]) for (const x of Object.values(t)) (x as any).net = net(x);
        }
        const out = env.EVAL_OUT || path.join(__dirname, '..', 'results', 'diagnose-grouping.json');
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, JSON.stringify(results, null, 1));
        console.log(`results written to ${out}`);
    });
});
