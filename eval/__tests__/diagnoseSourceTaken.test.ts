/**
 * "Source taken" links (plans/alignment-suggestions-improvement.md, "Miss diagnostic at the current code"):
 * a right link that some candidate had, missed because its source word was given other target words.
 * For each source word that lost a right link this way, compares what was suggested for it (the chosen
 * suggestion) with the best-ranked candidate that has one of the lost links (the alternative):
 *   relation - extends (same source words, more target words, all of the chosen's), shorter (same
 *              source, a subset of the chosen's target words), sameSource (same source, other target
 *              words), otherGroup (other source words)
 *   chosenKind - how the chosen suggestion was made (phrase, word, gap, cooc, coocKnown; joined when
 *              joining to the next word made it)
 *   ratio    - the alternative's rank over the chosen's (none when the chosen isn't a candidate)
 *   gain     - right minus wrong links of the alternative, less those of the chosen, less the right
 *              links of other suggestions whose target words the alternative would take. A first-order
 *              estimate: it ignores what would happen to the rest of the verse.
 * These figures count only words that lost a link, so they are an upper bound: they use the answer to pick the
 * alternative. The fair test is under `decisions`: for every chosen suggestion that is a candidate, the
 * best-ranked other candidate for the same source words (runnerUp:sameSource) and the best-ranked one sharing
 * some but not all of them (runnerUp:otherGroup) that would pass the cutoff, by relation and rank ratio, with
 * the gain of always taking the runner-up instead (gain as above; negative means the current choice is better).
 * Also, for chosen suggestions that are partly right: where the lost target word is (unused, given to
 * another suggestion) and how far it is from the chosen's target words.
 *
 * Verse by verse, as the app suggests (co-occurrence, the meaning-based settings, own-book weight).
 * Skipped unless EVAL_SUGGESTERS is set:
 *   EVAL_SUGGESTERS=1 node --expose-gc node_modules/.bin/jest eval/__tests__/diagnoseSourceTaken.test.ts --coverage=false
 * Environment: EVAL_PROJECTS, EVAL_SCENARIOS (alone,withOthers), EVAL_OPTIONS, EVAL_OWN_WEIGHT, EVAL_OUT;
 * EVAL_EXAMPLES (examples kept per relation).
 */
import fs from 'fs';
import path from 'path';
import { CooccurrenceIndex } from '../../src/suggester/cooccurrence';
import { LookupSuggester, MEANING_BASED_LOOKUP_OPTIONS, normalizeTarget } from '../../src/suggester/LookupSuggester';
import { OWN_BOOK_WEIGHT } from '../../src/suggester/lookupStore';
import { TAlignedVerse, TScoredAlignment } from '../../src/suggester/types';
import { isMeaningBased, isUsableTestVerse, listProjects, otherProjectsVerses, TUNING_PROJECTS, versesInOrder } from '../evalUtils';

const env = process.env;
const run = env.EVAL_SUGGESTERS ? describe : describe.skip;
const lookupOptions = env.EVAL_OPTIONS ? JSON.parse(env.EVAL_OPTIONS) : {};
const ownWeight = env.EVAL_OWN_WEIGHT ? parseInt(env.EVAL_OWN_WEIGHT, 10) : OWN_BOOK_WEIGHT;
const maxExamples = parseInt(env.EVAL_EXAMPLES || '0', 10);
const optionsFor = (project: string) =>
    (isMeaningBased(project) ? { ...MEANING_BASED_LOOKUP_OPTIONS, ...lookupOptions } : lookupOptions);

type TBucket = { words: number; lostLinks: number; gain: number; positive: number; positiveGain: number; negative: number };
const newBucket = (): TBucket => ({ words: 0, lostLinks: 0, gain: 0, positive: 0, positiveGain: 0, negative: 0 });
type TTally = { [k: string]: number };

const sameSet = (a: number[], b: number[]) => a.length === b.length && a.every(x => b.includes(x));
const ratioLabel = (r: number | null) => (r === null ? 'none' : r < 0.25 ? '<0.25' : r < 0.5 ? '0.25-0.5'
    : r < 0.75 ? '0.5-0.75' : r <= 1 ? '0.75-1' : '>1');

