# Plan: Improve alignment suggestions (after 2.0)

Written 2026-12-13. Follows `plans/alignment-suggester-rewrite.md` (called "the rewrite plan" below), which replaced WordMap with the lookup engine and the co-occurrence fallback. Nothing in this plan has been built or run yet.

**Goal:** raise the match score of suggestions without making them slower or heavier on older computers. The work is ordered so that cheap checks and changes that need no new data come first. Each step has a stopping rule, so a step that doesn't pay off is dropped rather than tuned until it looks good.

## Where things stand

All figures are from the rewrite plan. Each is labeled with the run it came from.

- **Baseline, verse by verse** (`eval/results/sequential-lookup-gapfix.json`, `EVAL_COOC=1`): alone 37.0, with other books 34.6. Without the tuning books: 37.3 and 34.6. With `EVAL_MANUAL=0.5`: 38.5 and 36.3.
- **Book holdout:** 24.8.
- **Regression baseline named by the user:** `2266ef3` (the co-occurrence fallback). That report was qualitative, with no metric given. Since then, the one change to how suggestions are scored is the gap filling fix (`e759dff`), which the eval measured as a small gain. The punctuation rule changed only the eval.
- **Why links are missed, verse by verse, with other books** (from Step 1 of Phase 5, measured before the co-occurrence fallback and the gap fix, so the shares have moved somewhat since):

  | Kind | Share of missed links |
  |---|---|
  | Pair never seen (source word known, never with this target word) | 45.1% |
  | Lost (pair known, lost in assignment or not matched) | 30.2% |
  | Below the cutoff | 9.2% |
  | Source word never seen | 13.6% |
  | Source word never aligned | 1.9% |

- **Missed links cost about 5 times as much as wrong ones** (285,947 missed against 54,295 wrong, with other books). A new link raises the score if it is right more than half the time.
- **Precision by kind of suggestion:** confident 88.8%, weak 77.5%, gap-filled 59–68% after the gap fix.
- **The Greek article G3588** accounts for 11.3% of all missed and wrong links. Grouped answers (2+ source words) make up 29% of answer links, and lookup finds only 23.7% of them, against 53.4% of single-word answers.
- **Already tried and not kept**, so they are not repeated here: swap after greedy assignment; join and merge with a fixed threshold for all languages; matching similar word forms (lcs); moving a word to the occurrence nearest its neighbors; a lower threshold for extending a candidate.

## Rules for every step

These are the rewrite plan's rules, plus two more.

1. **Measure before changing anything.** Run the eval at unchanged code and confirm it reproduces the current baseline file before comparing. Don't edit `src` while a run is starting (ts-jest compiles at startup).
2. **Tune on the 6 tuning projects only, and judge on the other 53 books.** Report verse by verse (alone, with other books, and `EVAL_MANUAL=0.5`) and book holdout.
3. **Accept a change only if:**
   - it raises the held-out score in the verse-by-verse runs;
   - it doesn't lower the score in most language groups;
   - it stays within the Phase 5 limits (see Step 7).

   A gain under about 0.3 points that is mixed across books and groups counts as noise. The swap trial in Step 2b of the rewrite plan was rejected on exactly this.
4. **New: compare with `2266ef3`.** For any change that is kept, also run that commit's suggester on the same eval. This checks that HEAD is still at least as good as the build the user reported as best.
5. **New: bump `LOOKUP_STORE_VERSION`** for any change to what is counted or how target words are normalized. Saved tables are then rebuilt from the books the host app loads.
6. **Don't change `trainingData/`** to fix test verses.
7. **Keep `scripts/training_data_sheet.py` in step** with `eval/` if the test-verse rule, groups or split change.

## Step 0: Baseline and two checks on the eval itself

- **Reproduce the baseline at HEAD.** Run the verse-by-verse eval (with `EVAL_COOC=1`, with and without `EVAL_MANUAL=0.5`), the book holdout, and `eval/diagnoseLookup.test.ts`. Save the results as `*-v2.0.2-baseline.json`.
  - Expected: the same results as `sequential-lookup-gapfix.json`. If they differ, find out why before going on.
  - The miss shares above predate the co-occurrence fallback and the gap fix, so record fresh ones.
