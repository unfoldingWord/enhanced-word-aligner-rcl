
# EnhancedWordAligner

A React component library for advanced word alignment between source and target languages with AI-powered suggestions.

## 📋 Overview

The Enhanced Word Aligner provides an interface for creating and managing alignments between source and target language texts. It builds upon the `SuggestingWordAligner` from the `word-aligner-rcl` module, adding alignment suggestions learned from the project's existing alignments.

Suggestions come from count tables: how often each original language word (by Strong's number or lemma) was aligned to each target word. Words with no alignment history get suggestions from how often they occur in the same verses of the current book. Counts are saved per book in IndexedDB and made again only when a book's alignments change. See [plans/alignment-suggester-rewrite.md](plans/alignment-suggester-rewrite.md) for the design and measurements.

> Version 2.0 replaced the WordMap model, which was trained in a web worker. To upgrade a host app from 1.x, see [README_NEXTJS.md](README_NEXTJS.md).


**Key Features:**
- Interactive word alignment interface
- Alignment suggestions learned from the project's own alignments
- Low memory use and no background training, so it runs well in a browser on older computers
- Cross-platform compatibility (including NextJS support)

## 🚀 Installation

```shell script
# npm
npm install enhanced-word-aligner-rcl

# yarn
yarn add enhanced-word-aligner-rcl
```

## 🎨 UI Demo in Styleguidist

Start styleguidist:

```bash
yarn && yarn start
```

Then open browser to `http://localhost:6003/`

- **Note that there are two demos**, but only one can be running or the suggester will break
    - the `EnhancedWordAligner.md` example shows a basic suggesting aligner.
    - the `EnhancedWordAlignmentTool.md` example shows a complete word alignment tool.
    - to only show the complete word alignment tool:
        - rename `EnhancedWordAlignmentTool.md.hide` to `EnhancedWordAlignmentTool.md` and rename `EnhancedWordAligner.md` to `EnhancedWordAligner.md.hide`
    - then to only show the basic suggesting aligner:
        - rename `EnhancedWordAligner.md.hide` to `EnhancedWordAligner.md` and rename `EnhancedWordAlignmentTool.md` to `EnhancedWordAlignmentTool.md.hide` 

## 🧩 Components

### EnhancedWordAligner

The main component that provides an interactive interface for aligning words with suggestions.

- see Example implementation: [EnhancedWordAligner.md](./src/components/EnhancedWordAligner.md)

### useAlignmentSuggestions Hook

A custom hook that keeps the alignment counts and provides the suggester.

```js
import { useAlignmentSuggestions } from 'enhanced-word-aligner-rcl';

const alignmentSuggestionsManager = useAlignmentSuggestions({
  contextId,
  shown: isVisible,
  sourceLanguageId: 'el-x-koine',
  targetLanguageId: 'en',
  handleTrainingStateChange: updateTrainingStatus,
  translationMemory, // aligned target USFM and original language USFM by book
});

// Access the suggestion function
const { suggester } = alignmentSuggestionsManager.actions;
```


> **Important**: Call this hook once in the component tree, in a component that stays mounted.

### TrainingStateProvider

Manages and provides access to the current state of the alignment suggestions (for example, whether there are enough aligned verses to suggest from).  The useTrainingStateContext hook can be used anywhere within the component tree that is wrapped by the TrainingStateProvider to get the current training state.

```js
import { TrainingStateProvider, useTrainingStateContext } from 'enhanced-word-aligner-rcl';

// Wrap components that need access to training state
<TrainingStateProvider translate={translate} verbose={true}>
  <YourComponent />
</TrainingStateProvider>

// In child components:
const { state, actions } = useTrainingStateContext();
const { trainingComplete, trainingStatusStr } = state;
const { handleTrainingStateChange } = actions;
```

## High-level View of Alignment Suggestor

- the `TrainingStateProvider` wraps the _UsersAlignmentApp_

```
  <TrainingStateProvider
  />
    <UsersAlignmentApp>
  </TrainingStateProvider>
```

- in the _UsersAlignmentApp_, `useTrainingStateContext` hook is used to get the current training state. And `useAlignmentSuggestions` hook will be used once within the component tree to load the alignment counts and manage the suggestor.  If control of the suggestor is needed in a child component, then the actions returned by `useAlignmentSuggestions()` can be passed as a property to the child component. 

## 💻 Development

```shell script
# Install dependencies
yarn

# Start Styleguidist server
yarn start
```

## 💻 Publish
```shell script
# Install dependencies
yarn

# build and publish
yarn prepublishOnly
yarn publish
```

Then open your browser to `http://localhost:6003/`

## 🔄 Platform-Specific Information

- the `EnhancedWordAligner.md` example shows how to run in StyleGuidist.
- No web worker is needed on any platform. To upgrade a host app (such as NextJS) from 1.x, see [README_NEXTJS.md](README_NEXTJS.md).

## 📚 Documentation

For detailed information:
- EnhancedWordAligner: [EnhancedWordAligner.tsx](./src/components/EnhancedWordAligner.tsx)
- useAlignmentSuggestions: [useAlignmentSuggestions.ts](./src/hooks/useAlignmentSuggestions.ts)
- the suggester: [src/suggester](./src/suggester)
- TrainingStateProvider: [TrainingStateProvider.tsx](./src/hooks/TrainingStateProvider.tsx)

Example implementation: [EnhancedWordAligner.md](./src/components/EnhancedWordAligner.md)

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## 📄 License

This project is licensed under the terms of the MIT license.
