#!/usr/bin/env node
/**
 * Extracts word-alignment training data from translationCore projects into trainingData/.
 * See plans/alignment-suggester-rewrite.md ("Alignment data in translationCore projects").
 *
 * Usage:
 *   node scripts/extractTrainingData.js [projectsDir] [outDir] [resourcesDir]
 * Defaults: ~/translationCore/projects, ./trainingData, ~/translationCore/resources
 *
 * Reads, per project folder (<languageId>_<resourceId>_<bookId>_book):
 *   .apps/translationCore/alignmentData/<book>/<chapter>.json  (alignments + wordBank)
 *   <book>/<chapter>.json                                      (target verse text)
 *   manifest.json                                              (language, direction)
 *
 * Writes trainingData/<project>.json:
 * {
 *   project, languageId, languageName, direction, resourceId, bookId, origLang,
 *   verses: {
 *     "<chapter>:<verse>": {
 *       source: [{ text, strong, lemma, morph, occurrence, occurrences }],  // verse order
 *       target: [{ text, occurrence, occurrences }],                        // verse order
 *       alignments: [ [sourceIndexes], [targetIndexes] ],                   // aligned groups only
 *       sourceOrder: 'bible' | 'file',   // how source order was found
 *       targetOrder: 'text' | 'file'     // how target order was found
 *     }
 *   }
 * }
 * and trainingData/index.json with per-project counts. Projects with no alignments, and those in
 * EXCLUDED_PROJECTS, are skipped.
 *
 * Source order comes from the original-language bible in resourcesDir (UGNT for NT, UHB for OT),
 * matching each topWord by text and occurrence. If any word can't be matched, the order in the
 * alignment file is kept and sourceOrder is 'file'.
 * Target order comes from finding each word (by occurrence) in the verse text. If any word can't
 * be found, the alignment file order (aligned words, then wordBank) is kept and targetOrder is 'file'.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = os.homedir();
const projectsDir = process.argv[2] || path.join(home, 'translationCore', 'projects');
const outDir = process.argv[3] || path.join(process.cwd(), 'trainingData');
const resourcesDir = process.argv[4] || path.join(home, 'translationCore', 'resources');

// test projects with too few alignments to be useful
const EXCLUDED_PROJECTS = ['ar_test_phm_book', 'my_tsta_tit_book'];

const NT_BOOKS = ['mat', 'mrk', 'luk', 'jhn', 'act', 'rom', '1co', '2co', 'gal', 'eph', 'php', 'col',
  '1th', '2th', '1ti', '2ti', 'tit', 'phm', 'heb', 'jas', '1pe', '2pe', '1jn', '2jn', '3jn', 'jud', 'rev'];

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
};

const num = (v, dflt = 1) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dflt;
};

/** newest version folder of an original-language bible, preferring unfoldingWord over Door43-Catalog */
function findOrigBibleDir(origLang) {
  const [lang, bible] = origLang === 'ugnt' ? ['el-x-koine', 'ugnt'] : ['hbo', 'uhb'];
  const base = path.join(resourcesDir, lang, 'bibles', bible);
  if (!fs.existsSync(base)) return null;
  const versions = fs.readdirSync(base).filter((d) => /^v\d/.test(d));
  const key = (d) => {
    const [ver, owner] = d.slice(1).split('_');
    return [...ver.split('.').map(Number), owner === 'unfoldingWord' ? 1 : 0];
  };
  versions.sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
      const d = (ka[i] || 0) - (kb[i] || 0);
      if (d) return d;
    }
    return 0;
  });
  const best = versions.pop();
  return best ? path.join(base, best) : null;
}

/** flattened word texts of a resource verse, in order */
function flattenWords(verseObjects, out = []) {
  for (const vo of verseObjects || []) {
    if (vo.type === 'word' && vo.text) out.push(vo.text);
    if (vo.children) flattenWords(vo.children, out);
  }
  return out;
}