- **Run `2266ef3` on the same eval** in a separate worktree (`git worktree add`), not by stashing. The eval files at that commit may differ, so copy HEAD's `eval/` into the worktree and run only its `src`. This gives a numeric value for the user's "best build".
- **Check whether the app adds the current book's new alignments to the history during a session.** This decides whether the verse-by-verse eval matches the app.
  - From the code (read 2026-12-13, not tested): `updateTranslationMemory` and `startTraining` only call `refreshLookupSuggester()`. New counts for the current book are made only in `loadTranslationMemory`, when the host passes a changed `addTranslationMemory` whose SHA changed. Whether gateway-edit passes new USFM after each verse is saved is unknown.
  - Check in gateway-edit: align a verse, move to the next one, and see whether the book's counts are remade (the console log of `loadTranslationMemory`, or the verse count in the settings dialog).
  - **If counts are not updated per verse:** the eval overstates in-app quality early in a book. Add an eval mode where the history includes only what was aligned before the session started. Also consider a cheap fix: when the aligner reports a finished verse, add it to the in-memory table with `addVerse`. This is a separate, small change that could matter more to users than any of the scoring steps below.
- **Add a calibration report to the diagnostic.** For each kind of suggestion (phrase lookup, word-level, morph-extended, attached leftover, gap-filled, co-occurrence), bin the reported confidence and give precision per bin. Step 2 needs it, and it shows which kinds are right less than half the time.

**Stop:** none. This step only measures.

## Step 1: Re-measure gap filling

This is item 2 of the rewrite plan's recommended order.

- Run with `fillGaps` off, and with `gapConfidence` cutoffs.
- Gap-filled precision is now 59–68%. That is above 50%, so it most likely still gains. Turn gap filling off only if the eval says so.
- **Cost:** none to the code.

## Step 2: One calibrated cutoff instead of per-kind constants

**Problem:** the confidence values of the different kinds are on unrelated scales. Phrase lookup gives a probability times a position score. Word-level candidates are multiplied by `wordModelWeight` 0.3. Gap filling uses a fixed 0.05, and co-occurrence uses score × 0.1. `minConfidence` 0.04 is one cutoff across all of them. So the cutoff can't follow the rule that actually decides the score: suggest a link when it is right more than half the time.

**Change:**
- Fit a small map from (kind, raw score) to measured precision on the tuning projects. Use a few bins per kind, or isotonic regression.
- Rank candidates by calibrated precision, and drop those under a single threshold near 0.5. The threshold is tuned, since links within a suggestion aren't independent.
- The map is a few dozen numbers, stored in `DEFAULT_LOOKUP_OPTIONS`. Nothing new is saved per book.
- **Side benefit:** the confidence the aligner receives becomes a real chance of being right. That could later drive how suggestions are shown.

**Target:** the "below the cutoff" kind (9.2% of misses), plus wrong links in kinds whose precision is under 50%.
- Upper bound, inferred: under 9% of misses can be won back, and only the part that is right more than half the time.
- This changes ordering in greedy assignment, so it can also move "lost" links either way.

**Stop:** keep it if held-out verse-by-verse gains at least 0.3 with most groups better; otherwise keep only the calibration report.

## Step 3: Word-order model learned per language group

**Problem:** `positionScore` compares only the relative position of the source and target words in the verse, with one `positionSigma` (0.25) for all languages. The "lost" kind is 30% of misses, and 10% of wrong links are the right word at the wrong occurrence.
- The neighbor-occurrence trial showed word order depends on the language: neighbors point to the right occurrence in English, Spanish, Persian, Vietnamese, Russian and Arabic, but to the wrong one in Hindi, Bengali, Gujarati, Odia, Nepali and Telugu.
- A single fixed rule therefore helps some languages and hurts others. A rule learned from each group's own history doesn't have this problem.

