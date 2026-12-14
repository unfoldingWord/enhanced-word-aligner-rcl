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

- **Reproduce the baseline at HEAD.** Run the verse-by-verse eval (with `EVAL_COOC=1`, with and without `EVAL_MANUAL=0.5`), the book holdout, and `eval/__tests__/diagnoseLookup.test.ts`. Save the results as `*-v2.0.2-baseline.json`.
  - Expected: the same results as `sequential-lookup-gapfix.json`. If they differ, find out why before going on.
  - The miss shares above predate the co-occurrence fallback and the gap fix, so record fresh ones.
- **Run `2266ef3` on the same eval** in a separate worktree (`git worktree add`), not by stashing. The eval files at that commit may differ, so copy HEAD's `eval/` into the worktree and run only its `src`. This gives a numeric value for the user's "best build".
- **Check whether the app adds the current book's new alignments to the history during a session.** This decides whether the verse-by-verse eval matches the app.
  - From the code (read 2026-12-13, not tested): `updateTranslationMemory` and `startTraining` only call `refreshLookupSuggester()`. New counts for the current book are made only in `loadTranslationMemory`, when the host passes a changed `addTranslationMemory` whose SHA changed. Whether gateway-edit passes new USFM after each verse is saved is unknown.
  - Check in gateway-edit: align a verse, move to the next one, and see whether the book's counts are remade (the console log of `loadTranslationMemory`, or the verse count in the settings dialog).
  - **If counts are not updated per verse:** the eval overstates in-app quality early in a book. Add an eval mode where the history includes only what was aligned before the session started. Also consider a cheap fix: when the aligner reports a finished verse, add it to the in-memory table with `addVerse`. This is a separate, small change that could matter more to users than any of the scoring steps below.
- **Add a calibration report to the diagnostic.** For each kind of suggestion (phrase lookup, word-level, morph-extended, attached leftover, gap-filled, co-occurrence), bin the reported confidence and give precision per bin. Step 2 needs it, and it shows which kinds are right less than half the time.

**Stop:** none. This step only measures.

**Step 0 results (2026-12-13).** All runs below are at HEAD after `af676dd`, with `EVAL_COOC=1` for verse by verse.

- **Baseline reproduced.** Verse by verse gives the same raw link counts as `sequential-lookup-gapfix.json` for all 59 books. Book holdout is 24.8, as before.
  - New baseline files: `eval/results/sequential-v2.0.2-baseline.json`, `sequential-manual0.5-v2.0.2-baseline.json` and `bookHoldout-v2.0.2-baseline.json`. They also hold the literal/UST totals and the calibration tables.
  - **Not done:** fresh miss shares from `eval/__tests__/diagnoseLookup.test.ts`.