function diagnoseVerse(engine: LookupSuggester, cooc: CooccurrenceIndex, verse: TAlignedVerse,
    buckets: { [key: string]: TBucket }, t: TTally, examples: { [k: string]: string[] },
    decisions: { [key: string]: TBucket }) {
    const { source, target, alignments } = verse;
    const norm = target.map(w => normalizeTarget(w.text));
    const lookup = engine.suggest(source, target);
    const predicted: TScoredAlignment[] = cooc.extend(source, target, lookup, [], tok => !engine.hasHistory(tok));
    const candidates = engine.getCandidates(source, target);
    const gold = new Set<string>();
    const goldTargetsOf = new Map<number, number[]>();
    for (const [s, tg] of alignments) for (const i of s) for (const j of tg) {
        gold.add(`${i}-${j}`);
        goldTargetsOf.set(i, [...(goldTargetsOf.get(i) || []), j]);
    }
    const predOf = new Map<number, TScoredAlignment>();
    const targetOwner = new Map<number, TScoredAlignment>();
    for (const a of predicted) {
        a.source.forEach(i => predOf.set(i, a));
        a.target.forEach(j => targetOwner.set(j, a));
    }
    const net = (s: number[], tg: number[]) => {
        let n = 0;
        for (const i of s) for (const j of tg) n += gold.has(`${i}-${j}`) ? 1 : -1;
        return n;
    };
    const rightLinks = (a: TScoredAlignment) => a.source.reduce((n, i) => n + a.target.filter(j => gold.has(`${i}-${j}`)).length, 0);
    const seen = new Set<TScoredAlignment>();

    // every decision, right or wrong: the chosen suggestion against the best other candidate
    const o = engine.options;
    const passes = (c: { kind?: string; rank: number }) => c.rank >= (o.kindCutoffs?.[c.kind as 'phrase' | 'word'] ?? o.minConfidence);
    for (const chosen of predicted) {
        const me = candidates.find(c => sameSet(c.source, chosen.source) && sameSet(c.target, chosen.target));
        if (!me) continue;
        for (const which of ['sameSource', 'otherGroup']) {
            const alt = candidates.find(c => c !== me && passes(c) && (which === 'sameSource'
                ? sameSet(c.source, chosen.source) && !sameSet(c.target, chosen.target)
                : !sameSet(c.source, chosen.source) && c.source.some(i => chosen.source.includes(i))));
            if (!alt) continue;
            const relation = which === 'otherGroup' ? (alt.source.length > chosen.source.length ? 'largerGroup' : 'otherGroup')
                : chosen.target.every(j => alt.target.includes(j)) ? 'extends'
                    : alt.target.every(j => chosen.target.includes(j)) ? 'shorter'
                        : alt.target.some(j => chosen.target.includes(j)) ? 'overlaps' : 'otherWords';
            const sameWords = relation === 'otherWords' && alt.target.length === chosen.target.length
                && alt.target.every((j, k) => norm[j] === norm[chosen.target[k]]);
            const stolen = new Set<TScoredAlignment>();
            for (const j of alt.target) { const x = targetOwner.get(j); if (x && x !== chosen) stolen.add(x); }
            for (const k of alt.source) { const x = predOf.get(k); if (x && x !== chosen) stolen.add(x); }
            const gain = net(alt.source, alt.target) - net(chosen.source, chosen.target)
                - [...stolen].reduce((n, x) => n + rightLinks(x), 0);
            const rel = sameWords ? 'otherOccurrence' : relation;
            const ratio = ratioLabel(alt.rank / me.rank);
            for (const key of [`runnerUp:${which}`, `runnerUp:${which} ${rel}`, `runnerUp:${which} ${rel} ratio:${ratio}`,
                `runnerUp:${which} ratio:${ratio}`, `runnerUp:${which} ${rel} stolen:${stolen.size ? 'yes' : 'no'}`]) {
                const b = decisions[key] = decisions[key] || newBucket();
                b.words++;
                b.gain += gain;
                if (gain > 0) { b.positive++; b.positiveGain += gain; }
                if (gain < 0) b.negative++;
            }
        }
    }

    for (const [i, golds] of goldTargetsOf) {
        const chosen = predOf.get(i);
        if (!chosen) continue;
        const lost = golds.filter(j => !chosen.target.includes(j));
        // links of this word some candidate had
        const reachable = lost.filter(j => candidates.some(c => c.source.includes(i) && c.target.includes(j)));
        if (!reachable.length) continue;
        const alt = candidates.find(c => c.source.includes(i) && reachable.some(j => c.target.includes(j)))!;
        if (seen.has(alt as any)) continue; // one entry per alternative, not per source word of a group
        seen.add(alt as any);

        const inCandidates = candidates.find(c => sameSet(c.source, chosen.source) && sameSet(c.target, chosen.target));
        const joined = !inCandidates && chosen.kind !== 'gap' && chosen.kind !== 'cooc' && chosen.kind !== 'coocKnown';
        const chosenKind = joined ? 'joined' : (chosen.kind || '?');
        const relation = sameSet(alt.source, chosen.source)
            ? (chosen.target.every(j => alt.target.includes(j)) ? 'extends'
                : alt.target.every(j => chosen.target.includes(j)) ? 'shorter' : 'sameSource')
            : 'otherGroup';
        const ratio = inCandidates ? (alt.rank / inCandidates.rank) : null;
        // what the alternative would take from other suggestions
        const stolen = new Set<TScoredAlignment>();
        for (const j of alt.target) {
            const o = targetOwner.get(j);
            if (o && o !== chosen) stolen.add(o);
        }
        for (const k of alt.source) {
            const o = predOf.get(k);
            if (o && o !== chosen) stolen.add(o);
        }
        const gain = net(alt.source, alt.target) - net(chosen.source, chosen.target)
            - [...stolen].reduce((n, o) => n + rightLinks(o), 0);
        const partial = golds.some(j => chosen.target.includes(j));
        for (const key of ['all', `relation:${relation}`, `chosenKind:${chosenKind}`, `ratio:${ratioLabel(ratio)}`,
            `partial:${partial}`, `relation:${relation} ratio:${ratioLabel(ratio)}`, `relation:${relation} partial:${partial}`,
            `altKind:${alt.kind}`, `stolen:${stolen.size ? 'yes' : 'no'}`]) {
            const b = buckets[key] = buckets[key] || newBucket();
            b.words++;
            b.lostLinks += reachable.length;
            b.gain += gain;
            if (gain > 0) { b.positive++; b.positiveGain += gain; }
            if (gain < 0) b.negative++;
        }
        if (partial) {
            for (const j of reachable) {
                const owner = targetOwner.get(j);
                const where = !owner ? 'unused' : 'otherSuggestion';
                const dist = Math.min(...chosen.target.map(k => Math.abs(k - j)));
                t[`partialLost:${where}`] = (t[`partialLost:${where}`] || 0) + 1;
                t[`partialLost:${where} dist:${dist === 1 ? '1' : dist <= 3 ? '2-3' : '4+'}`] = (t[`partialLost:${where} dist:${dist === 1 ? '1' : dist <= 3 ? '2-3' : '4+'}`] || 0) + 1;
                const inside = j > Math.min(...chosen.target) && j < Math.max(...chosen.target);
                if (inside) t[`partialLost:${where} inside`] = (t[`partialLost:${where} inside`] || 0) + 1;
            }
        }
        const ex = examples[relation] = examples[relation] || [];
        if (ex.length < maxExamples) {
            const words = (s: number[], tg: number[]) => `${s.map(k => source[k].text).join(' ')} -> "${tg.map(k => norm[k]).join(' ')}"`;
            ex.push(`chosen ${chosenKind} ${words(chosen.source, chosen.target)} (${chosen.confidence.toFixed(3)}); `
                + `alt ${alt.kind} ${words(alt.source, alt.target)} (${alt.confidence.toFixed(3)}); gain ${gain}; `
                + `answer ${words([i], golds)}; verse: ${norm.join(' ')}`);
        }
    }
}

