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
- **Harness:** `eval/__tests__/evalSuggesters.test.ts` (runs only with `EVAL_SUGGESTERS=1`), `eval/evalUtils.ts` (split and scoring), `eval/wordmapBaseline.ts` (WordMap through the app's own `createTrainedWordAlignerModel` with default settings). `jest.config.js` now maps the `@/` alias.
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
- **Run:** `EVAL_SUGGESTERS=1 EVAL_MODE=bookHoldout EVAL_ENGINES=wordmap,lookup node --expose-gc node_modules/.bin/jest eval/__tests__/evalSuggesters.test.ts --coverage=false`. Results are written after each group, so a stopped run keeps finished groups.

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
- **Method:** `eval/__tests__/tuneLookup.test.ts` tries combinations of the settings that decide when lookup suggests (`minConfidence`, `fillGaps`, `minAttachProb`, `minWordProb`, `wordModelWeight`). Each combination is scored on the 6 tuning projects (up to 150 test verses each, new-book and both cases, 759 verses), with groups as above. Full grid results: `eval/results/tune-matchScore.json`.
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

### Phase 5: Improve on lookup without making it slow or heavy
**Goal (decided 2026-12-07):** lookup is now the baseline to beat, not WordMap. Raise its match score without slowing it much or using much more memory, since it has to run in a browser on older computers.

- **Step 1: Find where lookup loses points.** Before building anything, use the book holdout run to sort each missed or wrong link into one of four kinds:
  - the source word was never seen in the alignment history;
  - it was seen, but never with this target word;
  - the right candidate was there but fell below the cutoff or lost in greedy assignment;
  - a wrong link that was suggested.

  The biggest kind decides what to build. A fallback for unseen words (B or C) only pays off if the first kind is large.
- **Step 2: If unseen words are the main loss, try option C (co-occurrence, Dice) before option B (IBM Model 1).**
  - Co-occurrence counts can be added and subtracted per book, so they fit the Phase 3 store. IBM Model 1 can't: its table comes from repeated passes over all the verse text, which the hook no longer keeps.
  - Option C can learn from verses that aren't aligned yet, including the rest of the current book.
  - Only suggest a fallback link when its confidence is high enough. Under the match score, a link has to be right more than half the time to help.
  - Use option B only if C falls short, and then train it in the worker on what the host app has loaded.
- **Limits for older computers.** These are proposed and not yet agreed. Measure each one with the eval harness, and in Chrome with the CPU slowed 4x:
  - suggesting takes at most 20 ms per verse (lookup takes about 1 ms now);
  - building one book's tables takes at most 2 s, and stays off the main thread if it takes longer;
  - the saved tables grow by no more than 50% (the largest is 14 MB now), and the in-memory heap by no more than 50%;
  - keep only the top few target words per source word if the co-occurrence table gets too big.
- **Accept a change** only if it raises the match score on held-out projects (not the 6 tuning projects), stays within these limits, and doesn't lower the score in most language groups.

**Step 1 done 2026-12-07.** Script: `eval/__tests__/diagnoseLookup.test.ts`. Results: `eval/results/diagnose-lookup-bookHoldout.json`. It uses the book holdout split (13 groups, 1,825 verses) and lookup's current default settings: match score 23.6, 16,475 right links, 4,988 wrong, 32,272 missed. It runs in about 8 seconds.
- **Missing links cost far more than wrong ones:** 32,272 missed against 4,988 wrong. A new link raises the score if it is right more than half the time.
- **Why the 32,272 links were missed:**

  | Kind | Share | What it means |
  |---|---|---|
  | Source word never seen | 17.1% | No key for it in the history (10.3% of aligned source words) |
  | Source word never aligned | 2.0% | Seen, but only ever left unaligned |
  | Pair never seen | 49.0% | Source word aligned before, never to this target word. Of these, 21% of the target words are new to the history, and 79% are known with other source words |
  | Below the cutoff | 8.1% | Appears when `minConfidence` is 0 |
  | Lost | 23.9% | Pair known, but still missing with `minConfidence` 0. It lost in greedy assignment or wasn't matched |

  - 25.5% of missed links are to one of the 30 most common target words (English "of", "the", "to"; Hindi के, को, से, में). This varies by language: 34–45% for English and Hindi, 10–13% for Arabic, Odia, Tamil and Bengali. Within the "lost" kind it is 46.8%.
  - 9.2% of missed links are right next to a correct suggestion for the same source word. Lookup found "the law" or परमेश्वर but not "of the law" or परमेश्वर के द्वारा.
- **The 4,988 wrong links:** 50.7% are far from the right target, 28.0% are an extra word added to a right suggestion, 18.2% are within 2 words of the right target, and 3.1% are for a source word the answer leaves unaligned.
- **Precision by kind of suggestion:** confident (≥ 0.2) 87.3%, weak 73.8%, gap-filled 50.9%. Gap filling adds 1,113 right and 1,075 wrong links, a net gain of only 38.
- **What this means for the next step (inferred from the counts above, not yet tested):**
  - Unseen source words are not the biggest loss. A fallback for them (option C or B) can win back at most 17% of the missed links. If every one of those links were found with no errors, the score would rise about 11 points; a real fallback will get much less.
  - 32% of missed links (below the cutoff, or lost) are pairs the history already has. Fixing scoring, assignment and phrase extension needs no new data and little extra memory, so try that first.
  - "Pair never seen" is the biggest kind. The examples show multi-word target phrases, inflected forms, and context-specific translations. It's not yet clear whether co-occurrence counts would help with these.
- **Caveat:** these results are for the new-book case. In the app, the current book's aligned verses are in the history too, which probably leaves fewer unseen source words. That hasn't been measured.

**Verse-by-verse test (decided 2026-12-07): the main test for Phase 5 from now on.** It follows how users work: start at the beginning of a book and align one verse at a time.
- **Method:** go through each book in order. Suggest each verse from the history the user has at that point, score it if it can serve as an answer key (complete, reliable word order), then add its alignments to the history. Two scenarios:
  - **alone:** the history is only the book's earlier verses (all 59 books);
  - **with other books:** the group's other books, plus the book's earlier verses (the 54 books whose group has other books).

  Results are also split by how many of the book's verses were aligned before the scored verse. Totals are also given without the 6 tuning projects. Lookup only: WordMap would have to retrain after every verse.
- **Run:**
  - `EVAL_SUGGESTERS=1 EVAL_MODE=sequential node --expose-gc node_modules/.bin/jest eval/__tests__/evalSuggesters.test.ts --coverage=false` (scores, about 1 minute; `eval/results/sequential-lookup.json`);
  - `EVAL_SUGGESTERS=1 EVAL_MODE=sequential node node_modules/.bin/jest eval/__tests__/diagnoseLookup.test.ts --coverage=false` (kinds of missed links; `eval/results/diagnose-lookup-sequential.json`).
- **Baseline (current defaults).** All 54 books with other books, 19,803 scored verses:

  | Verses aligned before | Verses | Alone: score | With other books: score | Alone: unseen source share of misses | With other books: unseen source share |
  |---|---|---|---|---|---|
  | 0–9 | 460 | 10.6 | 25.8 | 70.2% | 26.3% |
  | 10–49 | 1,741 | 21.7 | 29.1 | 45.6% | 18.3% |
  | 50–99 | 1,713 | 25.6 | 28.8 | | |
  | 100–249 | 4,045 | 26.0 | 28.0 | | |
  | 250+ | 11,844 | 36.1 | 36.3 | 17.6% | 11.5% |
  | **All** | 19,803 | **31.0** | **32.8** | 26.3% | 13.6% |

  - Alone, all 59 books (25,204 verses): 34.7. Without the tuning projects: alone 35.0, with other books 32.8.
  - With other books scores higher on 46 of 54 books. Other books help most at the start of a book, and the two scenarios are about equal after 250 verses.
  - Each stage mixes different books: short books never reach 250+. So the stage rows aren't a learning curve for a single book.
  - **Speed and size:** suggesting takes at most 4.4 ms per verse, adding a verse at most 0.27 ms, and the largest saved table is 8 MB. All are within the Phase 5 limits.
- **Kinds of missed links:**

  | Kind | Alone | With other books |
  |---|---|---|
  | Source word never seen | 26.3% | 13.6% |
  | Source word never aligned | 3.4% | 1.9% |
  | Pair never seen | 45.8% | 45.1% |
  | Below the cutoff | 5.6% | 9.2% |
  | Lost | 18.9% | 30.2% |

  - With other books: links that are wrong cost 54,295, missed links 285,947. Precision by kind: confident 88.8%, weak 77.5%, gap-filled 56.4%. 33% of wrong links are an extra word added to a right suggestion.
- **What this means (inferred, not yet tested):**
  - **With other books:** 39% of missed links are pairs the history already has (below the cutoff, or lost). This is the biggest thing that can be fixed without new data.
  - **Alone, early in a book:** most misses are source words never seen (70% in the first 10 verses). This is where a co-occurrence fallback could help most. In the app, the host has the whole book's text loaded, including verses not yet aligned, so co-occurrence counts could come from the book's text, not just its alignments. The eval can do the same by counting the test book's source and target text without its alignments.

**Step 2a (2026-12-07): known-pair misses.**
- **Diagnostic:** `LookupSuggester.getCandidates()` returns every candidate `suggest()` weighs, before assignment. Candidate building moved into a private `collectCandidates`; `suggest()` gave exactly the same match scores before and after that change. `eval/__tests__/diagnoseLookup.test.ts` now splits the "lost" kind by cause. With other books, as shares of all missed links:
  - 13.9%: a candidate had the link, but the source word got other target words. In 42% of these the source word got part of its answer, but a shorter phrase: "them" for "of them", "seek" for "do seek", समान for के समान, "con" for "các con". In 63% of those partial cases the missing word went to another source word, often a nearby article. Only 7% were left unused next to the suggestion, where `attachLeftovers` could have added them. So the cause is greedy order, not the attach step;
  - 6.2%: known at the key level used, but too rare there to start or extend a candidate (below `minWordProb`);
  - 4.4%: a candidate had the link, but another source word took the target word;
  - 2.9%: a candidate had it, but neither word was used (overlaps);
  - 2.8%: known only at a key level the lookup doesn't use for that word (it stops at the most specific level with history).
- **Tried on the 6 tuning books, verse by verse:**

  | Setting | Alone | With other books |
  |---|---|---|
  | current defaults | 27.9 | 33.9 |
  | `spanBonus` 0.2 | 28.3 | 34.4 |
  | `spanBonus` 0.6 | 28.4 | 34.9 |
  | `spanBonus` 1.0 | 28.4 | 35.0 |
  | a lower threshold for words that only extend a candidate (0.03 or 0.05) | 27.9 | 33.9 |

  - `spanBonus` multiplies a candidate's score by 1 + bonus × (extra target words, up to 3) when ordering candidates.
  - The lower extend threshold changed nothing, likely because a longer candidate with rare words gets a lower average score and loses to the single word. It was removed.
- **Check on the 53 books not used for tuning (`spanBonus` 0.6):**
  - Alone: 35.0 → 35.6. With other books: 32.8 → 33.8.
  - Recall is up about 1 point, precision is unchanged, and speed is unchanged (at most 4.3 ms per verse).
  - Better on 40 books, worse on 4 alone and 3 with other books. The biggest drop is Spanish 3 John (-3.6, with other books).
  - By language group: 18 of 21 better alone, 16 of 17 better with other books.
  - Book holdout (new-book case): 23.6 → 24.4.
- **Adopted:** `spanBonus: 0.6` is the default in `DEFAULT_LOOKUP_OPTIONS`. The bonus affects only the order of candidates and the `minConfidence` cutoff; the reported `confidence` stays the plain score (0..1). Results: `eval/results/sequential-lookup-spanBonus.json`.
- **Still open in the known-pair misses:** source words that get a wholly wrong target, the too-rare kind, and the key level the lookup stops at. The gain so far is about 1 point, a small share of the 39% of missed links that are known pairs.

**Step 2b (2026-12-07): assignment. Tried and not kept.** Settings were tried on the 6 tuning books and checked on the 53 others, verse by verse, against the `spanBonus` 0.6 default (held-out: alone 35.6, with other books 33.8).
- **Swap improvement after greedy:** an unchosen candidate replaces the chosen ones it overlaps when it is worth more than they are together.
  - Worth = ranked score: no effect. Greedy already chose every conflicting candidate because it ranked higher, so the sum can't improve.
  - Worth = ranked score × number of links, with `spanBonus` 0.3: tuning books +0.3 alone and +0.8 with other books. Held-out: +0.2 and +0.2; 27 books better and 19 worse alone, 28 and 16 with other books; language groups 11 better and 8 worse alone, 11 and 6 with other books. Book holdout +0.2. Too small and too mixed to keep.
- **Where the losses are, by source word** (`bySource` in the diagnostic output, with other books): the Greek article G3588 alone accounts for 11.3% of all missed and wrong links. Lookup finds 22% of its answer links (9,150 right, 31,671 missed). The next source words are far behind: G846 2.9%, G2532 1.9%, G1510 1.7%, H853 1.3%.
  - 28.2% of all answer links in the data come from alignments with 2 or more source words.
  - How often the article is grouped with other words in the answers: Arabic 95%, Nepali 94%, Russian 94%, Gujarati 88%, Bengali 82%, Persian 82%, Indonesian 76%, Telugu 74%, Hindi 55%, Odia 54%, English 50%, Tamil 46%, Spanish 26%, Vietnamese 0.2% (Vietnamese leaves 82% unaligned, Tamil 44%).
  - Lookup only suggests a source group whose exact key it has seen before (for example article + θεός), so it can't apply "the article goes with its noun" to a new noun.
- **Joining a source word to its neighbor:** this needs counts, per source key, of how often the word is grouped with the word right before or after it.
  - **Join:** a word with no suggestion joins its neighbor's suggestion.
  - **Merge:** a word with its own suggestion is merged into its neighbor's.
  - Join 0.5 on the tuning books: +0.1 alone, +0.5 with other books. Held-out: -0.1 alone, -0.5 with other books; precision down 2 points; 13 of 17 language groups worse with other books, including Arabic (-2.1) and Tamil (-2.4). Book holdout -0.4.
  - Merge lowered the tuning score at every threshold tried.
  - Allowing joins only into a neighbor suggestion with confidence ≥ 0.2–0.4: held-out within ±0.1, with more language groups worse than better.
  - Likely reason (inferred, not checked): joining copies the neighbor's target words to the article, so every wrong neighbor suggestion gains more wrong links.
- **Removed from the code:** swap, join and merge. Join would also have added two counts to every saved table. `assign()` stays as a plain greedy method. Scores after removal equal the `spanBonus` 0.6 results exactly.
- **Not yet known:** why lookup misses so many links in grouped answers. A diagnostic should compare recall on links from single-word and multi-word source groups, and show what lookup suggests for each member of an article + noun group.

**Step 2c (2026-12-07): grouped-word check.** This is the group check in `eval/__tests__/diagnoseLookup.test.ts` (verse by verse; results under `groupTotals`). Figures are with other books, on books not used for tuning; alone is similar.
- **Links found:**
  - single-word answers 53.4%, grouped answers 23.7% (2 words 28.4%, 3 or more 13.0%);
  - grouped answers are 29% of answer links;
  - lookup had seen the exact group (at any key level) for 56% of grouped answers. It found 40.8% of the links when it had, and 11.0% when it hadn't.
- **What lookup did with a grouped answer:**

  | Outcome | Share | Links found |
  |---|---|---|
  | One suggestion with exactly the group's source words | 17.2% | 88.9% |
  | All members suggested, but split across suggestions | 12.1% | 31.9% |
  | Some members suggested, some not | 30.9% | 21.2% |
  | No member suggested | 39.8% | 0% |

  - Even when the group was in the history: exact 30.4%, split 12.4%, some 30.0%, none 27.1%.
- **Article + one other word (17,667 pairs):** 36.1% of links found. The article had no suggestion of its own 58.5% of the time, a suggestion inside the answer's target words 27.2%, and one partly outside 14.3%. Its partner had a suggestion inside the answer's target words 55.9% of the time.
- **Examples (Arabic Luke, Hindi Luke, Russian Titus)** show many groups that were in the history where even the noun got nothing:
  - Arabic τὸν λόγον → ٱلْكَلِمَةَ, τοῦ Θεοῦ → لِلهِ;
  - Russian τοῖς ἔργοις → делами, τῇ διδασκαλίᾳ → учительстве.

  In these cases the target word's form is the obstacle, not the grouping. Arabic vowel marks change with grammatical case, and the stem (the first 60% of the letters) misses prefixes such as ٱل, لِ, وَ.
- **Experiment, not kept in the code:** in `normalizeTarget`, remove the Arabic vowel marks (U+064B–U+065F, U+0670) and tatweel (U+0640), and turn alef wasla (U+0671) into alef.
  - Arabic, verse by verse: alone 44.9 → 48.6 (5,282 verses), with other books 31.1 → 34.3 (1,455 verses). Every Arabic book improved, and precision didn't change (94.9 → 95.0 alone, 92.6 → 92.3 with other books).
  - Persian, the other target language in Arabic script (605 of 17,804 target words have these marks): alone 29.4 → 29.6, with other books 33.9 → 34.1.
  - Arabic wasn't a tuning language. Adopting this means changing `LOOKUP_STORE_VERSION`, because saved tables are keyed by the normalized target words.
- **What this means (inferred):** a large part of the grouped-word loss, and probably of "pair never seen" (45% of misses), is target words in a form the history has not seen. Better matching of word forms could help every language, not only Arabic. The next measurement: for missed links whose target word is unknown for the source, how often does a known target word for that source share a long common part with it, ignoring prefixes and suffixes?

**Step 2d (2026-12-07): Arabic marks folded; word-form matching measured.**
- **Adopted:** `normalizeTarget` drops Arabic vowel marks (U+064B–U+065F, U+0670) and tatweel, and writes alef wasla as alef. `LOOKUP_STORE_VERSION` is now 2, so saved tables are rebuilt once from the books the host app loads. Test: `drops Arabic vowel marks...` in `LookupSuggester.test.ts`.
  - Verse by verse, all books: alone 35.3 → 35.8, with other books 33.9 → 34.0. Without the tuning books: alone 35.6 → 36.1, with other books 33.8 → 34.0.
  - Only Arabic and Persian books changed, all for the better: Arabic +0.4 to +5.1, Persian +0.1 to +0.4.
  - Results: `eval/results/sequential-lookup-arabicFold.json`.
- **Word-form check** (`EVAL_FORMS=1` in `eval/__tests__/diagnoseLookup.test.ts`; about 4 minutes). Method:
  - for each source word with history, take each target word in the verse the source was never aligned to, by word or by stem;
  - find the most similar of the source's 30 most common target words, by the longest run of letters they share (lcs) and lcs over the longer word's length (ratio);
  - count how often such a pair is an answer link (precision).
- **Results, books not used for tuning:**

  | Rule | Alone: pairs | Alone: right | Alone: precision | With other books: pairs | With other books: right | With other books: precision |
  |---|---|---|---|---|---|---|
  | lcs ≥ 3, ratio ≥ 0.5 | 150,490 | 21,247 | 14.1% | 186,852 | 17,545 | 9.4% |
  | lcs ≥ 4, ratio ≥ 0.5 | 61,544 | 14,427 | 23.4% | 76,768 | 11,897 | 15.5% |
  | lcs ≥ 4, ratio ≥ 0.7 | 16,911 | 6,327 | 37.4% | 17,749 | 4,558 | 25.7% |
  | lcs ≥ 5, ratio ≥ 0.7 | 12,974 | 5,457 | 42.1% | 13,464 | 4,062 | 30.2% |
  | lcs ≥ 6, ratio ≥ 0.7 | 6,524 | 2,729 | 41.8% | 6,849 | 2,278 | 33.3% |

  - Most answer links of this kind are to target words with no similar known form (lcs < 3).
  - Even the strictest rules are right less than half the time. A link has to be right more than half the time to raise the score, so these matches can't be suggested on their own.
  - The "right" links under the strictest rules are 1.5–1.8% of all missed links (4,062 of 265,382 with other books; 5,457 of 307,668 alone). So even perfect use of them would add little.
  - These precisions are for every (source, target) pair. A real suggester would give each target word to one source word, using position too, so its precision would be somewhat higher. It still has to go far above these figures to help.
- **What this means:** apart from the Arabic marks, matching similar word forms is not a big lever. The "pair never seen" misses are mostly words that don't resemble the source's known translations: function words and different word choices. Inferred from these counts, not tested by building it.

**Step 3 (2026-12-07): co-occurrence fallback (option C). Adopted, and tried in the Styleguidist demo.**
- **What it does:** `CooccurrenceIndex` in `src/suggester/cooccurrence.ts` indexes the current book's text, aligned or not: for each source key (Strong's number without Hebrew prefixes, else lemma) and each target word, the verses it occurs in. After lookup has made its suggestions, each source word the history has never seen, and that lookup left without a suggestion (`onlyUnseen`), is scored against each target word still free:
  - score = Dice coefficient over the book's other verses × a position score;
  - the Dice coefficient is 2 × (verses with both words) ÷ (verses with the source word + verses with the target word);
  - the current verse is left out by subtracting 1 from each count.

  The best pairs are assigned greedily, one target word per source word. The confidence reported is score × 0.1, so these suggestions rank below lookup's.
