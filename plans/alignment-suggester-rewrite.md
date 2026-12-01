# Plan: Replace the WordMap suggester with a low-memory algorithm

Goal: replace the training and suggestion code in `src/hooks/useAlignmentSuggestions.ts` with a suggester that learns from alignment history. It should not need WordMap or WordMap's data storage, which use enough memory to crash the browser.

## Why the current approach uses so much memory

This comes from reading the code. Memory has not been measured yet.

- **The model holds every aligned verse.** The suggester is a full `MorphJLBoostWordMap` (from `uw-wordmapbooster`) with alignment memory loaded.
  - `applyCurrentTranslationMemory` makes a copy of the model: `saveWithoutData`, then `load`, then `emptyAlignmentMemory`, then refill.
  - `updateTranslationMemory` turns the whole model into one string with `JSON.stringify(newModel.save())` and writes it to IndexedDB.
  - So several full copies of the model are in memory at the peak.
- **The `maxComplexity` system exists only to keep model size under control.** That includes trimming verses (`removeComplexity`, `addAlignmentCorpus`), adjusting training time in `executeTraining`, and the low-memory warnings.
- **The stored history is large.** It is the full parsed USFM for every book, kept as `GroupCollection → Group → Book → Chapter → Verse` and saved in IndexedDB.

## What any replacement has to produce

`SuggestingWordAligner` (in `word-aligner-rcl`, `src/components/SuggestingWordAligner.jsx`) calls:

```js
suggester(sourceTokens, targetTokens, maxSuggestions, manualAlignments)
```

It reads only these parts of the result:
- `result[0].predictions`
- `prediction.alignment.sourceNgram.tokens` and `prediction.alignment.targetNgram.tokens` (including `.tokenLength`)
- `prediction.getScore("confidence")`

A new engine can build these objects with the plain `wordmap` classes (`Suggestion`, `Prediction`, `Alignment`, `Ngram`). Those are just data containers and are separate from the expensive trained model. Then `word-aligner-rcl` does not need to change.

Every source token has `strong`, `lemma` and `morph` (checked in `src/__tests__/fixtures/alignments/en_ult_tit_1_1.json`). That makes a good key for a lookup table.

## Alignment data in translationCore projects

The code that reads this data is in `/Users/blm0/Development/Electron/checking-tool-wrapper`, file `src/utils/alignmentHistoryUtils.js`, functions `getAlignmentChapterPath` and `getVerseAlignments`. Its plans are `plans/alignment-history.md` and `plans/original-language-history.md`. Checked 2026-11-28 against `~/translationCore/projects`.

