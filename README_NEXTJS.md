# Upgrading a host app (such as NextJS) to version 2.0

Version 2.0 no longer trains a WordMap model in a web worker. Suggestions come from count tables built from the
project's existing alignments, on the main thread, in well under a second per book. Host apps no longer create a worker.

## Remove from the host app

- the worker files, for example `src/workers/startAlignmentTrainer.js` and `src/workers/AlignmentTrainerNextJS.worker.js`
- the `worker-loader` rule in `next.config.js` (if nothing else uses it)
- these props passed to `useAlignmentSuggestions`: `createAlignmentTrainingWorker` and `handleTrainingCompleted`
- these config fields, which are now ignored: `engine`, `doAutoUpdateTranslationMemory`, `trainOnlyOnCurrentBook`,
  `minTrainingVerseRatio`, `keepAllAlignmentMemory`, `keepAllAlignmentMinThreshold`, `maxComplexity`,
  `maxComplexityTranslationMemory`, the n-gram length settings and `train_steps`

## Changed in the hook's return value

- removed from `state`: `lowMemoryWarning`, `maxComplexity`, `failedToLoadCachedTraining`, `trainingRunning`
- removed from `actions`: `cleanupWorker`, `areTrainingSameBook`, `getTrainingContextId`
- kept for host apps, but cheap: `isTraining()` always returns false, `startTraining()` refreshes the suggester from
  the saved counts, `stopTraining()` does nothing
- `getModelMetaData()` returns `suggestionBookVerseCounts` (aligned verses per book used for suggestions) in place of
  `currentBookAlignmentInfo`

## Kept

- `AlignmentTrainerUtils.makeTranslationMemory` and `getTranslationMemoryForBook` (also exported as
  `TranslationMemoryUtils`)

## Saved data

The first time a Bible and testament loads, counts are made from the alignment history saved by 1.x, and then the 1.x
data for it is deleted from IndexedDB: the alignment history (`memory_*`) and the WordMap models (`Tmodel_*`).
Settings saved by 1.x are still read; only `disableSuggestions` and `lookupOptions` are used.

## Translations

The settings dialog uses one new key, `training.suggestion_books_title` ("Suggestions use aligned verses from Books:").
If the host app's translations lack it, or lack `training.max_source_group_label` / `training.max_source_group_hint`,
the dialog shows the English text.