- **Nothing is saved.** The index is rebuilt from the book's text when the book loads.
- **Tried on the 6 tuning books, verse by verse:**

  | Setting | Alone | Alone, first 10 verses | With other books | Alone, precision |
  |---|---|---|---|---|
  | no fallback | 28.5 | 12.2 | 34.9 | 82.7 |
  | fallback for any word left without a suggestion | 29.7 | 20.7 | 35.3 | 79.0 |
  | **only for words with no history (adopted)** | **30.2** | **21.8** | **35.4** | **82.7** |
  | the same, Dice ≥ 0.5 | 30.0 | 20.5 | 35.4 | 82.8 |
  | the same, gap filling off | 29.3 | 21.4 | 34.4 | 84.7 |

  Other changes, to the Dice and score thresholds or the position settings, moved the score by 0.1 or less.
- **Check on the 53 books not used for tuning:**

  | Verses aligned before | Alone: before → after | With other books: before → after |
  |---|---|---|
  | 0–9 | 11.1 → 18.4 | 25.8 → 26.9 |
  | 10–49 | 22.0 → 25.3 | 29.3 → 30.0 |
  | 50–99 | 26.2 → 28.2 | 29.0 → 29.5 |
  | 100–249 | 27.6 → 28.8 | 28.4 → 28.9 |
  | 250+ | 42.5 → 43.0 | 37.7 → 38.0 |
  | **All** | **36.1 → 37.2** | **34.0 → 34.4** |

  - Precision didn't change (83.3 alone, 80.4 with other books).
  - Books: alone 51 better and 1 worse (Telugu Titus -0.7); with other books 45 better and 2 worse (-0.1 each).
  - Language groups: 21 of 21 better alone, 17 of 17 better with other books.
  - Results: `eval/results/sequential-lookup-cooc.json` (the eval runs with `EVAL_COOC=1`).