- **Literal and meaning-based Bibles are now reported apart** (asked for 2026-12-13). UST is a meaning-based text: 3 English OT books, 1,666 of the 24,570 held-out test verses. It scores about a quarter of the literal Bibles' score, which pulled the mixed totals down 2–5 points. `isMeaningBased` and `MEANING_BASED_BIBLES` are in `eval/evalUtils.ts`. Results files now have `(literal)`, `(literal, not tuning)` and `(UST)` totals. See "Later: Suggestions for meaning-based texts".
- **HEAD against `2266ef3`** (the user's best build). Both were run with HEAD's `eval/` in a worktree. The only suggester change between them is the gap filling fix.

  | Run | Mixed totals: `2266ef3` → HEAD | Literal, not tuning: `2266ef3` → HEAD | UST: `2266ef3` → HEAD |
  |---|---|---|---|
  | Verse by verse, alone | 36.8 → 37.0 | 41.7 → 42.0 | 9.9 → 10.1 |
  | Verse by verse, with other books | 34.4 → 34.6 | 38.8 → 39.1 | 12.2 → 12.4 |
  | `EVAL_MANUAL=0.5`, alone | 38.3 → 38.5 | 43.0 → 43.3 | 12.3 → 12.5 |
  | `EVAL_MANUAL=0.5`, with other books | 36.2 → 36.3 | 40.5 → 40.7 | 14.2 → 14.3 |
  | Book holdout | 24.6 → 24.8 | 26.9 → 27.1 | 11.1 → 11.5 |

  - Precision is up 0.5–0.7 points in each run.
  - By book: 39 better and 5 worse alone, and 40 better and 3 worse with other books. No book changed by more than 0.8.
  - HEAD is at least as good as `2266ef3` everywhere, so HEAD is now the baseline. Results: `eval/results/*-2266ef3.json`.
- **In-app check:** fixed and confirmed in the app by the user (see above).
- **Calibration report.**
  - **How it works:** each suggestion now carries `kind` (`phrase`, `word`, `gap` or `cooc`) and `attached` (leftover target words added by `attachLeftovers`). These are optional fields in `TScoredAlignment`; the aligner ignores them, and suggestions are unchanged (raw counts equal the baseline).
  - **Where:** verse-by-verse mode tallies every suggested link by kind and confidence band, under `calibration` in the results files.
  - **Literal Bibles, not tuning, with other books** (precision, share of links):

    | Kind | Precision | Links | Lowest band | Highest band |
    |---|---|---|---|---|
    | phrase | 89.8% | 145,951 | 78.0% at 0.04–0.06 | 96.7% at 0.8–1 |
    | word | 83.6% | 44,534 | 73.1% at 0.02–0.04 | 92.8% at 0.2–0.3 |
    | co-occurrence | 86.8% | 2,500 | 75.2% at 0.02–0.04 | 95.8% at 0.1–0.15 |
    | gap | 59.8% | 20,713 | (always 0.05) | |
    | attached leftover | 62.5% | 23,533 | 46.5% at 0.8–1 (101 links) | 65.8% at 0.2–0.3 |

  - **UST, with other books:** attached leftovers are right 47.0% of the time (net −361 links; alone 42.0%, net −674). Gap filling is right 52.3% of the time, close to break-even. Word-level is right 59.5%, phrase lookup 78.9%.
  - Alone, and with `EVAL_MANUAL=0.5`, the pattern is the same.
- **What this means for the next steps (inferred from the tables):**
  - In the literal Bibles, almost no band of any kind is right less than half the time. So the losses don't come from suggesting weak links, and raising a cutoff can't gain. Step 2 has to look the other way, at links now cut off.
  - The co-occurrence fallback is right 75–96% of the time even at confidences of 0.02–0.1. Its reported confidence (score × 0.1) understates it badly next to the other kinds.
  - An attached leftover word's confidence is its suggestion's confidence, not its own, so it tells little: its precision is flat at 59–66% across bands.
- **Cutoff check (for Step 2; not adopted).** `minConfidence` lowered from 0.04, verse by verse. Results: `eval/results/sequential-minConfidence0.02.json` and `sequential-minConfidence0.json`.

  | `minConfidence` | Literal, not tuning: alone / with others | Tuning books: alone / with others | UST: alone / with others |
  |---|---|---|---|
  | 0.04 (now) | 42.0 / 39.1 | 30.4 / 35.6 | 10.1 / 12.4 |
  | 0.02 | 43.3 / 41.0 | 30.3 / 35.7 | 9.2 / 11.4 |
  | 0 | 43.3 / 41.1 | 29.5 / 35.6 | 8.2 / 10.1 |

  - At 0.02, 36 literal books are better and 9 worse alone, and 40 better and 4 worse with other books.
  - **The catch:** the tuning books show no gain (−0.1 and +0.1), and UST loses about 1 point. The rules say to pick settings on the tuning books, so this can't be adopted as it stands.
  - **Open question for Step 2:** why do the tuning books differ? They may be unrepresentative for this setting, or the gain may be noise in a few large books. Check per language group before deciding.

## Step 1: Re-measure gap filling

This is item 2 of the rewrite plan's recommended order.

- Run with `fillGaps` off, and with `gapConfidence` cutoffs.
- Gap-filled precision is now 59–68%. That is above 50%, so it most likely still gains. Turn gap filling off only if the eval says so.
- **Cost:** none to the code.

**Step 1 results (2026-12-13): gap filling kept as it is.**
- **What was tried:** `gapConfidence` turned out not to be a cutoff. It only labels gap-filled suggestions; nothing filters on it. So the settings tried were:
  - gap filling off;
  - the most target words a gap may take, 1 or 2 against the current 3. This limit was hard-coded; it is now the option `maxGapTargets`, with default 3, so behavior is unchanged. A run at the defaults equals the baseline exactly.
- **Scores** (literal Bibles not used for tuning / tuning books / UST; books and groups are counted on the held-out literal books):

  | Setting | Verse by verse, alone | With other books | `EVAL_MANUAL=0.5`, alone | `EVAL_MANUAL=0.5`, with other books | Book holdout: literal / UST |
  |---|---|---|---|---|---|
  | baseline (on, up to 3) | 42.0 / 30.4 / 10.1 | 39.1 / 35.6 / 12.4 | 43.3 / 31.7 / 12.5 | 40.7 / 37.0 / 14.3 | 27.1 / 11.5 |
  | off | 40.1 / 29.3 / 10.2 | 38.2 / 34.4 / 12.3 | 41.0 / 30.4 / 12.4 | 39.5 / 35.6 / 14.1 | 26.7 / 11.5 |
  | up to 1 | 41.3 / 29.7 / 10.2 | 38.8 / 34.9 / 12.4 | 42.4 / 30.8 / 12.4 | 40.2 / 36.0 / 14.3 | 27.0 / 11.5 |
  | up to 2 | 41.9 / 30.2 / 10.2 | 39.0 / 35.4 / 12.4 | 43.1 / 31.4 / 12.5 | 40.6 / 36.7 / 14.3 | 27.1 / 11.5 |

  - **Off:** precision rises about 2 points, but the score falls 0.4–2.3 in the literal Bibles. More literal books (24–32) and groups (9–13) get worse than better.
  - **Up to 2:** within 0.2 of the baseline everywhere, which is noise by the rules. More books get better than worse (27/16 alone, 27/12 with other books), but the totals still go slightly down, so the losses are in larger books.
  - **UST:** changes by at most 0.1 in every setting, so gap filling is not what holds UST back.
- **Kept:** `fillGaps` on and `maxGapTargets` 3.
- Results: `eval/results/*-gapfill-{off,max1,max2}.json`.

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

**Revised after Step 0 (2026-12-13):**
- The calibration report shows almost no band under 50% in the literal Bibles. Dropping weak links will gain little there.
- The gain has to come from:
  - the candidates now cut off (lowering `minConfidence` to 0.02 gained 1.3–1.9 on held-out literal books, but not on the tuning books, and cost UST about 1 point);
  - putting co-occurrence on the same scale as the other kinds, since its confidence understates it.
- A cutoff per kind, from calibration, may let lower phrase and word links through without letting in the weak attached and gap links that hurt UST.

**Step 2 results (2026-12-13): a lower cutoff for phrase lookups. Adopted: phrase 0.02 (user, 2026-12-13).**

- **Adopted:** `DEFAULT_LOOKUP_OPTIONS.kindCutoffs` is `{ phrase: 0.02 }`.
  - Meaning-based Bibles with the switch on keep phrase 0.04: `MEANING_BASED_LOOKUP_OPTIONS` sets its own `kindCutoffs`, which replaces the default's, as when it was measured.
  - **New baseline:** `eval/results/*-phrase0.02-baseline.json`, run with `EVAL_MEANING_PRESET=1`, as the app does. It was run again after the `avt` → `avd` rename (see Later); the table below is from before it. Its literal books equal the phrase 0.02 runs below exactly, and its meaning-based books equal the `*-meaningPreset.json` runs.
  - Against `*-v2.0.2-baseline.json` (literal not tuning / meaning-based / all books):

    | Run | Before | After |
    |---|---|---|
    | Verse by verse, alone | 42.1 / 10.5 / 37.0 | 43.1 / 11.9 / 38.0 |
    | Verse by verse, with other books | 39.3 / 12.6 / 34.6 | 40.8 / 13.7 / 36.0 |
    | `EVAL_MANUAL=0.5`, alone | 43.4 / 12.8 / 38.5 | 44.5 / 13.6 / 39.5 |
    | `EVAL_MANUAL=0.5`, with other books | 40.9 / 14.5 / 36.3 | 42.5 / 15.1 / 37.7 |
    | Book holdout | 27.5 / 12.2 / 24.8 | 28.3 / 13.5 / 25.7 |

  - Nothing saved changes, so `LOOKUP_STORE_VERSION` stays 2.

- **Why the tuning books showed no gain from `minConfidence` 0.02:** the gain is concentrated in languages with many word forms. By language group, alone: Tamil NT +4.3, Arabic NT +3.1, Russian NT +2.8, Arabic OT (avt, now avd Psalms) +2.6, Telugu +2.4, Arabic OT (avd) +2.4, Odia +2.0, Gujarati +1.8, Bengali +1.5. English and Spanish are flat or slightly down (Spanish OT −0.5, English OT −0.2).
  - Three of the six tuning books are English or Spanish, and all six are small (24–301 test verses). Tamil Hebrews, the one tuning book in a gaining language, has 24.
  - So the tuning set can't show this setting's effect. Inferred from the per-group results; not otherwise tested.
- **Where the gain comes from** (cutoff 0.02 for every kind; totals without tuning books, with other books): phrase lookups +4,991 net right links (88.9% → 87.7% right), word-level +1,417 (78.2% → 75.4%), attached +824, gap −289, co-occurrence −36.
- **New option:** `kindCutoffs` replaces `minConfidence` for `phrase` or `word` candidates. It is empty by default, so suggestions are unchanged; a run at the defaults equals the baseline exactly. Nothing saved changes, so `LOOKUP_STORE_VERSION` stays.
- **Verse by verse** (literal books not used for tuning / tuning books / UST; books and groups counted on the held-out literal books):

  | `kindCutoffs` | Alone | Literal books better/worse | With other books | Literal books better/worse |
  |---|---|---|---|---|
  | none (baseline) | 42.0 / 30.4 / 10.1 | | 39.1 / 35.6 / 12.4 | |
  | phrase 0.03 | 42.5 / 30.4 / 10.0 | 35/8, groups 16/2 | 39.8 / 35.9 / 12.3 | 39/2, groups 13/1 |
  | **phrase 0.02** | 42.9 / 30.4 / 10.0 | 37/8, groups 15/3 | 40.7 / 35.6 / 12.2 | 43/3, groups 14/2 |
  | **phrase 0.01** | 43.3 / 30.4 / 9.7 | 34/11, groups 15/4 | 41.4 / 35.7 / 12.0 | 40/4, groups 13/3 |
  | phrase 0 | 42.9 / 30.1 / 9.4 | 31/15 | 40.8 / 35.6 / 11.3 | 33/13 |
  | phrase 0.02, word 0.03 | 43.2 / 30.4 / 9.6 | 39/7 | 40.8 / 35.7 / 11.9 | 41/4 |
  | phrase 0.01, word 0.03 | 43.5 / 30.4 / 9.4 | 37/10 | 41.5 / 35.8 / 11.6 | 39/5 |
  | phrase 0.02, word 0.05 | 42.6 / 30.2 / 10.2 | 33/15 | 40.4 / 35.3 / 12.5 | 39/7 |
  | word 0.05 | 41.6 / 30.1 / 10.4 | 4/41 | 38.7 / 35.2 / 12.6 | 4/37 |
  | (earlier) every kind 0.02 | 43.3 / 30.3 / 9.2 | 36/9 | 41.0 / 35.7 / 11.4 | 40/4 |

  - Lowering only the phrase cutoff gives about the same gain as lowering every cutoff, at a third to a half of the UST cost.
  - Lowering the word cutoff as well adds little and costs UST more. Raising it helps UST slightly but hurts nearly every literal book.
- **The two best settings, checked further:**

  | Run | Literal: baseline → phrase 0.02 → phrase 0.01 | UST: baseline → 0.02 → 0.01 | Tuning books: baseline → 0.02 → 0.01 |
  |---|---|---|---|
  | `EVAL_MANUAL=0.5`, alone | 43.3 → 44.3 → 44.8 | 12.5 → 12.5 → 12.4 | 31.7 → 32.0 → 32.0 |
  | `EVAL_MANUAL=0.5`, with other books | 40.7 → 42.4 → 43.2 | 14.3 → 14.4 → 14.3 | 37.0 → 37.1 → 37.3 |
  | Book holdout | 27.1 → 28.0 → 28.6 | 11.5 → 11.4 → 11.2 | |

  - With `EVAL_MANUAL=0.5`, 35–43 literal books are better and 3–9 worse; language groups 14–17 better and 1–2 worse.
  - **Worst single books:** at most −0.7 (phrase 0.02) or −1.5 (phrase 0.01), all in books of 15–46 verses, except Hindi Hebrews (a tuning book, 301 verses), at −0.3 to −0.6 (phrase 0.02) and −0.6 to −1.0 (phrase 0.01). **Best:** Tamil Luke, +5.4 to +7.9 (0.02) and +8.6 to +13.7 (0.01).
  - **Speed:** at most 5.0 ms per verse, against 4.4 before. The proposed limit is 20 ms.
- **Against this plan's rules:**
  - Gains on held-out literal books: yes, 0.9–2.5 points in every run.
  - Most language groups better: yes.
  - Within the limits: yes.
  - **Picked on the tuning books: no.** They are flat (−0.3 to +0.3). This needs the user's decision: accept held-out evidence for a one-number change, or first replace the tuning set with one that covers more languages and decide on that.
  - **UST not worse:**
    - phrase 0.02 stays within 0.2, which is noise;
    - phrase 0.01 loses 0.3–0.4 without user alignments and 0.0–0.1 with `EVAL_MANUAL=0.5`; book holdout −0.3.
- Results: `eval/results/*-cutoff-*.json`.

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

**Step 3 results (2026-12-13): not adopted.** The code is in `plans/step3-word-order.patch` (against `43b4427`); `src` is unchanged.

- **What was built:**
  - A jump table per group (`jumpCounts`), with 12 buckets: −5…−1, +1…+5 and farther each way.
  - It counts the step from one source word's targets to the next source word's, when the two are aligned apart. It is learned from the history, with nothing set per language, and saved and combined with the other counts.
  - **Suggesting:** after the first assignment, candidates with rank ≥ `jumpAnchor` and the user's alignments are kept as anchors. The rest are ranked again by `(P(offset) / P(most likely offset))^jumpWeight` for the anchored neighbor on each side, mixed with a flat table by `jumpPrior` (50). Cutoffs and the reported confidence are unchanged.
- **The table does differ by language** (share at +1 / −1): Arabic OT 86 / 3, Russian OT 94 / 1, Spanish OT 83 / 2, English NT 60 / 10; Hindi 19 / 21, Bengali 22 / 27, Tamil 21 / 28, Telugu 19 / 27 (and 10–15% more than 5 words away).
- **First version, factor on rank across all candidates:** worse everywhere: all books 38.0 → 37.7–37.9, and the free-order languages (hi, bn, gu, or, ne, te, ta) −0.4 to −0.8.
  - **Why:** a candidate with no anchored neighbor kept its full rank, while one next to an anchor lost rank at any offset but the most likely. In free-order languages, that favored the far-away occurrence.
- **Second version, fit compared only among candidates for the same source words** (so order picks the occurrence or span, and doesn't move a source word ahead of others). All books, alone / with other books:

  | Run | Baseline | Best (`jumpWeight` 0.5, anchors ≥ 0.3) | Other settings |
  |---|---|---|---|
  | Verse by verse | 38.0 / 38.5 | 38.1 / 38.6 | 37.9–38.1 / 38.4–38.6 |
  | `EVAL_MANUAL=0.5` | 39.5 / 40.1 | 39.6 / 40.2 | 39.5 / 40.0–40.2 |
  | `EVAL_MANUAL=0.5`, only the user's alignments as anchors | 39.5 / 40.1 | 39.5 / 40.1 | |

  - Fixed-order languages gain 0.1–0.3; free-order ones lose 0.1–0.5 in every setting but one, which was level.
  - Weights tried: 0.5, 1 and 2. Anchors tried: rank ≥ 0.15, 0.3 and 0.5, and only the user's alignments.
- **Decision:** the stop rule (the total rises and the Hindi-family groups don't get worse) is not met. The gain is within ±0.2 and would add saved data and a second pass.
  - **Likely reason:** the existing position prior and occurrence matching already settle most occurrence choices, so a learned order has little left to fix. This is inferred, not measured: the number of links the second pass changed wasn't counted.
- Results: `eval/results/sequential-wordorder-w05.json`, `sequential-manual0.5-wordorder-w05.json`, `sequential-manual0.5-wordorder-useronly.json`.

## Step 4: Grouped source words, gated by each language's own grouping rate

This is item 3 of the rewrite plan's recommended order, tried a new way.

**Problem:** joining an article to its neighbor's suggestion was tried with one threshold for all languages. The held-out score went down (13 of 17 groups worse with other books). The likely reason is that joining copies wrong neighbor suggestions.

But how often the article is grouped varies hugely by language: Arabic 95%, Nepali 94%, Russian 94%, Hindi 55%, English 50%, Spanish 26%, Vietnamese 0.2%. One fixed threshold can't fit that spread.

**Diagnostic first** (an addition to `eval/__tests__/diagnoseLookup.test.ts`, no change to `src`):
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

**Step 4 results (2026-12-13): adopted, joining gated by a learned grouping rate (`joinRate` 0.8).**

- **Diagnostic** (`eval/__tests__/diagnoseGrouping.test.ts`, results `eval/results/diagnose-grouping.json`):
  - Every word, not just the article, was tried joined to the next word's suggestion, verse by verse, with the right and wrong links counted.
  - **The gate:** the history's rate of aligning that word together with its next word. It is learned per Strong's number and morphology, with nothing set per language.
  - **The rate separates good joins from bad.**
    - Article with no suggestion of its own, alone: rate ≥ 0.9 net +1081 links, 0.8–0.9 +235, below 0.5 −2959.
    - Other words: ≥ 0.9 +1078, below 0.5 −4392.
  - **Confidence isn't needed as a gate:** at rate ≥ 0.9, joins pay off in every confidence band. Step 2's calibrated-confidence gate in the plan was therefore not used.
  - **Expected:** +0.54 points alone (14 groups better, 1 worse by 0.05) and +0.55 with other books (12 better, 3 worse by 0.05 or less). Russian, Arabic, Bengali, Nepali and Persian would gain most; English, Spanish and Vietnamese hardly move.
- **Built:**
  - `LookupSuggester` counts `nextGrouped` / `nextSeen` per `joinKey` (Strong's number and morphology). They are additive, saved with each book, and taken out with it.
  - After assignment, `joinToNext` goes right to left, so a run of such words joins the same suggestion. It adds a word to its next word's suggestion when the word's rate is ≥ `joinRate`, after at least `joinMinSeen` (20) sightings.
  - A word with a single-word suggestion of its own gives it up (`joinReplace`). Words the user aligned, and words in larger suggestions, are left alone.
  - Joining runs before leftover attachment and gap filling.
  - `LOOKUP_STORE_VERSION` is now 3, so saved books are counted again once.
- **Measured** (all books, alone / with other books; with the option off, the run equals the baseline):

  | Setting | Verse by verse | `EVAL_MANUAL=0.5` | Book holdout |
  |---|---|---|---|
  | baseline | 38.0 / 38.5 | 39.5 / 40.1 | 26.8 |
  | `joinRate` 0.7 | 38.6 / 39.1 | 40.0 / 40.6 | 27.4 (10 groups better, Telugu −0.4) |
  | **`joinRate` 0.8** | **38.6 / 39.0** | **40.0 / 40.6** | **27.4 (10 better, 0 worse)** |
  | `joinRate` 0.9 | 38.5 / 38.9 | | |
  | 0.8, keep the word's own suggestion | 38.5 / 39.0 | | |
  | 0.8, `joinMinSeen` 50 | 38.4 / 39.0 | | |

  - At 0.8:
    - literal Bibles (not tuning) 43.1 → 43.7 / 43.5 → 44.0;
    - meaning-based 11.9 → 12.3 / 13.7 → 14.3;
    - free-order languages 29.9 → 30.3 / 31.1 → 31.5;
    - precision about the same (84.7 / 83.6).
  - **Books at 0.8:** 31 better and 2 worse alone (Tamil John −0.3, Luke −0.1); 33 better and 7 worse with other books (Tamil Hebrews −1.3, Bengali Titus −0.6, the rest −0.2 or less). With `EVAL_MANUAL=0.5`: 31 / 2 and 33 / 6.
  - 0.7 gains the same but makes more books worse (Tamil Hebrews −2.7).
  - **Speed and size:** suggesting 1.24 ms per verse on average (at most 5.2), as before. Counting a verse costs at most 0.47 ms, up from 0.33. The saved size is unchanged at 0.1 MB resolution.
- **New baseline:** `eval/results/*-join0.8-baseline.json` (run with `EVAL_MEANING_PRESET=1`). The other settings' results are `eval/results/sequential-join-*.json`.

## Step 5: Use co-occurrence for "pair never seen", with a calibrated gate

**Problem:** "pair never seen" is the largest kind, at 45% of misses. Of these, 79% are target words the history knows with other source words. The examples show context-specific word choices and multi-word phrases. The co-occurrence fallback now runs only for source words with no history (`onlyUnseen`).

**What was measured before:** running the fallback for every word left without a suggestion raised the score alone (28.5 → 29.7 on the tuning books) but lowered precision (82.7 → 79.0). `onlyUnseen` was better (30.2), so it was adopted. That test had no calibration: co-occurrence links were all cut at one score.

**Change:**
- Let co-occurrence propose links for source words that have history but got no suggestion. Apply the Step 2 calibration, with a separate bin for "source has history".
- Also try it as supporting evidence: multiply a lookup candidate's score by a factor when the book's Dice for that pair is high. This needs no new links, only reordering.
- **Cost:** the index already exists for the current book. Suggesting time grows by one Dice lookup per (free source, free target) pair. That is bounded by verse length and probably under 1 ms (to be measured).

**Stop:** keep it if held-out precision stays within 1 point and the score rises in most groups.

**Step 5 results (2026-12-13): part 1 adopted (co-occurrence for words with history, `knownMinScore` 0.6); part 2 not adopted.**

- **Part 1: co-occurrence links for source words with history but no suggestion.**
  - These are marked with a new kind, `coocKnown`, so the calibration shows them apart from `cooc`.
  - **With the old score cutoff (0.2):** the score stayed level and precision fell 1.4–3.5 points (all books 38.6 / 39.0 → 38.5 / 39.0, precision 84.7 → 83.0).
  - **Precision of `coocKnown` links by score** (verse by verse, alone; score = confidence × 10):

    | Score | Links | Precision | Net links |
    |---|---|---|---|
    | 0.2–0.4 | 8127 | 39.6% | −1689 |
    | 0.4–0.6 | 5661 | 48.0% | −227 |
    | 0.6–0.8 | 1703 | 69.8% | +673 |
    | 0.8–1.0 | 560 | 89.6% | +444 |

    The same split holds with other books, with `EVAL_MANUAL=0.5`, and for meaning-based Bibles (0.6–0.8: 76–81%).
    For comparison, `cooc` links for unseen words are right 74–94% of the time in every band.
  - **Thresholds tried** (all books, alone / with other books; verse by verse, then with `EVAL_MANUAL=0.5`):

    | `knownMinScore` | Verse by verse | `EVAL_MANUAL=0.5` | Books better / worse (verse by verse) |
    |---|---|---|---|
    | baseline (none) | 38.6 / 39.0 | 40.0 / 40.6 | |
    | 0.5 | 38.8 / 39.3 | 40.2 / 40.9 | 46 / 13, 45 / 7 |
    | **0.6** | **38.8 / 39.3** | **40.2 / 40.9** | **48 / 4, 50 / 2** |
    | 0.7 | 38.7 / 39.2 | 40.1 / 40.8 | 41 / 6, 43 / 2 |

  - **At 0.6:**
    - precision is unchanged (84.7 / 83.6);
    - literal Bibles (not tuning) 43.7 → 43.9 / 44.0 → 44.2; meaning-based 12.3 → 12.6 / 14.3 → 14.6;
    - the worst book is Indonesian 3 John (−1.2, a 15-verse book).
  - **Adopted:** `DEFAULT_COOCCURRENCE_OPTIONS` now has `onlyUnseen: false` and `knownMinScore: 0.6`. The app gets it through `withCooccurrence`; nothing saved changes. Suggesting takes 1.01 ms per verse on average (at most 4.5).
- **Part 2: co-occurrence as supporting evidence** (candidates ordered by rank × (1 + `coocBoost` × mean Dice of their pairs); cutoffs on the rank).
  - **Boosts of 0.5 to 4:** level or worse (alone 38.8 → 38.6–38.7, with other books 39.3 → 39.0–39.2). Free-order languages −0.1 to −0.3; precision up only 0.1. With `EVAL_MANUAL=0.5` (boost 1): 40.2 / 40.9 → 40.1 / 40.8.
  - Suggesting cost +0.2 ms per verse.
  - **Not adopted;** the code is in `plans/step5-cooc-boost.patch`.
- **Book holdout** doesn't use co-occurrence, so it is unchanged (27.4). `bookHoldout-coocKnown0.6-baseline.json` is a copy of the join0.8 file.
- **New baseline:** `eval/results/*-coocKnown0.6-baseline.json`. Other results: `sequential-coocKnown-k{20,50,70}.json` and `sequential-coocBoost1.json`.
- **Step 6** (book-level EM) was planned only if Step 5 fell short. Step 5 gained less than hoped (+0.2 to +0.3), so it is the user's call.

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

**Step 6 results (2026-12-13): not adopted (user's decision).** The code is in `plans/step6-ibm1.patch` (against `dac46f1`); `src` is unchanged.

- **What was built:**
  - `CooccurrenceIndex` option `model: 'ibm1'`: IBM Model 1 trained by EM (`emIterations` 5) on the current book's text, aligned or not.
  - It scores a pair by the chance, in the verse, that the target word belongs to the source word rather than to another source word of the verse or to none. That replaces Dice in the fallback.
  - The lookup history wasn't used as a starting point.
- **Precision by score band** (alone) is much better than Dice for words with history. At confidence 0.04–0.1, `coocKnown` links are right 63–89% of the time, giving +5360 net links, against about +1150 for Dice at its 0.6 gate.
- **Gain** (all books, alone / with other books; cutoffs 0.4 for words without history and 0.5 for words with history; precision about the same):

  | Run | Dice | Model 1 |
  |---|---|---|
  | Verse by verse | 29.0 / 29.4 | 29.5 / 29.8 |
  | `EVAL_MANUAL=0.5` | 30.4 / 30.9 | 30.9 / 31.3 |

  - Literal +0.4 to +0.7, meaning-based +0.3 to +0.4.
  - Books: 51–57 better, 13–14 worse.
  - 3 EM passes is weaker; 10 is no better than 5.
  - Cutoffs 0.3–0.4 (without history) and 0.4–0.5 (with history) are about equal.
- **Cost** (Node, largest books; `eval/results/limits-ibm1.json`):
  - training 0.6–1.3 s when the book loads (Dice: 12–24 ms);
  - heap +13 to +20 MB;
  - slowest verse up to 16.6 ms (Dice: up to 7 ms).

  At an estimated 4x slower in a browser, this breaks the 2 s build and 20 ms per verse limits.
- **Decision:** the gain is about the plan's minimum of 0.5, and the cost breaks the limits.
  - **If taken up again:** score each verse in one pass (the patch's `posteriors` loops source × target × source), train on number ids and typed arrays instead of text keys, and possibly train after the book opens.
- Results: `eval/results/sequential-ibm1.json`, `sequential-manual0.5-ibm1.json`. `eval/__tests__/measureLimits.test.ts` now takes co-occurrence options (`EVAL_COOC`) and includes the time to train a model in `coocBuildMs`.

## Miss diagnostic at the current code (2026-12-14)

`eval/__tests__/diagnoseLookup.test.ts` now suggests as the app does:
- co-occurrence (`EVAL_COOC`), the meaning-based settings (`EVAL_MEANING_PRESET`) and own-book weight (`EVAL_OWN_WEIGHT`);
- its scores equal `sequential-ownWeight2-baseline.json` for every book;
- totals are split into literal and meaning-based Bibles.

Results: `eval/results/diagnose-lookup-sequential-ownWeight2.json` (verse by verse, `EVAL_COOC=1 EVAL_MEANING_PRESET=1`).

**Literal Bibles (not tuning), with other books, score 44.8:**

| Kind | Share of missed links | Share of answer links |
|---|---|---|
| Pair never seen | 50.3% | 22.8% |
| Lost | 29.5% | 13.4% |
| Source word never seen | 15.2% | 6.9% |
| Below the cutoff | 3.2% | 1.4% |
| Source word never aligned | 1.9% | 0.9% |
| Wrong links | | 9.9% |

- **Lost, split by cause** (share of missed links):
  - source taken 13.4% (6% of answer links);
  - too rare (low probability) 5.6%;
  - target taken 4.4%;
  - other overlap 4.2%;
  - level skipped 1.8%.
- **Source taken:** a candidate has the link, but the source word got other target words.
  - In 37% the source word got some of its right target words.
  - Of those, 34% of the missing target words were left unused.
- **Pair never seen:** 77% of these target words are known with other source words.
- **Precision:** confident 91.3%, weak 81.8%, gap-filled 68.4%, co-occurrence 84.1%.
- **Wrong links:** far 44%, extra word 34%, nearby 19%.
- **G3588** is still 10% of missed and wrong links.
- **Grouped answers** are found 20% of the time, against 48% for single words.
- **By stage:** score 32.3 in a book's first 10 aligned verses, 36.7 for verses 10–49, 49.0 after 250.

**Meaning-based Bibles, with other books, score 10.5:**
- pair never seen 46.4%, of which only 5.9% have a target word new to the history;
- lost 40.3%, of which source taken is 14.9% (12% of answer links);
- below the cutoff 0%;
- source taken partly right 48%, and 71% of those missing target words were left unused;
- wrong links far 67%.

**What this means for the ideas:**
- Cutoffs learned per Bible (Later, idea 1) have little left to gain: below the cutoff is 1.4% of literal answer links and 0% of meaning-based ones.
- "Source taken" links are the clearest target, especially for meaning-based Bibles. They are measured next.

**"Source taken" links looked into (2026-12-14): no rule found; nothing to build.** `eval/__tests__/diagnoseSourceTaken.test.ts`, results in `eval/results/diagnose-source-taken.json` (with other books).
- **Counting only words that lost a link**, choosing the best candidate that had it instead looks large: about +6% of literal answer links and +8% of meaning-based ones. But that uses the answer to pick the candidate, so it is only an upper bound.
- **What the lost cases look like:** mostly close calls between two plausible translations of a short word, both in the verse (ἵνα: "أن" 0.120 or "حتى" 0.107; διὰ: "لأجل" 0.034 or "من أجل" 0.033), or the same word occurring twice.
- **The fair test:** at every decision, compare the chosen suggestion with the next-best candidate that passes the cutoff, whether the choice was right or wrong, and tally which is better.
  - Same source words, literal: the current choice is better in 72,512 cases and the next-best in 10,412. Always switching would cost 36.8% of answer links.
  - The current choice wins in every bucket: longer or shorter target spans, the other occurrence of the same word, other words, larger or other source groups, and every rank ratio.
  - The closest bucket is meaning-based, longer span, rank ratio 0.75–1: 689 better, 670 worse, net −395.
- **So:** rank and score already pick the better of the two in most cases. Telling the close calls apart would need context the counts don't have.
- `getCandidates` (used only by diagnostics) now also returns each candidate's kind and rank.

**The literal Bible as evidence for meaning-based ones, measured (2026-12-14): not worth building.** `eval/__tests__/measureLiteralEvidence.test.ts`, results in `eval/results/measure-literal-evidence.json`. This is idea 3 below.
- **Setup:** each meaning-based book is walked verse by verse as the app suggests. The evidence is the counts of every literal book in the same language and testament: English ULT, and GLT for Spanish, Persian and Hindi (Hindi NT only). Hindi GST's OT books have no literal partner.
- **Coverage** (share of answer links):

  | | Missed, unknown to the meaning-based history, known to the literal Bible | Of those, source word left with no suggestion |
  |---|---|---|
  | With other books | 4.9% | 2.8% |
  | Alone | 10.4% | 5.6% |

- **Precision of a simple fallback.** For each source word with no suggestion, take the unused target word the literal counts like best:
  - Right less than half the time at every literal probability up to 0.7.
  - At 0.7–1: right 45% of the time with other books, 49% alone.
  - Over every Bible together, no bucket adds to the score.
  - Only Hindi (60% right at 0.7–1, +0.13 points) and, when a book is alone, books the literal Bible also has aligned (54%, +0.15) gain anything.
- **Leaving out the same book** (`otherBooks`) makes it worse: 0.7–1 is right 43% of the time with other books.
- **Ceiling:** even with perfect filtering, the 0.7–1 bucket holds at most about 0.5% of answer links. Not worth loading a second group's counts (memory, Step 7 limits).
- **Not measured:** other uses of the literal counts, such as raising existing candidates or adding a position score. Neither seems likely to change the conclusion, given the small ceiling above.

**Early-book learning measured (2026-12-14): little to gain; nothing to build.** No new code; from `diagnose-lookup-sequential-ownWeight2.json` (stage totals for literal books) and the per-book stages in `sequential-ownWeight2-baseline.json`.
- **The 32 → 49 rise across stages is mostly a mix of books.** Only long books reach 250+ verses (Psalms, Luke, Jeremiah and others), and they score higher throughout. Within the 25 literal books that reach 250+ verses, with other books: 33.6 (first 10 verses), 39.5, 41.1, 38.8, 49.0. Shorter books stay around 29–32 at every stage.
- **The real early gap is the first 10 verses, about 6 points with other books.** It comes from the book's own words not seen yet: source words never seen are 15.9% of answer links there, against 9–11% later. "Pair never seen" and lost links are no higher early.
- **Small share of the score:** the first 10 verses hold 2.1% of literal answer links, and the first 50 hold 10%. Lifting verses 0–49 to the 50–99 level would add about 0.25 points in total.
- **A book alone** starts lower (20.2, then 29.4) because half of the first verses' answer links (48.7%) are source words never seen, and no count table can know them. Only co-occurrence can help there, and it already indexes the whole book.
- **Co-occurrence settings** (`minScore` 0.1 or 0.3, `minDice` 0.2 with `minScore` 0.1) change the first stages by 0.3 at most, in both directions, for literal and meaning-based Bibles.
- **So:** early verses are weaker mainly because the book's own vocabulary isn't known yet. In-session counting (Step 0) and own-book weighting already make each aligned verse count at once.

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

## Later: Suggestions for meaning-based texts such as UST

Asked for 2026-12-13, to explore after the steps above. The first part, a switch with its own settings, is built (below); the rest has not been tried.

**Meaning-based switch (built 2026-12-13; not committed yet).**
- **What the user asked for:** a switch in the settings dialog that marks a Bible as a meaning-based translation, for all its books. Bible ids ending in `ult`, `glt`, `rlob` or `avd` are literal by default; all others are meaning-based.
  - **The user's notes:** `avt` (`ar_avt_psa`) was a mistyped `avd`. `irv` is a revised version, so not literal.
- **The rule:**
  - `LITERAL_RESOURCE_IDS`, `resourceIdOf` and `isMeaningBasedBible` are in `src/suggester/LookupSuggester.ts`. The resource id is the last part of the Bible id, after the last `/` or `_`.
  - The app and the eval use the same rule.
  - At the user's request, `trainingData/ar_avt_psa_book.json` became `ar_avd_psa_book.json`, with `avd` as its resource id in the file and in `index.json`; the alignments are unchanged.
    - Psalms is now in the `ar_avd` OT group with Jeremiah, so those two books get each other's counts ("with other books"; Jeremiah: none → 66.3, Psalms: none → 65.5) and Jeremiah becomes that group's holdout test book.
    - Every other book's scores are unchanged.
    - Totals rise for that reason, not from any change to suggestions: the baseline's literal "with other books" score goes 40.8 → 43.5, and book holdout 25.7 → 26.8 (literal 28.3 → 29.5).
  - Under this rule the meaning-based books are the 3 English UST and the 5 Tamil `irv` books.
- **The switch:**
  - `config.meaningBasedTranslation`, shown in `ModelInfoDialog` as the switch "Literal Bible Translation" (on = literal, so the switch shows the opposite of the saved value; changed at the user's request). Locale keys `suggestions.literal_translation_label` and `suggestions.literal_translation_hint` (gateway-edit's `translation.json` has them too).
  - It is saved under `bible_settings_<bibleId>`, for both testaments, and only when it differs from the Bible id's default. So the default can change later without old saved values getting in the way.
  - When on, suggestions use `MEANING_BASED_LOOKUP_OPTIONS`:
    - `minAttachProb: 0`: no leftover words attached; these were right 42–47% of the time on UST;
    - `kindCutoffs: { word: 0.08 }`.
  - The hook now sets the engine's options from the defaults each time, so turning the switch off removes them.
- **How the settings were chosen** (UST books only, verse by verse, with and without `EVAL_MANUAL=0.5`; alone / with other books):

  | Settings | UST score | UST precision |
  |---|---|---|
  | baseline | 10.1 / 12.4 | 63.5 / 64.7 |
  | attachment off | 10.9 / 12.7 | 66.8 / 68.4 |
  | word cutoff 0.05 | 10.4 / 12.6 | |
  | word cutoff 0.08 | 10.6 / 12.6 | |
  | attachment off, word 0.05 | 11.3 / 13.1 | |
  | **attachment off, word 0.08** | **11.7 / 13.5** | **71.2 / 72.8** |
  | attachment off, word 0.10 or 0.12 | 11.6–11.7 / 13.3–13.4 | up to 73.7 / 74.9 |
  | attachment off, word 0.08, phrase 0.06 | 11.7 / 13.3 | |
  | attachment off, word 0.05, gap filling off | 11.3 / 13.1 | |

  - With `EVAL_MANUAL=0.5`: 12.5 / 14.3 → 13.4 / 14.9.
  - All 3 UST books gain or stay level in every run.
  - **Caution:** chosen and checked on the same 3 books; there is no other meaning-based data that is ready to use.
- **Effect with the switch on for every meaning-based Bible** (`EVAL_MEANING_PRESET=1`; results `eval/results/*-meaningPreset.json`; alone / with other books):

  | Run | Meaning-based total | UST | Tamil `irv` |
  |---|---|---|---|
  | Verse by verse | 10.5 / 12.6 → 11.9 / 13.7 | 10.1 / 12.4 → 11.7 / 13.5 | 18.4 / 17.5 → 17.9 / 17.2 |
  | `EVAL_MANUAL=0.5` | 12.8 / 14.5 → 13.6 / 15.1 | 12.5 / 14.3 → 13.4 / 14.9 | 19.1 / 19.0 → 18.4 / 18.3 |
  | Book holdout | 12.2 → 13.5 | | |

  - Literal Bibles are unchanged (the same raw counts).
  - **Tamil `irv` loses 0.3–0.7.** Its alignments behave more like a literal Bible's than UST's: it scores 17–19, against 10–14 for UST. That is inferred from the scores; how the text was translated hasn't been checked. The user decided `irv` stays meaning-based.
  - **Before `avd` was made literal,** the switch cost Arabic 0.4–5.0 points per book. That is why the user moved `avd` to the literal list.
- **Baseline files** (`*-v2.0.2-baseline.json`) were rewritten with the new classification. Their totals are now `(literal)`, `(literal, not tuning)` and `(meaning)`, and their raw counts are unchanged. Earlier tables in this plan that say "UST" covered only `ust`.
- **Not checked:** clicking the switch in a browser (Playwright isn't installed). The demo's Bible id was changed from `unfoldingWord/en_target` (meaning-based under the rule) to `unfoldingWord/en_ult` (user, 2026-12-13).

**More meaning-based data, and a fix to their settings (2026-12-13).**
- **Books added at the user's request,** with `scripts/extractTrainingData.js` run on these projects only (other books unchanged):
  - English UST: 1 Samuel, Matthew and Romans; Joshua replaced by its updated content (646 complete verses instead of 452).
  - Spanish GST: 3 John, Jonah, Ruth and Titus.
  - Hindi GST: 1 Corinthians, Esther, Ezra, Matthew and Nehemiah.
  - Persian GST: 1 Timothy, 2 Timothy and James (added after the fix below; it doesn't change their results).
  - `trainingData/` now has 74 books. 18 are meaning-based, in 5 Bibles: English UST, Spanish GST, Hindi GST, Persian GST and Tamil `irv`.
  - The older UST books say `UST` and the new ones `ust`. Grouping ignores case.
  - `spreadsheets/training-data.xlsx` hasn't been rebuilt (needs `openpyxl`).
- **Fix:** `MEANING_BASED_LOOKUP_OPTIONS.kindCutoffs` is now `{ phrase: 0.02, word: 0.08 }`.
  - Its own `kindCutoffs` replaced the default's, so meaning-based Bibles had lost Step 2's phrase cutoff. That cost Tamil `irv` 4–6 points.
  - Effect (alone / with other books; settings off | before the fix | after):

    | Bible | Settings off | Before the fix | After |
    |---|---|---|---|
    | Tamil `irv` | 21.9 / 23.6 | 17.9 / 17.3 | 21.8 / 23.3 |
    | English UST | 10.8 / 12.6 | 12.1 / 13.3 | 12.2 / 13.6 |
    | Spanish GST | 4.7 / 5.1 | 5.5 / 6.3 | 5.5 / 6.0 |
    | Hindi GST | 3.9 / 2.5 | 6.2 / 5.3 | 6.2 / 5.2 |
    | All meaning-based | 8.4 / 9.0 | 10.0 / 10.5 | 10.1 / 10.7 |

    With `EVAL_MANUAL=0.5` the pattern is the same. Literal Bibles are unchanged.
- **New baseline:** `eval/results/*-74books-baseline.json` (with `EVAL_MEANING_PRESET=1`). The settings-off run is `sequential-74books-meaningOff.json`. The `*-71books-baseline.json` files are the same run without Persian GST.
  - Totals over all books aren't comparable with earlier baselines, because many more test verses are now meaning-based.
  - Verse by verse: literal (not tuning) 43.9 / 44.2, meaning-based 9.5 / 10.2 (10.1 / 10.7 without Persian GST). Book holdout: literal 30.0, meaning-based 3.5.
- **Findings for later work:**
  - The meaning-based settings help Hindi GST most (+2.3 / +2.8, precision about 55% → 64%).
  - Hindi GST scores lower with its group's other books than alone (1 Corinthians 5.6 → 3.3).
  - In the book holdout, Hindi GST scores about 0 (1 Corinthians 0.5, Esther −0.4). Spanish GST is skipped, because no book has 100 usable verses.
  - Persian GST scores about 0 (alone / with other books: 1 Timothy 2.0 / 3.2, 2 Timothy 1.6 / 3.8, James −0.4 / 0.4; book holdout James 0.9). Precision is 54–58%, against 85% for Persian GLT. The meaning-based settings help a little (0.4 / 1.4 → 0.9 / 2.2).

**Exploring meaning-based Bibles (2026-12-13), with 18 books in 5 Bibles.** Nothing in `src` changed.
- **Where the points go** (`diagnoseLookup`, verse by verse, meaning-based books against literal books in the same languages; alone):
  - **Recall** 16.5% against 53.7%; **precision** 69% against 83%.
  - **Missed** as "pair never seen": 40.6% of answer links against 19.7%.
  - **Wrong links far from the right target:** 21% of suggestions against 8%.
- **Why:** meaning-based answers are made of large alignments.

  | Bible | Links from single-word source alignments | Links from 3+ source words | Target words per alignment |
  |---|---|---|---|
  | English ULT | 92% | 0% | |
  | English UST | 51% | 25% | |
  | Spanish GST | 50% | 24% | |
  | Hindi GST | 53% | 25% | |
  | Persian GST | 30% | 38% | 3.1 |
  | Tamil `irv` | 63% (49% one word to one word) | | 1.1 |

  - Each source × target pair counts as a link, so a 3 × 4 alignment counts 12 times. The score is dominated by large alignments that single-word suggestions can only partly cover.
  - Tamil `irv` is shaped like a literal Bible, and its scores are the same with the meaning-based settings on or off.
- **Merging neighboring suggestions into one alignment** (added to `diagnoseGrouping`, as `merge|...` tallies): the merged links are right 2–12% of the time, and 13–39% at the best grouping rates. Every bucket loses. Dropped.
- **Settings tried on the meaning-based books only** (each within ±0.3 for UST and GST; most hurt Tamil):
  - `positionSigma` 0.15 / 0.35, `positionFloor` 0.2;
  - word cutoff 0.12, `minWordProb` 0.2, `wordModelWeight` 0.2, `smoothing` 2, `minConfidence` 0.06;
  - `joinRate` 0.7 / 0.9, gap filling off, `maxSourceGroup` 4 / 5, `maxTargetGap` 5;
  - `minAttachProb` 0.1 / 0.2 / 0.3 instead of 0.

  None is worth adopting. The results are in `eval/results/` only as the summary here; the runs were on meaning-based books only.
- **Hindi GST books are aligned in different styles.**
  - **Matthew:** 50% one word to one word, 3.3 links per alignment, close to Hindi GLT.
  - **1 Corinthians:** 22% one-to-one, 7.6 links per alignment.
  - So other books' counts lower 1 Corinthians from 5.6 (alone) to 2.8.
- **Counting the book's own verses more than other books'** (`EVAL_OWN_WEIGHT` in `evalSuggesters`; this changes only "with other books"). It helps every kind of Bible:

  | Run | Weight 1 | Weight 2 | Weight 3 |
  |---|---|---|---|
  | Verse by verse, literal | 43.8 | 44.4 | 44.6 |
  | Verse by verse, meaning-based | 10.2 | 10.5 | 10.5 |
  | `EVAL_MANUAL=0.5`, literal / meaning-based | 45.3 / 11.4 | 45.9 / 11.8 | 46.1 / 11.8 |

  - Precision is unchanged.
  - **Books:** 49–54 of 71 better and 13–14 worse, mostly very small books (Titus, 3 John, Spanish GST; −1.8 at most).
  - Hindi 1 Corinthians goes 2.8 → 4.2.
  - Results: `eval/results/sequential-ownWeight{2,3}.json`.
  - **Built with weight 2** (user's choice):
    - `OWN_BOOK_WEIGHT` and `LookupStore.setCurrentBook`. The hook sets the current book each time it refreshes the suggester.
    - The current book's saved table and its session changes are counted twice; the verse count shown stays real. Nothing saved changes, so there is no store version bump.
    - The eval's `EVAL_OWN_WEIGHT` now defaults to the same weight, so the eval follows the app.
  - **With a book alone** (no other books), weight 2 doubles all counts: literal 43.2 → 43.4 and meaning-based 9.5 → 9.4, with meaning-based precision 68.6% → 67.2%. It is applied in that case too, for simpler code.
  - **New baseline:** `eval/results/*-ownWeight2-baseline.json`. Against the 74-book baseline (alone / with other books):
    - verse by verse: literal (not tuning) 43.9 / 44.2 → 44.1 / 44.8, meaning-based 9.5 / 10.2 → 9.4 / 10.5;
    - with `EVAL_MANUAL=0.5`: literal 45.2 / 45.7 → 45.5 / 46.4, meaning-based 10.7 / 11.4 → 10.7 / 11.8;
    - book holdout: unchanged (15.6), since its test books have no earlier verses of their own.

**Where it stands** (Step 0 runs, 2026-12-13):

| Run | Literal Bibles (not tuning) | UST |
|---|---|---|
| Verse by verse, alone | 42.0 | 10.1 |
| Verse by verse, with other books | 39.1 | 12.4 |
| Book holdout | 27.1 | 11.5 |

- UST precision is 63–67%, against 83–87% for the literal Bibles.
- Settings that help the literal Bibles can hurt UST. Lowering `minConfidence` from 0.04 to 0.02 raised the held-out literal books by 1.3–1.9 points and lowered UST by about 1. So from now on, every step reports UST apart from the literal Bibles (`MEANING_BASED_BIBLES` in `eval/evalUtils.ts`). A step is judged on the literal Bibles, and must not make UST worse.
- **The test set is small:** 3 books (Joshua, Judges, 2 Samuel), one language (English), the OT only. Any finding about UST needs more meaning-based data before it is trusted. If other simplified texts have alignments (in other languages, or the NT), add them to `trainingData/` and to `MEANING_BASED_BIBLES`.
  - **Known extra data, not usable yet (user, 2026-12-13):** English UST Ephesians (`src/__tests__/fixtures/alignments/full_books/translationMemoryEphUST.json`, 153 verses, aligned in 2021) and similar older books first need to be updated to the latest content before they go into `trainingData/`.

**Measure first:**
- Run the miss diagnostic (`eval/__tests__/diagnoseLookup.test.ts`) on the UST books alone. Compare the kinds of misses, the size of answer groups (source words and target words per alignment), and how far target words are from the source word's relative position, against the literal Bibles.
- Read the calibration table for UST: which kinds of suggestion are right less than half the time there.

**Ideas to test (inferred, not checked):**
1. **Settings each group learns for itself, not by hand per language.** For example, suggest a group's own aligned verses (each left out in turn), measure precision per kind and confidence band, and set the group's cutoff where its links stop being right more than half the time. This keeps the "same rule for every language" principle: the rule is the same, and only the data differs. It could also replace part of Step 2.
2. **Larger phrase units.** Meaning-based alignments often link several source words to several target words. Check whether suggesting whole phrase-to-phrase blocks from the history (more `maxSourceGroup`, longer target spans) helps UST without hurting the literal Bibles. This only applies where the group's history shows large groups are common.
3. **The literal Bible in the same language as extra evidence.** ULT and UST share the target language. A target word that ULT aligns to a source word may appear in UST's verse too. Measure first how often a UST answer link is also a known ULT pair. Using it would mean loading a second group's counts, which costs memory (see the Step 7 limits).
4. **Fewer, surer suggestions.** For a group with low measured precision, suggest only the confident kinds (phrase lookup at high confidence, co-occurrence), and skip gap filling and leftover attachment there.

**Accept a change only if** UST rises, the literal Bibles don't get worse, and it stays within the Step 7 limits.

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