const origChapterCache = {};
function getOrigVerseWords(origDir, bookId, chapter, verse) {
  if (!origDir) return null;
  const key = `${origDir}|${bookId}|${chapter}`;
  if (!(key in origChapterCache)) {
    origChapterCache[key] = readJson(path.join(origDir, bookId, `${chapter}.json`));
  }
  const ch = origChapterCache[key];
  if (!ch) return null;
  // verse spans like "1-2" are keyed by the span; fall back to concatenating verses
  if (ch[verse]) return flattenWords(ch[verse].verseObjects);
  const span = String(verse).match(/^(\d+)-(\d+)$/);
  if (span) {
    const words = [];
    for (let v = num(span[1]); v <= num(span[2]); v++) {
      if (!ch[v]) return null;
      flattenWords(ch[v].verseObjects, words);
    }
    return words;
  }
  return null;
}

/** position of each source word in the original-language verse, or null if any can't be placed */
function orderSourceByBible(sourceWords, bibleWords) {
  if (!bibleWords) return null;
  const nfc = (s) => (s || '').normalize('NFC');
  const positions = {};
  const seen = {};
  bibleWords.forEach((w, i) => {
    const t = nfc(w);
    seen[t] = (seen[t] || 0) + 1;
    positions[`${t}:${seen[t]}`] = i;
  });
  const result = [];
  for (const w of sourceWords) {
    const pos = positions[`${nfc(w.text)}:${w.occurrence}`];
    if (pos === undefined) return null;
    result.push(pos);
  }
  return result;
}

