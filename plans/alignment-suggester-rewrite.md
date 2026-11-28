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
- Note: `jest.config.js` needs a `moduleNameMapper` for the `@/` alias before tests can import `@/...` modules.

### Phase 1: Interface and output adapter
- Define an `ISuggesterEngine` with `addVerse`, `removeBook`, `suggest`, `serialize` and `load`.
- Add an adapter that turns its results into the `wordmap` `Suggestion[]` format described above.
- Put this in a new module, for example `src/suggester/`. Write it as plain functions so jest can test it in node.

### Phase 2: Build option A
- Write the table builder. It reads the alignment data that `getAlignmentDataForCurrentGroup` already produces.
- Write the scoring and greedy assignment.
- Score it with the Phase 0 script.
- Tuning knobs: Strong's vs lemma as the key, how much the position score counts, and the confidence cutoff.

### Phase 3: Storage
- Save one table per language pair and testament, with counts kept per book.
  - Then `deleteBookFromGroup` and SHA-based refreshes become a subtract-and-add.
- Decide whether to stop storing full USFM `Group` objects in IndexedDB. Only the counts are needed afterward, and this is the second-largest memory cost.

### Phase 4: Rewrite the hook
- Replace the training, worker and complexity code in `useAlignmentSuggestions` with calls to the engine.
- Keep the `TUseAlignmentSuggestionsReturn` shape the same so host apps don't break.
  - Make `startTraining` cheap or do nothing.
  - Keep `maxComplexity` and `lowMemoryWarning` in place but marked deprecated.
- Put it behind a config flag, for example `config.engine: 'wordmap' | 'lookup'`, so both can be compared in the real app.

### Phase 5: Option B as a fallback
- Add IBM Model 1 in the worker for words the table doesn't have, and measure again.

### Phase 6: Cleanup
- Remove `uw-wordmapbooster`, the complexity logic and the model serialization.
- Simplify `ModelInfoDialog` to show table stats.

## Open decisions

1. **Public API:** Must the hook's return API stay backward compatible? It matters if host apps use `maxComplexity`, `startTraining` or `getModelMetaData`.
2. **Stored history:** Is it okay to stop storing full USFM history, keeping only the counts? It saves the most memory, but you lose the ability to retrain a different model from the stored data later.
3. **Accuracy vs. stability:** What's the minimum accuracy, or how much drop from WordMap is acceptable, in exchange for no crashes?