**Change:**
- **Count, per group:** for source words next to each other (i, i+1) that are both aligned, the offset between their target positions (−5…+5, and "far"). This is a jump table, as in HMM alignment models, with about 12 numbers per group. It is additive, so it fits the per-book store.
- **Suggest in two passes:**
  1. Run the current greedy pass, but accept only high-precision links (from the Step 2 calibration). These become anchors, together with the user's own alignments.
  2. Rescore the remaining candidates. Multiply each by the learned chance of its offset from the nearest anchored source neighbor on each side, then assign greedily again.
- **Why this isn't the neighbor rule that failed:** that rule moved finished suggestions toward the neighbors' mean target position in every language, and moved right links as often as wrong ones. Here, the learned table decides how much neighbors matter in each language. Where the table shows word order is free, the factor is close to flat and changes nothing.

**Cost:** one extra scoring pass over the candidates already collected, probably well under 1 ms per verse (to be measured). Saved table size changes by a few numbers per group.

**Stop:**
- Keep it only if the Hindi-family groups don't get worse and the total rises.
- If the first pass shows a gain only with `EVAL_MANUAL` (user anchors) and not without, keep it only for verses that have user alignments, and measure that case separately.

## Step 4: Grouped source words, gated by each language's own grouping rate

This is item 3 of the rewrite plan's recommended order, tried a new way.

**Problem:** joining an article to its neighbor's suggestion was tried with one threshold for all languages. The held-out score went down (13 of 17 groups worse with other books). The likely reason is that joining copies wrong neighbor suggestions.

But how often the article is grouped varies hugely by language: Arabic 95%, Nepali 94%, Russian 94%, Hindi 55%, English 50%, Spanish 26%, Vietnamese 0.2%. One fixed threshold can't fit that spread.

**Diagnostic first** (an addition to `eval/diagnoseLookup.test.ts`, no change to `src`):
- For article + neighbor answers where the neighbor's own suggestion is exactly right, count how often joining would add right links against wrong ones, per language group.
- Do the same where the neighbor's suggestion is partly right, or wrong.
- This shows whether joining is worth doing in high-grouping languages when it is gated on a neighbor that is very likely right.

**Change, only if the diagnostic shows a clear net gain in some groups:**
- **Count, per source key at the morph-class level** (for example the article in the genitive): how often it is grouped with the next or previous word, and how often it is aligned alone or left unaligned. These are two or three counts per key, additive.
- **Join only when both:**
  - the group's own grouping rate for that key is above a threshold (tuned, e.g. 0.8);
  - the neighbor's suggestion is calibrated at or above a high precision (from Step 2).
- So joining happens in Arabic or Russian but not in Spanish or Vietnamese, and only when the neighbor is very likely right.

**Target:** G3588 is 11.3% of all missed and wrong links. "No member suggested" is 39.8% of grouped answers. This step doesn't help that case; only better coverage of the noun can.

**Stop:**
- Drop it if the diagnostic shows no group with a clear net gain.
- After building it, drop it if fewer groups improve than worsen.

## Step 5: Use co-occurrence for "pair never seen", with a calibrated gate

**Problem:** "pair never seen" is the largest kind, at 45% of misses. Of these, 79% are target words the history knows with other source words. The examples show context-specific word choices and multi-word phrases. The co-occurrence fallback now runs only for source words with no history (`onlyUnseen`).

**What was measured before:** running the fallback for every word left without a suggestion raised the score alone (28.5 → 29.7 on the tuning books) but lowered precision (82.7 → 79.0). `onlyUnseen` was better (30.2), so it was adopted. That test had no calibration: co-occurrence links were all cut at one score.

**Change:**
- Let co-occurrence propose links for source words that have history but got no suggestion. Apply the Step 2 calibration, with a separate bin for "source has history".
- Also try it as supporting evidence: multiply a lookup candidate's score by a factor when the book's Dice for that pair is high. This needs no new links, only reordering.
- **Cost:** the index already exists for the current book. Suggesting time grows by one Dice lookup per (free source, free target) pair. That is bounded by verse length and probably under 1 ms (to be measured).