run('diagnose source taken links', () => {
    jest.setTimeout(2 * 60 * 60 * 1000);

    test('compare the chosen suggestion with the best candidate that has the lost link', () => {
        const out = env.EVAL_OUT || path.join(__dirname, '..', 'results', 'diagnose-source-taken.json');
        const scenarios = env.EVAL_SCENARIOS ? env.EVAL_SCENARIOS.split(',').map(x => x.trim()) : ['alone', 'withOthers'];
        const projects = env.EVAL_PROJECTS ? env.EVAL_PROJECTS.split(/\s+/).filter(Boolean) : listProjects();
        const results: any = { started: new Date().toISOString(), lookupOptions, ownWeight, totals: {} };
        for (const project of projects) {
            const style = isMeaningBased(project) ? 'meaning' : 'literal';
            const tuning = TUNING_PROJECTS.includes(project);
            const others = otherProjectsVerses(project);
            const cooc = new CooccurrenceIndex();
            for (const v of versesInOrder(project)) cooc.addVerse(v.verse.source, v.verse.target);
            for (const scenario of scenarios) {
                if (scenario === 'withOthers' && !others.length) continue;
                const engine = new LookupSuggester(optionsFor(project));
                if (scenario === 'withOthers') others.forEach(v => engine.addVerse(v.verse));
                const key = `${scenario} (${style}${style === 'literal' && tuning ? ', tuning' : ''})`;
                const total = results.totals[key] = results.totals[key] || { goldLinks: 0, buckets: {}, decisions: {}, partial: {}, examples: {} };
                for (const v of versesInOrder(project)) {
                    if (isUsableTestVerse(v.verse)) {
                        for (const [s, tg] of v.verse.alignments) total.goldLinks += s.length * tg.length;
                        diagnoseVerse(engine, cooc, v.verse, total.buckets, total.partial, total.examples, total.decisions);
                    }
                    if (v.verse.alignments.length) for (let k = 0; k < ownWeight; k++) engine.addVerse(v.verse);
                }
            }
            console.log(project);
        }
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, JSON.stringify(results, null, 2));
    });
});
