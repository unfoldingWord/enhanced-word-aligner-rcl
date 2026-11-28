# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`enhanced-word-aligner-rcl` is a React component library (published to npm) that wraps `SuggestingWordAligner` from `word-aligner-rcl` and adds AI alignment suggestions. It trains a WordMap model (`MorphJLBoostWordMap` from `uw-wordmapbooster`, a fork of `wordmapbooster`) in a background Web Worker. The training logic was ported from the `alignment-transferer` app.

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
- There are no test files right now. `src/__tests__/fixtures/` holds only fixture data: alignments, full-book translation memories, bibles, lexicons. `jest.config.js` has no `moduleNameMapper` for the `@/` alias, so a new test that imports `@/...` modules needs one added.
- `eslint.config.js` is a flat config that imports `eslint-plugin-react-refresh` and `typescript-eslint`. `package.json` has `typescript-eslint` but pins `eslint` to `^7` and does not list `eslint-plugin-react-refresh`. Expect `yarn lint` to need fixing before it runs.
- `vite.config.ts` and `src/pages/*` (Next-style pages that import a missing `components/App`) are leftovers. They are not part of the build or publish path.
- Publishing uses babel (`babel.config.js`), not tsc or vite. `tsconfig.json` has `strict: false` and `noImplicitAny: false`.

## Styleguidist demos

Styleguidist renders `src/**/*.tsx` components that have a sibling `.md` example (`skipComponentsWithoutExample`). Only one of the two demos can be active at a time, or the suggester breaks. Switch between them by renaming the files:
- `src/components/EnhancedWordAlignmentTool.md`: the full alignment tool (currently active)
- `src/components/EnhancedWordAligner.md.hide`: the basic suggesting aligner (rename to `.md` to enable it, and hide the other)

`styleguide.config.js` sends `*.worker.(ts|js)` files through `worker-loader` and sets the `@` alias to `src`.

## Architecture

Public API is defined in `src/index.ts`. It exports the components, the `useAlignmentSuggestions` hook, `TrainingState` (provider and context), `AlignmentTrainerUtils`, the worker, `createAlignmentTrainingWorker`, `Localization`, and re-exports helpers from `word-aligner-rcl`.

How the pieces fit:

1. **`TrainingStateProvider`** (`src/hooks/TrainingStateProvider.tsx`) wraps the host app. Any descendant can read training status with `useTrainingStateContext()`.
2. **`useAlignmentSuggestions`** (`src/hooks/useAlignmentSuggestions.ts`, about 2200 lines, the core of the library) should be called **once** in the tree, and that component must stay mounted for training to continue. The hook:
   - keeps alignment memory organized as `GroupCollection → Group → Book → Chapter → Verse` (`src/shared/`) and persists it, along with trained models and per-language settings, in IndexedDB (`src/shared/IndexedDBStorage.ts`). Storage keys come from `getSettingsKey` and `getModelKey`, based on the context ID, the language pair, and the testament.
   - starts training through the injected `createAlignmentTrainingWorker()` and posts `START_TRAINING` with `TTrainingAndTestingData`. It enforces a worker timeout and adapts `maxComplexity` on later runs depending on how long training took (see the `THRESHOLD_TRAINING_MINUTES` logic in `executeTraining`).
   - returns `actions`, including `suggester`, which `EnhancedWordAligner` passes to `SuggestingWordAligner`. Pass these actions down as props if child components need them.
3. **Worker side**: `src/workers/AlignmentTrainer.worker.ts` is a thin message listener that calls `processTrainingData` in `src/workers/utils/AlignmentTrainerUtils.ts`. That function builds the `MorphJLBoostWordMap`, adds the alignment and corpus data, and trims verses with `removeComplexity` / `addAlignmentCorpus` so the "complexity" budget limits memory use and training time. It posts `TRAINING_STATUS` progress messages and a final `TRAINING_RESULTS` message.
4. **Message and data contracts** between the hook and the worker are in `src/workers/WorkerComTypes.ts`. Change both sides together.

Worker creation is injected on purpose: hosts with different bundlers create the worker themselves. `src/workers/utils/startAlignmentTrainer.ts` is the Styleguidist/webpack version. `README_NEXTJS.md` shows the NextJS version, which wraps `AlignmentTrainerUtils.processTrainingData` in a worker file owned by the host app.

Components in `src/components/`: `EnhancedWordAligner` (the aligner plus suggestions), `EnhancedWordAlignerPane`, `EnhancedWordAlignmentTool` / `EnhancedWordAlignmentToolSub` (the full tool used in the demo), `ModelInfoDialog` (training and model statistics).

Imports use the `@/` alias for `src/` (configured in tsconfig, babel module-resolver, and Styleguidist webpack). Type shims for `word-aligner-rcl` are in `typings/`.