**Stop:** keep it if held-out precision stays within 1 point and the score rises in most groups.

## Step 6 (only if Step 5 falls short): Book-level EM seeded by the lookup counts

Option B (IBM Model 1) was set aside because its table can't be added and subtracted per book. That is still true for the saved store. But the current book's text is already in memory for the co-occurrence index, so a model over **only the current book** needs nothing saved.

**Change:**
- Run a few EM passes of IBM Model 1 over the current book's verses.
- Seed and regularize the word-translation table with the lookup's word counts (as a prior), so it starts from what the history knows.
- Fix the user's alignments and already-aligned verses as known links.
- Use the result in place of Dice for the fallback and for reordering in Step 5.

**Cost:** to be measured. A rough guess, not measured: 5 passes over a 2,578-verse book with sparse tables is tens to hundreds of ms. Run it off the main thread (a worker, or idle callbacks) if it takes more than the 2 s build limit on a slowed CPU. The table should be capped to the top few target words per source key.

**Stop:**
- Do this step only if Step 5 shows that better evidence for unseen pairs is worth having, but Dice is too noisy.
- Drop it if it gains less than 0.5 over Step 5 held-out, or breaks a limit.

## Step 7: Limits, browser check and release

This is item 4 of the rewrite plan's recommended order, and item 1 of its "not done" list.

- **Agree the Phase 5 limits with the user.** As proposed:
  - suggesting takes at most 20 ms per verse;
  - building one book's tables takes at most 2 s;
  - saved tables and heap grow by no more than 50%.
- **Measure in Chrome with the CPU slowed 4x,** in the Styleguidist demo and in gateway-edit, for the largest group (en_ult OT with Psalms):
  - suggestion time per verse;
  - time to build counts and the index when a book loads;
  - heap after load;
  - IndexedDB size.
- **Release** as a 2.1.0 beta only after this check.
  - Update the rewrite plan's baseline pointer and `CLAUDE.md` (which names the baseline file).
  - Update the memory note on the regression baseline if the user picks a new best build.
  - If any UI text changes (for example showing calibrated confidence), add the locale keys to gateway-edit's `src/common/translation.json` too.

## Order and rough size

| Step | Touches `src` | New saved data | Size |
|---|---|---|---|
| 0 Baseline, `2266ef3` run, in-app update check, calibration report | no (eval only), unless the in-app check finds a gap | none | small |
| 1 Gap filling re-measure | maybe one default | none | small |
| 2 Calibrated cutoff | `LookupSuggester`, `cooccurrence` | none | medium |
| 3 Learned word order | `LookupSuggester`, store version | ~12 numbers per group | medium |
| 4 Gated grouping | diagnostic first; then `LookupSuggester`, store version | 2–3 counts per key | medium |
| 5 Co-occurrence for known words | `cooccurrence`, adapter | none | small |
| 6 Book-level EM | new module, maybe a worker | none | large, conditional |
| 7 Limits and browser check | none | none | small |

Steps 2 and 3 depend on Step 0's calibration report. Step 5 depends on Step 2. Steps 1, 4 (diagnostic part) and 7's measurements can run on their own.

## Questions for the user

1. **The Phase 5 limits** (20 ms per verse, 2 s per book build, +50% storage and heap): agree, or set others?
2. **Does gateway-edit pass new USFM to the hook after each saved verse?** If you know, Step 0's in-app check can be skipped.
3. **Calibrated confidence:** if Step 2 makes confidence a real chance of being right, do you want the aligner to show it (for example, dim suggestions under 70%)? That would be a change in `word-aligner-rcl` and is outside this plan unless you want it.
4. **Is `2266ef3` still the build to beat,** or has testing of 2.0.2-beta.0 (which has the gap filling fix) replaced it?
  - answer: no, improve upon current build