const isWordChar = (ch) => !!ch && /[\p{L}\p{M}\p{N}⁠‌‍'’]/u.test(ch);

/** character offset of the occurrence-th match of word in text (whole word if possible) */
function findWordOffset(text, word, occurrence) {
  if (!text || !word) return -1;
  for (const wholeWord of [true, false]) {
    let count = 0;
    let from = 0;
    for (;;) {
      const i = text.indexOf(word, from);
      if (i < 0) break;
      const ok = !wholeWord || (!isWordChar(text[i - 1]) && !isWordChar(text[i + word.length]));
      if (ok && ++count === occurrence) return i;
      from = i + 1;
    }
  }
  return -1;
}

function extractVerse(entry, verseText, bibleWords) {
  const source = [];
  const target = [];
  const groups = [];

  for (const al of entry.alignments || []) {
    const s = (al.topWords || []).map((t) => {
      source.push({
        text: t.word,
        strong: t.strong,
        lemma: t.lemma,
        morph: t.morph,
        occurrence: num(t.occurrence),
        occurrences: num(t.occurrences),
      });
      return source.length - 1;
    });
    const tIdx = (al.bottomWords || []).map((b) => {
      target.push({ text: b.word, occurrence: num(b.occurrence), occurrences: num(b.occurrences) });
      return target.length - 1;
    });
    if (s.length && tIdx.length) groups.push([s, tIdx]);
  }
  for (const b of entry.wordBank || []) {
    target.push({ text: b.word, occurrence: num(b.occurrence), occurrences: num(b.occurrences) });
  }

  // reorder source into verse order
  let sourceOrder = 'file';
  const srcPos = orderSourceByBible(source, bibleWords);
  let srcMap = source.map((_, i) => i);
  if (srcPos) {
    sourceOrder = 'bible';
    srcMap = reorder(source, srcPos);
  }

  // reorder target into verse order
  let targetOrder = 'file';
  const offsets = target.map((t) => findWordOffset(verseText, t.text, t.occurrence));
  let tgtMap = target.map((_, i) => i);
  if (target.length && offsets.every((o) => o >= 0)) {
    targetOrder = 'text';
    tgtMap = reorder(target, offsets);
  }

  const alignments = groups.map(([s, t]) => [
    s.map((i) => srcMap[i]).sort((a, b) => a - b),
    t.map((i) => tgtMap[i]).sort((a, b) => a - b),
  ]);

  return { source, target, alignments, sourceOrder, targetOrder };
}

/** sorts arr in place by keys; returns map oldIndex -> newIndex */
function reorder(arr, keys) {
  const idx = arr.map((_, i) => i).sort((a, b) => keys[a] - keys[b] || a - b);
  const sorted = idx.map((i) => arr[i]);
  const map = [];
  idx.forEach((oldI, newI) => { map[oldI] = newI; });
  arr.splice(0, arr.length, ...sorted);
  return map;
}

function verseSortKey(ref) {
  const [c, v] = ref.split(':');
  return num(c, 0) * 1000 + num(String(v).split('-')[0], 0);
}

function extractProject(projectName) {
  const projectPath = path.join(projectsDir, projectName);
  const alignRoot = path.join(projectPath, '.apps', 'translationCore', 'alignmentData');
  if (!fs.existsSync(alignRoot)) return null;
  const manifest = readJson(path.join(projectPath, 'manifest.json')) || {};
  const parts = projectName.split('_');
  const bookId = manifest.project?.id || fs.readdirSync(alignRoot)[0];
  const origLang = NT_BOOKS.includes(bookId) ? 'ugnt' : 'uhb';
  const origDir = findOrigBibleDir(origLang);

  const out = {
    project: projectName,
    languageId: manifest.target_language?.id || parts[0],
    languageName: manifest.target_language?.name || '',
    direction: manifest.target_language?.direction || 'ltr',
    resourceId: manifest.resource?.id || (parts.length >= 4 ? parts[1] : ''),
    bookId,
    origLang,
    origBible: origDir ? path.basename(origDir) : null,
    verses: {},
  };
  const stats = {
    verses: 0, alignedVerses: 0, alignments: 0, sourceWords: 0, targetWords: 0,
    sourceOrderFile: 0, targetOrderFile: 0,
  };

  const bookDir = path.join(alignRoot, bookId);
  const chapters = fs.existsSync(bookDir) ? fs.readdirSync(bookDir).filter((f) => f.endsWith('.json')) : [];
  for (const file of chapters) {
    const chapter = path.basename(file, '.json');
    const alignChapter = readJson(path.join(bookDir, file)) || {};
    const textChapter = readJson(path.join(projectPath, bookId, file)) || {};
    for (const [verse, entry] of Object.entries(alignChapter)) {
      if (!entry || typeof entry !== 'object') continue;
      const bibleWords = getOrigVerseWords(origDir, bookId, chapter, verse);
      const v = extractVerse(entry, textChapter[verse] || '', bibleWords);
      if (!v.source.length && !v.target.length) continue;
      out.verses[`${chapter}:${verse}`] = v;
      stats.verses++;
      if (v.alignments.length) stats.alignedVerses++;
      stats.alignments += v.alignments.length;
      stats.sourceWords += v.source.length;
      stats.targetWords += v.target.length;
      if (v.sourceOrder === 'file') stats.sourceOrderFile++;
      if (v.targetOrder === 'file') stats.targetOrderFile++;
    }
  }
  out.verses = Object.fromEntries(Object.entries(out.verses).sort(([a], [b]) => verseSortKey(a) - verseSortKey(b)));
  return { out, stats };
}

function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const projects = fs.readdirSync(projectsDir)
    .filter((p) => !EXCLUDED_PROJECTS.includes(p))
    .filter((p) => fs.statSync(path.join(projectsDir, p)).isDirectory())
    .sort();
  const index = { generated: new Date().toISOString(), projects: {} };
  const totals = {};
  for (const p of projects) {
    const result = extractProject(p);
    if (!result || !result.stats.alignments) continue; // skip projects with no alignments
    const { out, stats } = result;
    fs.writeFileSync(path.join(outDir, `${p}.json`), JSON.stringify(out));
    index.projects[p] = {
      languageId: out.languageId, resourceId: out.resourceId, bookId: out.bookId,
      origLang: out.origLang, origBible: out.origBible, ...stats,
    };
    for (const [k, v] of Object.entries(stats)) totals[k] = (totals[k] || 0) + v;
    console.log(`${p}: ${stats.verses} verses, ${stats.alignments} alignments` +
      ` (source order from file: ${stats.sourceOrderFile}, target order from file: ${stats.targetOrderFile})`);
  }
  index.totals = { projects: Object.keys(index.projects).length, ...totals };
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(index, null, 2));
  console.log('totals', index.totals);
}

main();