**Files in a project folder** (named `<languageId>_<resourceId>_<bookId>_book`, e.g. `ar_avd_tit_book`; parsed by `getDetailsFromProjectNameMini` in that repo's `src/helpers/fileHelpers.js`):

- `.apps/translationCore/alignmentData/<book>/<chapter>.json` has one entry per verse:

  ```json
  { "1": {
      "alignments": [
        { "topWords":    [{ "word": "Παῦλος", "strong": "G39720", "lemma": "Παῦλος",
                            "morph": "Gr,N,,,,,NMS,", "occurrence": 1, "occurrences": 1 }],
          "bottomWords": [{ "word": "بُولُسُ", "occurrence": 1, "occurrences": 1, "type": "bottomWord" }] }
      ],
      "wordBank": [] } }
  ```

  - `topWords` are the original-language words (they carry Strong's number, lemma and morph). `bottomWords` are the target words aligned to them.
  - A `topWords` group with an empty `bottomWords` is a source word that hasn't been aligned yet.
  - `wordBank` holds target words that aren't aligned yet.
- `<book>/<chapter>.json` has the plain target verse text: `{ "1": "<verse text>", ... }`.
- `<book>.usfm` (e.g. `tit.usfm`) is the exported book; `manifest.json` has the project details.

**Converting to this library's format** is a direct mapping: `topWords` → `sourceNgram`, `bottomWords` → `targetNgram`, with `word` renamed to `text`. This is the `TSourceTargetAlignment` shape that `getAlignmentDataForCurrentGroup` already produces from USFM.

**What's on this machine** (the 2026-11-28 count):
- 67 projects have alignment data, across 17 target languages: en 9; es-419, ne and ar 6 each; ta 5; or, vi, hi and bn 4 each; ru, id, fa and te 3 each; my, gu and zh 2 each; tg 1.
- That's 34,145 verses, 32,111 of them with at least one alignment, and 122 MB of alignment JSON.
- This is a much bigger and more varied test set for Phase 0 than the fixtures in this repo, which are English only.

**Findings from checking-tool-wrapper that bear on this plan:**
- That repo already builds a count-based history from these files (a `{ key: { targetText: count } }` tally, as in option A) for translationWords suggestions.
- Its `plans/original-language-history.md` found that keying history by the original-language word (lemma, Strong's number, form) gave a significant accuracy gain on held-out projects (25 won / 7 lost, p = 0.002) over keying by the gateway-language phrase alone. That was a different task (translationWords suggestions, not word alignment), so treat it as supporting evidence for keying option A on lemma or Strong's number, not as proof.
- Hebrew Strong's numbers carry prefix morphemes (`b:H3117`, `d:H8199`, `c:H1961`); Greek ones don't (`G23160`). The key needs to decide whether to strip the prefixes.

## Options

### A. Count-based lookup table built from past alignments (recommended first)

- **Counting:** For each saved alignment, add 1 to `count[sourceKey][targetText]`.
  - The source key is the Strong's number or lemma, or several joined together for multi-word source groups.
  - The target is the lowercased target word or phrase.
- **Suggesting:** For each unaligned source word, look up the target words that also appear in this verse. Score each one by:
  - how often that pairing happened before (smoothed),
  - times how close the word positions are,
  - times whether the occurrence counts match.

  Then assign greedily, best score first. Don't reuse any word, and respect manual alignments.
- **Cost:** No training step. Each saved verse updates the table instantly, and a book can be removed by subtracting its counts.
- **Memory:** A rough estimate, not measured, is a few MB for the whole NT. Check this in Phase 0.
- **Weakness:** Words never aligned before get no suggestion.

### B. A small statistical model trained on the verse text (IBM Model 1, the method behind tools like fast_align)

- **How it works:** It learns a sparse table of how likely each target word is for each source word. It learns from the verse text even where nothing is aligned yet, and uses existing alignments as fixed anchors.
- **Strength:** It covers words that A has never seen.
- **Cost:** It runs in a few repeated passes in the existing worker. Only the table needs saving, not the verses.
- **Best use:** As a fallback layer under A.

### C. A plain co-occurrence score (Dice or PMI)

- **How it works:** It counts how often a source word and a target word appear in the same verse. There is no iterative training, so it is simpler and cheaper than B.
- **Weakness:** It is noisier. Use it as a quick fallback if B turns out to be too much work.

### D. Keep WordMap but slim it down

- **How it works:** Train without alignment memory, and stop storing and copying the full model.
- **Trade-off:** The code changes least, but it keeps the large dependency and the complexity tuning. Worth it only if A+B turn out less accurate.

### E. Embeddings, an LLM, or a server

- Not recommended. Embeddings or an LLM would be too heavy in the browser. A server would change how the app is deployed.

## Phases

### Phase 0: Set a baseline first
- Write a script that hides some aligned verses and measures precision and recall of the suggestions against them.
  - Use the full-book fixtures in `src/__tests__/fixtures/alignments/full_books/` (Mat, Mark, Acts, 2Cor, Ruth, Eph UST).
  - Reuse the existing `src/workers/AlignmentTester.ts` where it helps.
  - Also run it on the translationCore projects (see "Alignment data in translationCore projects"). Read them with a small Node script that does what `getVerseAlignments` does, so results can be compared across languages. Hold out whole books, as well as single verses.
- Record the current WordMap accuracy and peak memory. Without these numbers we can't tell whether a new approach is good enough.
- **Use WordMap's default settings for every language pair (decided 2026-11-28).** WordMap would need tuning for each target and original language pair, which isn't practical for a baseline. The defaults are also what users get today. They are in `createTrainedWordAlignerModel` (`src/workers/utils/AlignmentTrainerUtils.ts`) and `src/common/constants.ts`:
  - `sourceNgramLength: 3`, `targetNgramLength: 5`, `train_steps: 1000`;
  - `forceOccurrenceOrder: false`;
  - `maxComplexity`: 100,000 for NT (`DEFAULT_MAX_COMPLEXITY`) and 50,000 for OT (`DEFAULT_MAX_COMPLEXITY_OT`). These caps trim the training data, so WordMap may learn from fewer verses than the new approach. That reflects the real app, but report how many verses each one trained on.
- **Hold the new approach to the same rule.** Pick its settings on a few tuning projects, then use those same settings for every language pair, and report results on projects that weren't used for tuning. Otherwise the comparison favors whichever approach got tuned per language.
- Note: `jest.config.js` needs a `moduleNameMapper` for the `@/` alias before tests can import `@/...` modules.

**Done 2026-11-28 (the WordMap baseline was stopped early, see below).**
- **Harness:** `eval/evalSuggesters.test.ts` (runs only with `EVAL_SUGGESTERS=1`), `eval/evalUtils.ts` (split and scoring), `eval/wordmapBaseline.ts` (WordMap through the app's own `createTrainedWordAlignerModel` with default settings). `jest.config.js` now maps the `@/` alias.
- **Test verses:** per project, 10% of complete verses (every target word aligned) with reliable word order, up to 150, chosen by a hash of the reference so every run uses the same split.
- **Cases:**
  - same book: learn from the rest of the book;
  - new book: learn only from the language's other projects;
  - both: other projects plus the rest of the book (what the app has).
- **Scores:**
  - precision, recall and F1 over (source word, target word) links;
  - `wordExact`: share of source words whose suggested target words equal the answer;
  - `coverage`: share of source words that got a suggestion.
- **Lookup engine (option A) settings** were tuned on 6 projects (`en_ult_gal`, `hi_glt_heb`, `ta_irv_heb`, `es-419_glt_est`, `ne_glt_rut`, `fa_glt_jas`). Results below are on the other 53 projects (`eval/results/lookup-heldout.json`, 2,261 test verses):

  | Case | Precision | Recall | F1 | Words exactly right |
  |---|---|---|---|---|
  | Same book | 82.1 | 47.8 | 60.4 | 47.2% |
  | New book | 75.9 | 33.3 | 46.3 | 31.9% |
  | Both | 81.7 | 49.0 | 61.3 | 47.6% |

  - Training takes under 1 second even with 6,400 verses; suggesting takes about 1 ms per verse.
  - The largest saved table is 14 MB (English, all 9 projects).
- **What moved the tuning projects' F1 (both case):** phrase lookup only 36.5 → word-level counts and stems 41.8 → confidence cutoff 0.04 47.4 → morphology-based extension 48.0 → attaching leftover target words 56.6 → gap filling 58.4. Other settings changed F1 by less than a point.
- **WordMap baseline:** stopped after English Titus and English Luke, since it takes 6–7 minutes to train per run plus about 1 second per test verse. On English Luke (same 115 test verses):

  | Engine | Case | F1 | Precision | Recall | Training |
  |---|---|---|---|---|---|
  | WordMap | Same book | 63.7 | 71.3 | 57.6 | 410 s, used 224 of 1,036 verses |
  | WordMap | Both | 61.9 | 75.5 | 52.5 | 373 s, used 211 of 6,304 verses |
  | Lookup | Same book | 79.3 | 87.9 | 72.2 | 0.13 s, all 1,036 verses |
  | Lookup | Both | 79.5 | 88.1 | 72.5 | 0.8 s, all 6,304 verses |

  WordMap's default complexity cap (100,000 NT, 50,000 OT) threw away 78–97% of the training verses. This is one English book; other languages weren't measured for WordMap.

**Book holdout baseline (decided 2026-11-30).** Measures WordMap on every language by holding out a whole book.
- **Groups** are target language + Bible + testament, as the app groups alignment history. Bible IDs are compared ignoring case, since projects spell some both ways (`ULT`/`ult`, `GLT`/`glt`).
  - Fixed in the harness: before this, the "new book" and "both" cases took other books by language only, mixing Bibles and testaments. The held-out lookup results above came from that older grouping.
- **Test book:** in each group with 2+ books, the smallest book other than the group's largest that has at least 100 usable verses (every target word aligned, reliable word order). Up to 150 of its usable verses are scored.
- **Training:** all of the group's other books.
- **Skipped:** groups with one book, and groups with no qualifying test book (Spanish NT and OT, Indonesian NT, Russian NT). That leaves 13 groups.
- **WordMap** uses its default settings, including the complexity cap, and reports how many verses it trained on. The lookup engine runs on the same verses.
- **Score (the user's choice):** each suggested (source word, target word) link counts +1 if it's in the saved alignment and -1 if not. Missed links count 0. Reported as `matchScore`, and as `matchScorePct` (`matchScore` divided by the saved alignment's links; 100 means every link found and none wrong). Precision, recall, F1, words exactly right, and coverage are still reported.
  - This score rewards leaving a word unsuggested over suggesting it wrongly. A suggester that suggests nothing scores 0.
- **Memory** isn't measured in this run.
- **Run:** `EVAL_SUGGESTERS=1 EVAL_MODE=bookHoldout EVAL_ENGINES=wordmap,lookup node --expose-gc node_modules/.bin/jest eval/evalSuggesters.test.ts --coverage=false`. Results are written after each group, so a stopped run keeps finished groups.

**Book holdout results (2026-11-30, `eval/results/bookHoldout-wordmap+lookup.json`, 1,825 test verses, 97 minutes).** Score is `matchScorePct`; P/R/F1 are over links.

| Group | Test book | Verses | WordMap score | WordMap P / R / F1 | WordMap trained on | Lookup score | Lookup P / R / F1 |
|---|---|---|---|---|---|---|---|
| ar_avd_NT | heb | 150 | 0.6 | 50.4 / 37.8 / 43.2 | 433 of 1,197 | 24.3 | 90.6 / 27.1 / 41.7 |
| bn_glt_NT | eph | 150 | -29.6 | 29.5 / 21.4 / 24.8 | 308 of 1,448 | 22.7 | 79.6 / 30.6 / 44.2 |
| en_ult_NT | gal | 144 | 22.2 | 66.1 / 45.7 / 54.0 | 270 of 1,197 | 51.9 | 85.8 / 62.2 / 72.1 |
| en_ult_OT | jos | 150 | -13.4 | 41.7 / 33.6 / 37.2 | 297 of 2,450 | 31.5 | 74.7 / 47.7 / 58.2 |
| en_ust_OT | jdg | 150 | -28.1 | 25.6 / 14.7 / 18.7 | 56 of 1,349 | 5.3 | 56.1 / 24.4 / 34.0 |
| fa_glt_NT | jas | 107 | 2.4 | 51.8 / 35.0 / 41.8 | 251 of 791 | 27.3 | 79.8 / 36.6 / 50.2 |
| gu_glt_NT | 1co | 150 | -11.2 | 39.6 / 21.5 / 27.9 | 290 of 1,151 | 16.7 | 73.4 / 26.2 / 38.6 |
| hi_glt_NT | heb | 150 | -4.6 | 45.7 / 24.6 / 32.0 | 243 of 2,465 | 19.5 | 72.5 / 31.4 / 43.8 |
| ne_glt_NT | 1jn | 105 | -10.0 | 42.8 / 29.6 / 35.0 | 335 of 606 | 16.2 | 66.4 / 32.7 / 43.8 |
| or_glt_NT | eph | 150 | -3.0 | 47.2 / 25.1 / 32.8 | 259 of 1,994 | 16.5 | 70.1 / 28.8 / 40.8 |
| ta_irv_NT | jhn | 119 | -23.6 | 37.0 / 33.6 / 35.2 | 436 of 2,889 | 16.2 | 74.4 / 24.7 / 37.1 |
| te_glt_NT | 1co | 150 | -12.6 | 42.3 / 34.8 / 38.2 | 344 of 1,197 | 19.4 | 74.2 / 29.8 / 42.5 |
| vi_glt_NT | heb | 150 | 3.4 | 52.3 / 38.8 / 44.5 | 208 of 1,634 | 39.5 | 83.3 / 49.4 / 62.0 |
| **All** | | 1,825 | **-9.3** | 43.0 / 28.9 / 34.6 | | **22.9** | 74.4 / 34.8 / 47.4 |

- WordMap's score is negative in 9 of 13 groups: it makes more wrong links than right ones. It suggests for 87% of source words, against 58% for lookup.
- Lookup scores higher in all 13 groups, and has higher F1 in 12 (not Arabic Hebrews, 41.7 against 43.2).
- WordMap has higher recall in 3 groups (Arabic, Tamil, Telugu).
- WordMap's complexity cap kept 4–55% of the training verses (56 of 1,349 for English UST). Training took 170–395 s per group, and suggesting 0.4–1.9 s per verse. Lookup trained in under 0.4 s and suggested in about 1 ms per verse.
- Lookup settings were tuned for F1, not this score. Retuned below.

**Lookup retuned for the match score (2026-11-30).**
- **Method:** `eval/tuneLookup.test.ts` tries combinations of the settings that decide when lookup suggests (`minConfidence`, `fillGaps`, `minAttachProb`, `minWordProb`, `wordModelWeight`). Each combination is scored on the 6 tuning projects (up to 150 test verses each, new-book and both cases, 759 verses), with groups as above. Full grid results: `eval/results/tune-matchScore.json`.
- **Result:** the current settings were already close to the best. The only change that helped was `wordModelWeight` 0.8 → 0.3 (28.3 against 27.4 on the tuning projects). Raising `minConfidence`, turning off gap filling, or attaching fewer leftover words all lowered the score.
  - Likely reason (inferred, not measured directly): even lookup's lower-confidence suggestions are right more often than wrong, and any link that's right more than half the time adds to the score on average. Cutting them loses more right links than wrong ones.
- **Check on data not used for tuning** (`eval/results/matchScore-check-*.json`):

  | Test | Verses | Score, old → new | Precision | Recall | Words given a suggestion |
  |---|---|---|---|---|---|
  | Held-out verses, new book (49 projects) | 1,824 | 22.3 → 23.3 | 74.5 → 76.9 | 34.0 → 33.2 | 56.6 → 52.3% |
  | Held-out verses, both (53 projects) | 2,261 | 38.0 → 38.8 | 81.6 → 83.2 | 49.1 → 48.6 | 70.8 → 66.9% |
  | Book holdout (10 groups whose test book isn't a tuning project) | 1,424 | 20.5 → 21.2 | 72.7 → 75.2 | 32.8 → 31.6 | 54.1 → 49.0% |

  - The gain is under a point overall and not consistent by language: about half the projects improved and half got worse (new book 23 better, 22 worse; both 24 better, 23 worse; book holdout 5 and 5). English UST Judges rose most (5.3 → 9.0), Tamil John fell most (16.2 → 14.8).
- **Adopted:** `wordModelWeight: 0.3` is now the default in `DEFAULT_LOOKUP_OPTIONS`.

### Phase 1: Interface and output adapter
- Define an `ISuggesterEngine` with `addVerse`, `removeBook`, `suggest`, `serialize` and `load`.
- Add an adapter that turns its results into the `wordmap` `Suggestion[]` format described above.
- Put this in a new module, for example `src/suggester/`. Write it as plain functions so jest can test it in node.

**Done 2026-11-28.**
- **Interface:** `ISuggesterEngine` in `src/suggester/types.ts`, with `addVerse`, `suggest` and `serialize`. `LookupSuggester.load` restores a serialized table. `removeBook` is left for Phase 3, where counts are kept per book.
- **Adapter:** `makeWordMapStyleSuggester(engine)` in `src/suggester/wordmapAdapter.ts` returns a function with the `suggester` signature `SuggestingWordAligner` calls. It returns one `Suggestion` whose predictions:
  - reuse the caller's own `Token` objects, since the aligner matches predictions by the first source token's text and occurrence;
  - cover only suggested source words; the aligner leaves the rest empty;
  - carry a `confidence` score.

  Manual alignments are mapped to indexes by text and occurrence, and their words are never suggested again.
- **Tests:** `src/suggester/__tests__/wordmapAdapter.test.ts` reads the result the way `SuggestingWordAligner` does (`[0].predictions`, `sourceNgram.tokens`, `getScore('confidence')`). All 16 suggester tests pass, and babel compiles the new files.
- **Dependency note:** `wordmap` and `wordmap-lexer` reach this package only through `uw-wordmapbooster` and `word-aligner-rcl`. When Phase 6 removes `uw-wordmapbooster`, add them to `package.json` directly.

### Phase 2: Build option A
- Write the table builder. It reads the alignment data that `getAlignmentDataForCurrentGroup` already produces.
- Write the scoring and greedy assignment.
- Score it with the Phase 0 script.
- Tuning knobs: Strong's vs lemma as the key, how much the position score counts, and the confidence cutoff.

### Phase 3: Storage
- Save one table per language pair and testament, with counts kept per book.
  - Then `deleteBookFromGroup` and SHA-based refreshes become a subtract-and-add.
- Stop storing full USFM `Group` objects in IndexedDB (decision 2). Today `saveCurrentGroup` writes the whole `Group` (both books' parsed USFM plus the `Chapter`/`Verse` objects) as one JSON string per Bible and testament, and `loadCurrentGroup` reads it all back into memory.
  - Store only the count tables, kept per book, with a format version number.
  - On a version mismatch, discard the stored table and rebuild it as the host app loads books.
  - Remove the old alignment-memory entries from IndexedDB once the new storage works.

**Done 2026-12-01, in lookup mode only (WordMap mode is unchanged until Phase 6). Not yet tried in a browser.**
- **Store:** `LookupStore` in `src/suggester/lookupStore.ts`. For each group (Bible + testament), IndexedDB holds:
  - `lookup_index_<group>`: `LOOKUP_STORE_VERSION`, and per book the SHA of its aligned USFM, its aligned-verse count and its verse statistics;
  - `lookup_book_<group>_<book>`: that book's counts (`LookupSuggester.serialize()`).

  Only the combined table is kept in memory. Replacing or deleting a book subtracts its saved counts (`LookupSuggester.addCounts(table, -1)`) and adds the new ones. Saves run one at a time, so overlapping loads can't count a book twice. A saved index with another version is deleted with its book tables, and the tables are rebuilt as the host app loads books.
- **Hook (lookup mode):**
  - `loadTranslationMemory` hashes each target book and parses only the books whose SHA changed (plus the current book, for its name). It makes their counts and discards the parsed books. No `Group` is kept in state or saved.
  - Startup loads the saved counts (`getLookupStore`), so suggestions are ready after a reload without parsing any USFM.
  - **Migration:** the first time a group has no saved counts, they are made once from the old saved alignment history (`memory_<group>`), which is then no longer read. The old entry is left in IndexedDB so WordMap mode still works; Phase 6 removes it.
  - `deleteBookFromGroup` subtracts the book's counts. `updateTranslationMemory` and `startTraining` only refresh the suggester.
  - Model info (`getModelMetaData`) and the book SHA check read the saved index.
  - A book whose source USFM can't be matched isn't saved, so it is tried again later.
- **Checks:**
  - **Tests:** 29 suggester tests pass, including `lookupStore.test.ts`: merge and subtract equal a rebuild, replace, delete, overlapping saves, version change.
  - **Real data:** for en_ult NT (3 books, 1,346 verses), the per-book tables saved and reloaded through the store, after a replace and a delete-and-re-add, gave the same suggestions as one table on all 149 test verses. Saved size was 2.6 MB.
  - **Fixture:** the hook's USFM → `Book` → counts path makes counts for all 4 books of `translationMemory.json`.
  - **Type errors:** 10 before and after, none in the changed files. Babel compiles the changed files.

### Phase 4: Rewrite the hook
- Replace the training, worker and complexity code in `useAlignmentSuggestions` with calls to the engine.
- The `TUseAlignmentSuggestionsReturn` shape doesn't need to stay compatible (decision 1): `getModelMetaData` and `maxComplexity` can be dropped. Keep the rest where it still makes sense.
  - Make `startTraining` cheap or do nothing.
  - `lowMemoryWarning` exists only because of WordMap's memory use; drop it along with `maxComplexity` once the lookup engine replaces WordMap.
- Put it behind a config flag, for example `config.engine: 'wordmap' | 'lookup'`, so both can be compared in the real app.

**Step 1 done 2026-11-28: the lookup engine behind a flag. It hasn't been tried in a browser yet.**
- **Flag:** `config.engine: 'wordmap' | 'lookup'` (and `config.lookupOptions`) in `TAlignmentSuggestionsConfig`. WordMap stays the default. The hook reads `engine` from the config the host app passes, not from saved settings, since `loadLanguageBasedSettings` replaces `configRef` with saved settings and older saved settings have no `engine`.
- **In lookup mode, `useAlignmentSuggestions`:**
  - builds the table on the main thread (`buildLookupEngine`) from `getAlignmentDataForCurrentGroup`, converted by `toAlignedVerse` (`src/suggester/fromTrainingData.ts`);
  - rebuilds it after `loadTranslationMemory`, `deleteBookFromGroup`, `updateTranslationMemory` and `startTraining`, without creating a worker;
  - skips loading the cached WordMap model at startup. Instead it loads the saved alignment history and builds the table (`loadSavedGroupForLookup`), so suggestions are ready after a page reload;
  - returns the adapter's suggester from `getSuggester` for any book in the same Bible and testament.
- **Demo:** `src/components/EnhancedWordAlignmentTool.md` sets `engine = 'lookup'`.
- **Checks:**
  - **Tests:** 19 suggester tests pass.
  - **Type errors:** 10 before and after the change, none in the changed files.
  - **Demo build:** the Styleguidist demo compiles.
- **Still to do in this phase:**
  - try it in the browser (suggestions, train button, page reload, memory use);
  - then drop `getModelMetaData`, `maxComplexity` and `lowMemoryWarning` once WordMap is removed (decision 1).

### Phase 5: Option B as a fallback
- Add IBM Model 1 in the worker for words the table doesn't have, and measure again.

### Phase 6: Cleanup
- Remove `uw-wordmapbooster`, the complexity logic and the model serialization.
- Simplify `ModelInfoDialog` to show table stats.

## Open decisions

1. **Public API:** Must the hook's return API stay backward compatible? It matters if host apps use `maxComplexity`, `startTraining` or `getModelMetaData`.
  - answer: do not need to keep the API compatible - can drop getModelMetaData and maxComplexity
2. **Stored history:** Is it okay to stop storing full USFM history, keeping only the counts? It saves the most memory, but you lose the ability to retrain a different model from the stored data later.
  - answer (2026-11-28): yes, keep only the counts (option 1). Keep them per book, with a format version number. When the format changes, throw the table away and rebuild it from the books the host app loads next; the host app holds the real USFM, so the hook's copy is only a cache.
3. **Accuracy vs. stability:** What's the minimum accuracy, or how much drop from WordMap is acceptable, in exchange for no crashes?
  - answer: skip this, we will evaluate later