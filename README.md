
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

## 🔍 How alignment suggestions work

Suggestions come from three steps. The first learns from alignments already made in the project. The other two fill in where there is no history.

### 1. Alignment history (count tables)

**What is counted.** For every aligned verse in the loaded books, the library counts which target words each original language word was aligned to.
- It counts the whole target phrase ("of the law"), each word in it, and each word's rough stem (its first 60% of letters).
- It also counts which target words go with each morphology code, for example a postposition with a genitive noun.
- Original language words that were aligned together (up to 3) are counted as a group.

**How original language words are matched.** Each word is looked up by Strong's number first, then Strong's number without Hebrew prefixes, then lemma, then the word itself. The most specific level that has any history is used, and less specific levels count for less.

**How target words are compared.** Target words are compared in lowercase, without punctuation at either end. Arabic vowel marks are ignored, because they change with grammatical case.

**Where the counts are kept.**
- Counts are kept separately for each Bible and testament, using the `bibleId` the host app passes. For example, `unfoldingWord/en/ust` OT is a separate group from `unfoldingWord/en/ult` OT, so one Bible's alignments are never used for another.
- They are saved per book in IndexedDB. A book is counted again only when its aligned USFM changes. Deleting a book takes its counts back out.

**Suggesting a verse.**
1. For each original language word or group, every phrase or word it was aligned to before is found in the verse.
2. Each candidate is scored by how often it was aligned that way (count ÷ times the word was seen), times a position score. The position score is higher when the target words are at about the same place in the verse (0–100%) as the original language word. When a word and its translation each occur the same number of times in the verse, they are paired in order.
3. Candidates are taken best first, so no word is used twice. Words the user has already aligned are left out. Longer phrases get a small bonus, so "of them" can win over "them". Candidates below the minimum confidence (0.04) are dropped.
4. A leftover target word next to a suggestion is added to it, if that suggestion's original language word often goes with that word.

### 2. Filling gaps

A single unaligned original language word may sit between two alignments, which can be the user's own or suggested. It is then aligned to the unaligned target words between their targets. This happens only if there are 1–3 of those words, they are next to each other, and the word order agrees. These suggestions have a confidence of 0.05. This step needs no alignment history.

### 3. Co-occurrence fallback (words with no history)

**What it learns from.** When a book loads, its text is indexed, whether aligned or not: for each original language word and each target word, the verses it occurs in. The index isn't saved; it is rebuilt from the host app's text.

**When it suggests.** For an original language word with no alignment history, it scores each free target word by how often the two occur in the same verses of the book (the Dice coefficient), times the position score. It suggests the best pair only when that score is high enough, and gives each word at most one target word.

**How to recognize these suggestions.** They have low confidence (the score × 0.1), so they rank below suggestions from history.

**With no alignment history at all.** This step still runs, so a book with no alignment history can still get suggestions from its own text. The settings dialog lists only the books with alignment history, so it can show no books while suggestions still appear. Set `cooccurrence: false` in the host config to turn this step off.

### Settings

- **Saved per Bible and testament:** turning suggestions off, and the source word group length (how many original language words can be suggested together; default 3).
- **From the host config:** the other options.

For the design, measurements and decisions behind these rules, see [plans/alignment-suggester-rewrite.md](plans/alignment-suggester-rewrite.md).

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