- **Cost:**
  - building the index takes at most 0.05 s, for the largest book (Psalms, 2,578 verses);
  - the index takes 2.3–2.8 MB of heap for Psalms. In memory the lookup tables take 10–37 MB, about 6 times their saved size, so the index adds well under the 50% limit;
  - suggesting takes at most 4.4 ms per verse, the same as before.
- **In the hook (lookup mode):**
  - `loadTranslationMemoryForLookup` adds the source text to the current book as well as to changed books, and builds the index from `getAlignmentDataAndCorpusForTrainingOrTesting({ getCorpus: true })`;
  - `refreshLookupSuggester` wraps the engine with `withCooccurrence`. It now makes a suggester even when there is no alignment history yet, as long as the current book has an index;
  - the index is used only while its book is the current book;
  - `config.cooccurrence`: `false` turns it off, an object overrides options, and the default is on.
- **Browser check (Styleguidist demo, headless Chromium with Playwright, fresh IndexedDB; steps: Train, go to 1:4, Clear, Refresh suggestions):**
  - **Bug found and fixed:** the first version built the index from `Book.getAlignmentDataAndCorpusForTrainingOrTesting({ getCorpus: true })`. Its target words come from `verseObjectsToTWordTokens`, which keeps only `\w` word objects. Verses not yet aligned are plain text, so they got no target words and were skipped. With the demo's alignments removed from the translation memory, the index had 0 verses and there were no suggestions ("Insufficient Training Data"). The eval didn't show this because it builds the index from the test data directly.
  - **Fix:** `buildCooccurrenceIndex` now takes each verse's source words and target text, and splits the text into words with `wordmap-lexer`, as the aligner does. The hook collects these from every verse of the current book.
  - **After the fix, with no alignment history** (the demo's alignments removed from the translation memory, a temporary local change): the index had all 103 verses, the state was "Trained", and verse 1:4 got co-occurrence suggestions: καὶ → And, γράφομεν → writing, ἵνα → so (right or part of the answer); ταῦτα → we, ἡ → that (wrong); ἡμεῖς, χαρὰ and πεπληρωμένη got nothing.
  - **With the full 1 John history:** the index had 103 verses, counts were saved for 103 aligned verses, and 1:4 got suggestions for every source word but ἡμεῖς. Both runs had no page errors; the console errors were React prop-type and deprecation warnings unrelated to this change.
- **Checks:**
  - 38 unit tests pass, including `cooccurrence.test.ts`;
  - type errors are still 10, none in the changed files;
  - babel compiles the changed files, and the Styleguidist demo builds.

### Phase 6: Cleanup
- Remove `uw-wordmapbooster`, the complexity logic and the model serialization.
- Simplify `ModelInfoDialog` to show table stats.

**Phases 4 and 6 done 2026-12-07 (version 2.0.0-beta.0), after the lookup engine with the co-occurrence fallback was tried in gateway-edit, on another PC over the network, and on a slower computer.**
- **One engine:** the WordMap code is gone, so `config.engine` is ignored. Removed: the worker and its message types (`src/workers/`), `AlignmentTrainerUtils` training code, complexity limits and timeouts, model saving and loading, and the low memory warning.
- **Hook API (decision 1):**
  - `state` keeps only `trainingState`.
  - Removed actions: `cleanupWorker`, `areTrainingSameBook`, `getTrainingContextId`.
  - Kept as cheap stubs, because gateway-edit calls them: `isTraining` (always false), `startTraining` (refreshes the suggester), `stopTraining` (does nothing).
  - `getModelMetaData` is kept for the settings dialog, and returns `suggestionBookVerseCounts` in place of `currentBookAlignmentInfo`.
  - Props `createAlignmentTrainingWorker` and `handleTrainingCompleted` were removed.
- **Settings:** only `disableSuggestions` and `lookupOptions` are saved. `doAutoLoadCachedTraining`, `doAutoTraining` and `cooccurrence` come only from the host config, so settings saved by 1.x (some with auto-load off) can't turn loading off with no way to turn it back on. The settings dialog shows the books used for suggestions, verse counts, the disable toggle and the source word group length.
- **1.x data:** when a group loads, after the one-time migration from `memory_<group>`, the hook deletes `memory_<group>` and every `Tmodel_<group>_*` model (`IndexedDBStorage.removeItemsWithPrefix`).
- **Packages:** `uw-wordmapbooster` and `worker-loader` were removed. `wordmap`, `wordmap-lexer`, `usfm-js`, `deep-equal` and `lodash.clonedeep` are now direct dependencies; they used to arrive only through other packages. `fake-indexeddb` was added for tests.
- **Eval:** the WordMap baseline was removed from `eval/__tests__/evalSuggesters.test.ts`. Its results stay in `eval/results/bookHoldout-wordmap+lookup.json`.
- **Host apps:** `README_NEXTJS.md` now lists what a host app removes when it upgrades from 1.x.
- **Checks:**
  - 54 unit tests pass, including two new `IndexedDBStorage.removeItemsWithPrefix` tests.
  - Type errors: 10, all in the leftover `src/pages/`, the same as before.
  - Babel compiles `src`, and the Styleguidist demo builds.
  - **Browser** (the demo in headless Chrome):
    - started from seeded 1.x data, with two NT models, one OT model, `memory_`, and 1.x settings that had auto-load off and `maxSourceGroup: 2`;
    - the NT models and `memory_` were deleted, and the OT model and the settings were kept;
    - Train saved counts for 103 verses and showed "Trained", and Clear then Refresh filled verse 1:1 with suggestions;
    - after a reload, suggestions came back from the saved counts without Train, even with the 1.x settings;
    - the dialog showed `maxSourceGroup` 2, and closing it saved the settings in the new form;
    - there were no page errors.

**Version 2.0.1 (2026-12-08, `d160e61`; released 2026-12-09):**
- **Change:** `EnhancedWordAligner` now loads `addTranslationMemory` only when suggestions aren't disabled and `doAutoTraining` or `doAutoLoadCachedTraining` is on. It reads the settings with `getLatestSetting()`, the same gate the hook uses at startup.
- **Before:** every change to `addTranslationMemory` made counts, even with suggestions turned off.
- **When the gate is closed:** the effect logs why and does nothing. If the effect is cancelled while the settings are still being read, nothing is loaded.

## Status and next steps (2026-12-10)

**Done:** the goal of this plan. WordMap and its worker are gone. Suggestions come from per-book count tables, plus the co-occurrence fallback for words with no history. Released as 2.0.1.
- Best build reported by the user: `2266ef3` (2026-12-07, the co-occurrence fallback), checked in the demo and in the host app. The report was qualitative; no metric was given.
- Use that commit as the regression baseline for any further change to the suggester.

**Training data overview:** `spreadsheets/training-data.xlsx`, built by `scripts/training_data_sheet.py` (needs `openpyxl`). It lists the 59 books by target language and testament, the 22 groups, and the book holdout split (13 test books).
- Totals: 32,106 aligned verses, 25,356 usable as test verses (25,204 before the punctuation fix below), 383,205 alignments. These match `trainingData/index.json`.
- The script's test books and scored verse counts match `eval/results/bookHoldout-wordmap+lookup.json` for all 22 groups.
- The script repeats the rules of `pickTestBook`, `groupKey` and `TUNING_PROJECTS`. When one of them changes, change the script too.

**Not done:**
1. **The Phase 5 limits were never agreed or measured in a browser.**
   - The eval measured suggesting at most 4.4 ms per verse and saved tables up to 8 MB; in memory they take 10–37 MB.
   - The slowed-CPU check in Chrome (4x) was not run. The slower-computer check before 2.0.0 was by hand, with no measurements.
2. **Known-pair misses are still the biggest loss that needs no new data.**
   - With other books, 39% of missed links are pairs the history already has.
   - `spanBonus` won back about 1 point. Swap, join and merge were tried and removed (Step 2b).
   - The Greek article G3588 alone accounts for 11.3% of missed and wrong links.
3. **Gap filling is close to break-even.** It added 1,113 right links and 1,075 wrong ones in the Step 1 run (net +38). Partly addressed by the gap filling fix below (precision 56–65% → 59–68%); turning it off has not been re-measured.
4. **The in-app case is not measured.** The Step 1 caveat still applies: the eval has no run where the current book's aligned verses are already in the history when a verse is suggested.
5. **Some books have few test verses.** Usable test verses after the punctuation fix (below):

   | Book | Aligned verses | Usable test verses |
   |---|---|---|
   | ta_irv_act | 1,003 | 52 |
   | ta_irv_luk | 1,148 | 67 |
   | ta_irv_jhn (a book holdout test book) | 876 | 119 |
   | bn_glt_luk | 1,146 | 228 (170 before) |
   | hi_glt_luk | 1,149 | 459 |

   - **Cause:** in these five books every aligned verse has reliable word order. The verses fail the "complete" test, because some target words are left unaligned. The median is 2 unaligned words per incomplete verse in Tamil, 3 in Hindi Luke and 7 in Bengali Luke.
   - **Most common unaligned words:** in Tamil Luke, "said" and quotation words (என்றார், என்று, என்றான்), across 2,105 different words. In Bengali Luke, "and" (এবং, 564 times), the danda ৷ (257 times), and other function words.
   - **Inferred, not checked:** apart from the danda, these look like real gaps left by the translators. Aligning them for the eval would mean inventing an answer key, so these books stay as they are.

**Punctuation fix (2026-12-10): done.**
- **What the danda is:** the Bengali texts write the danda as ৷ (U+09F7, BENGALI CURRENCY NUMERATOR FOUR), not । (U+0964). Unicode counts U+09F7 as a number, so `wordmap-lexer` keeps it as a word. The aligner's word bank shows it to translators, and they leave it unaligned: 368 of 371 times, all in the three Bengali books.
- **The data was right.** `trainingData/` records what translationCore showed, so it was not extracted again. It was the only target token with no letter or decimal digit that translators leave unaligned. Numbers such as "12" or "000" are almost always aligned.
- **Change:** `isComplete` in `eval/evalUtils.ts` no longer needs punctuation tokens (`isPunctuationToken`: no letter and no decimal digit) to be aligned. A suggested link to one still counts as wrong, since the answer leaves it unaligned. `scripts/training_data_sheet.py` uses the same rule.
- **Effect** (same code before and after; the "before" run reproduced `sequential-lookup-cooc.json` exactly):
  - usable test verses 25,204 → 25,356, all Bengali: 2 Corinthians 168 → 256, Luke 170 → 228, Titus 17 → 23;
  - Bengali scores, verse by verse: 2 Corinthians alone 18.8 → 19.6 and with other books 21.7 → 22.6; Luke 22.7 → 23.9 and 22.6 → 23.9; Titus 14.2 → 14.8 and 16.2 → 17.4. No other book changed;
  - totals: alone 36.9 → 36.8, with other books 34.4 → 34.4; without the tuning books 37.2 → 37.1 and 34.4 → 34.3. The small drop is the extra Bengali verses, which score below average. Precision is unchanged;
  - book holdout: unchanged (24.6, 1,825 verses). Bengali's test book is still Ephesians.
- **New verse-by-verse baseline:** `eval/results/sequential-lookup-cooc-punct.json` (run with `EVAL_COOC=1`). Compare later changes with it, not with `sequential-lookup-cooc.json`.

**Wrong occurrence of a repeated target word (2026-12-10): checked; a neighbor rule was tried and not kept.**
- **Report from testing in the app:** when a target word occurs more than once in a verse, the suggestion sometimes takes the first occurrence, not the one near the words already aligned.
- **The app path is not the cause.** On Refresh, SuggestingWordAligner passes every target word of the verse (aligned ones too, at their verse positions) and the user's alignments. It puts each suggested word on the exact occurrence the engine chose. The engine picks an occurrence only by the source word's relative position in the verse (`positionScore`) and by pairing occurrences in order when the counts match. It does not look at where neighboring words are aligned.
- **Diagnostic** (`eval/__tests__/diagnoseLookup.test.ts`, `wrongOccurrence`; verse by verse):
  - 10% of wrong links are the right word at the wrong occurrence (5,416 alone, 5,637 with other books);
  - the wrong one is the earlier occurrence only 40–41% of the time, so there's no first-occurrence bias overall;
  - with the answer's alignments of the nearest source neighbor on each side (as if the user had aligned them), the mean of their target indexes is nearer the right occurrence 55–57% of the time and nearer the wrong one 40–42%;
  - this depends on the language: right 55–73% for English, Spanish, Persian, Vietnamese, Russian and Arabic; wrong 48–60% for Hindi, Bengali, Gujarati, Odia, Nepali and Telugu, whose word order differs from Greek;
  - the nearest single neighbor target, not the mean, was worse (many ties).
- **Tried:** after assignment, move a one-word suggestion to the free occurrence nearest that neighbor mean.
  - Verse by verse: alone 36.8 → 36.8, with other books 34.4 → 34.3; 22 books worse and 8 better alone. English 32.2 → 32.1.
  - With half of each verse's alignments given as the user's own (`EVAL_MANUAL=0.5`): 38.3 → 38.3 and 36.2 → 36.1.
  - It moves right links as often as it fixes wrong ones; the diagnostic counted only the wrong ones. Removed.
- **Kept:** the diagnostic counts, and `EVAL_MANUAL` in `eval/__tests__/evalSuggesters.test.ts` (sequential mode). It gives a share of each verse's answer alignments to the suggester as the user's own and scores only the rest, which is closer to how the app is tested. Baseline with `EVAL_MANUAL=0.5` and `EVAL_COOC=1`: alone 38.3, with other books 36.2.
- **The reported case turned out to be gap filling**, not occurrence choice; see the gap filling fix below.

**Gap filling fix (2026-12-10): adopted.**
- **Report:** in 1 Samuel 1:1 (en ULT), the last word אֶפְרָתִֽי (H0673, no alignment history) was suggested with "the" (1st) and "of" (2nd), far apart, not "an Ephraimite".
- **Cause, reproduced** with the en_ult OT history (Joshua, Psalms), the co-occurrence index over 1 Samuel, and 3,000 random partial alignments of the verse (some with a "the", "of", "a" or "an" left out of the user's alignment):
  - the co-occurrence fallback gives one target word per source word, so a two-word suggestion here comes from `fillGaps`, at its confidence of 0.05;
  - `fillGaps` bounded gaps only by the engine's own suggestions, not the user's alignments. With most of the verse aligned by hand, the last word's gap was the whole verse, and it took any 1–3 unaligned target words in it, however far apart. The search produced, for example, "of" (from "the son of Jeroham") + "an Ephraimite", and "the" (from "the hill country") + "an Ephraimite".
  - the exact pair in the report (without "an Ephraimite") also needs "an Ephraimite" to have been taken; that state wasn't recreated.
- **Change:** the user's alignments bound gaps too, and a gap's target words must be next to each other. After it, the search gives only "an Ephraimite", nothing, or "Zuph an Ephraimite" (when צוּף had a wrong suggestion).
- **Tried first:** the user's alignments as bounds alone. Totals unchanged (within 0.1), more books worse than better, because the eval's user alignments are complete answers with no stray words. Not kept alone.
- **Effect** (verse by verse with `EVAL_COOC=1`; same code before):

  | User's alignments (`EVAL_MANUAL`) | Alone | With other books | Precision | Books better / worse |
  |---|---|---|---|---|
  | none | 36.8 → 37.0 | 34.4 → 34.6 | +0.5 | 39/5 alone, 40/3 with other books |
  | 0.5 | 38.3 → 38.5 | 36.2 → 36.3 | +0.5–0.6 | 36/14, 28/16 |
  | 0.8 | 40.3 → 40.4 | 37.9 → 37.9 | +0.6 | 24/20, 20/20 |

  - Without the tuning books: alone 37.1 → 37.3, with other books 34.3 → 34.6.
  - Language groups: all equal or better except Spanish (-0.1 alone, -0.2 with other books). Largest book drop -0.2 (Persian 1 Timothy), largest gain +0.8.
  - Book holdout: 24.6 → 24.8.
  - Gap-filled links, books not used for tuning: precision 64.9% → 68.2% alone, 56.0% → 59.3% with other books; about 3,000 fewer gap-filled links.
- **Tests:** two new unit tests in `LookupSuggester.test.ts` (both fail on the old code). 56 unit tests pass.
- **New verse-by-verse baseline:** `eval/results/sequential-lookup-gapfix.json`.

**Recommended order:**
1. ~~Check the danda~~: done, see the punctuation fix above.
2. **Re-measure gap filling with the current defaults** (verse by verse and book holdout). Turn it off or raise its threshold if it no longer gains. Its precision is now 59–68% after the gap filling fix, so it likely still gains; check before changing it.
3. **Look again at article and grouped-word misses** (item 2), with a new approach. Joining copies wrong neighbor suggestions (Step 2b), so the next attempt has to avoid that.
4. **Agree the Phase 5 limits and run the slowed-CPU check in Chrome** before releasing any change that adds work per verse.

## Open decisions

1. **Public API:** Must the hook's return API stay backward compatible? It matters if host apps use `maxComplexity`, `startTraining` or `getModelMetaData`.
  - answer: do not need to keep the API compatible - can drop getModelMetaData and maxComplexity
2. **Stored history:** Is it okay to stop storing full USFM history, keeping only the counts? It saves the most memory, but you lose the ability to retrain a different model from the stored data later.
  - answer (2026-11-28): yes, keep only the counts (option 1). Keep them per book, with a format version number. When the format changes, throw the table away and rebuild it from the books the host app loads next; the host app holds the real USFM, so the hook's copy is only a cache.
3. **Accuracy vs. stability:** What's the minimum accuracy, or how much drop from WordMap is acceptable, in exchange for no crashes?
  - answer (2026-12-07): lookup is an overall improvement over WordMap, so WordMap is no longer the bar. Improve on lookup instead (Phase 5), without making it slower or heavier on older computers running in a browser.
  - answer: skip this, we will evaluate later