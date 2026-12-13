# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`enhanced-word-aligner-rcl` is a React component library (published to npm) that wraps `SuggestingWordAligner` from `word-aligner-rcl` and adds alignment suggestions. Since 2.0, suggestions come from count tables learned from the project's existing alignments (`LookupSuggester` in `src/suggester/`), with a co-occurrence fallback for words with no alignment history. Version 1.x trained a WordMap model (`uw-wordmapbooster`) in a Web Worker; that code was removed. The design, measurements and decisions are in `plans/alignment-suggester-rewrite.md`.

## Commands

Package manager is yarn (`yarn.lock`). Node >= 20.

```bash
yarn                 # install
yarn start           # Styleguidist dev server at http://localhost:6003 (the demo app)
yarn build           # static Styleguidist build
yarn compile         # babel src -> dist (this is what gets published; runs on prepublishOnly)
yarn test            # jest (ts-jest preset, node environment)
npx jest path/to/file.test.ts    # run one test file
npx jest -t "test name"          # run tests matching a name
yarn lint            # eslint .
yarn pack-next       # bump prerelease version, compile, and yarn pack for local testing
```

Things to know about the tooling (checked against the config files):
- Unit tests are in `src/**/__tests__/` (`src/__tests__/fixtures/` holds fixture data: alignments, full-book translation memories, bibles, lexicons). `jest.config.js` maps the `@/` alias. `src/shared/__tests__` uses `fake-indexeddb`.
- `eval/` holds the evaluation harness: its tests are in `eval/__tests__/` (skipped by `yarn test` unless their env var is set, see each file's header), shared code in `eval/evalUtils.ts`, and results in `eval/results/`. It scores suggesters on `trainingData/`. Keep every test file in a `__tests__` folder.
  - The main test is verse by verse: `EVAL_SUGGESTERS=1 EVAL_MODE=sequential EVAL_COOC=1 node --expose-gc node_modules/.bin/jest eval/__tests__/evalSuggesters.test.ts --coverage=false` (about 1 minute). `EVAL_MANUAL=0.5` gives half of each verse's answer alignments to the suggester as the user's own, closer to how the app is tested. `eval/__tests__/diagnoseLookup.test.ts` sorts missed and wrong links by cause; `eval/__tests__/diagnoseGrouping.test.ts` measures joining a word to the next word's suggestion.
  - The current baseline is named in `plans/alignment-suggestions-improvement.md` (Later: meaning-based texts): `eval/results/*-ownWeight2-baseline.json`, run with `EVAL_MEANING_PRESET=1` so meaning-based Bibles use their settings, as in the app. Report literal Bibles and meaning-based ones apart, and judge changes on the literal ones without making the meaning-based ones worse. Literal resource ids are `LITERAL_RESOURCE_IDS` in `src/suggester/LookupSuggester.ts` (ult, glt, rlob, avd); the app and the eval share this rule, and the settings dialog's switch overrides it per Bible. Before a change, run the eval at the unchanged code first and compare. Don't stash or edit `src` while eval runs are starting: ts-jest compiles at startup, so a run can pick up the wrong code.
  - A verse is a test verse only if it is complete and has reliable word order (`isComplete`, `isUsableTestVerse` in `eval/evalUtils.ts`). Punctuation tokens may stay unaligned: Bengali texts write the danda as ৷ (U+09F7), which the lexer keeps as a word.
  - Don't change `trainingData/` to fix test verses. It records what translationCore showed; unaligned words in it are real gaps left by translators.
- `spreadsheets/training-data.xlsx` (books by language and testament, groups, the book holdout split) is built by `python scripts/training_data_sheet.py`, which needs `openpyxl`. It repeats `pickTestBook`, `groupKey`, `TUNING_PROJECTS` and the test-verse rule from `eval/`; change it when they change.
- `eslint.config.js` is a flat config that imports `eslint-plugin-react-refresh` and `typescript-eslint`. `package.json` has `typescript-eslint` but pins `eslint` to `^7` and does not list `eslint-plugin-react-refresh`. Expect `yarn lint` to need fixing before it runs.
- `vite.config.ts` and `src/pages/*` (Next-style pages that import a missing `components/App`) are leftovers. They are not part of the build or publish path.
- Publishing uses babel (`babel.config.js`), not tsc or vite. `tsconfig.json` has `strict: false` and `noImplicitAny: false`.

## Styleguidist demos

Styleguidist renders `src/**/*.tsx` components that have a sibling `.md` example (`skipComponentsWithoutExample`). Only one of the two demos can be active at a time, or the suggester breaks. Switch between them by renaming the files:
- `src/components/EnhancedWordAlignmentTool.md`: the full alignment tool (currently active)
- `src/components/EnhancedWordAligner.md.hide`: the basic suggesting aligner (rename to `.md` to enable it, and hide the other)

`styleguide.config.js` sets the `@` alias to `src`.

## Architecture

Public API is defined in `src/index.ts`. It exports the components, the `useAlignmentSuggestions` hook, `TrainingState` (provider and context), `TranslationMemoryUtils` (also exported under its 1.x name `AlignmentTrainerUtils`), `Localization`, and re-exports helpers from `word-aligner-rcl`.

How the pieces fit:

1. **`TrainingStateProvider`** (`src/hooks/TrainingStateProvider.tsx`) wraps the host app. Any descendant can read suggestion status with `useTrainingStateContext()`.
2. **`useAlignmentSuggestions`** (`src/hooks/useAlignmentSuggestions.ts`) should be called **once** in the tree. The hook:
   - keeps count tables per book in IndexedDB through `LookupStore` (`src/suggester/lookupStore.ts`), one set per Bible and testament (the "group"). Only one group's combined table is in memory. A book's counts are made again only when the SHA of its aligned USFM changes; deleting or replacing a book subtracts its saved counts.
   - counts the book being aligned twice in the combined table (`OWN_BOOK_WEIGHT`, `LookupStore.setCurrentBook`), so its own alignments weigh more than other books'; the eval does the same by default (`EVAL_OWN_WEIGHT`).
   - counts each verse the user changes at once, in memory only (`updateVerseAlignments` ← `EnhancedWordAligner`'s `onChange` → `LookupStore.updateVerse`). Suggestions the user hasn't accepted aren't counted. Replacing or deleting the book first undoes these changes.
   - parses only changed books (USFM → `Book`/`Chapter`/`Verse` in `src/shared/`), makes their counts, and discards the parsed books. It also indexes the current book's text (aligned or not) for the co-occurrence fallback (`src/suggester/cooccurrence.ts`); that index isn't saved.
   - returns `actions`, including `suggester`, which `EnhancedWordAligner` passes to `SuggestingWordAligner`. `makeWordMapStyleSuggester` (`src/suggester/wordmapAdapter.ts`) turns engine results into the `wordmap` `Suggestion[]` shape the aligner expects. `startTraining`/`stopTraining`/`isTraining` remain as cheap stubs for host apps.
   - saves settings per group; only `disableSuggestions` and `lookupOptions` are saved (`makeConfig`), the rest come from the host config.
   - on first load of a group, migrates 1.x alignment history (`memory_<group>`) to counts, then deletes the 1.x data (`memory_<group>`, `Tmodel_<group>_*`).
3. **Types** shared across the library are in `src/common/types.ts` and `src/common/classes.ts`.
4. **Locale strings:** components call the host app's `translate` prop. `src/common/locales.json` is the library's English list, but host apps keep their own copy: gateway-edit's is `src/common/translation.json` (a flat key list). When you add or rename a key here, add it there too, or the app logs `Translation missing for key: ...`. `ModelInfoDialog` falls back to English text for newer keys, but the warning still shows.

Components in `src/components/`: `EnhancedWordAligner` (the aligner plus suggestions), `EnhancedWordAlignerPane`, `EnhancedWordAlignmentTool` / `EnhancedWordAlignmentToolSub` (the full tool used in the demo), `ModelInfoDialog` (books used for suggestions, verse counts, settings).

Imports use the `@/` alias for `src/` (configured in tsconfig, babel module-resolver, jest, and Styleguidist webpack). Type shims for `word-aligner-rcl` are in `typings/`.
