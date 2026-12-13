import { LookupSuggester, normalizeTarget, sourceKeys, stem } from '../LookupSuggester';
import { TAlignedVerse, TSourceToken, TTargetToken } from '../types';

const src = (text: string, strong: string, lemma: string, morph = '', occurrence = 1, occurrences = 1): TSourceToken =>
    ({ text, strong, lemma, morph, occurrence, occurrences });
const tgt = (words: string): TTargetToken[] => {
    const list = words.split(' ');
    return list.map((text, i) => ({
        text,
        occurrence: list.slice(0, i + 1).filter(w => w === text).length,
        occurrences: list.filter(w => w === text).length,
    }));
};

const PAUL = src('Παῦλος', 'G39720', 'Παῦλος', 'Gr,N,,,,,NMS,');
const SERVANT = src('δοῦλος', 'G14010', 'δοῦλος', 'Gr,N,,,,,NMS,');
const GOD = src('Θεοῦ', 'G23160', 'θεός', 'Gr,N,,,,,GMS,');

// "Paul, a servant of God"
const verse1: TAlignedVerse = {
    source: [PAUL, SERVANT, GOD],
    target: tgt('Paul a servant of God'),
    alignments: [[[0], [0]], [[1], [1, 2]], [[2], [3, 4]]],
};

describe('normalizeTarget', () => {
    test('lowercases and strips punctuation at the edges', () => {
        expect(normalizeTarget('God,')).toBe('god');
        expect(normalizeTarget('“Paul')).toBe('paul');
    });

    test('drops Arabic vowel marks and tatweel, and writes alef wasla as alef', () => {
        expect(normalizeTarget('ٱلْكَلِمَةَ')).toBe('الكلمة');
        expect(normalizeTarget('كَلِمَةُ')).toBe(normalizeTarget('كلمة'));
        expect(normalizeTarget('كـلمة')).toBe('كلمة');
    });

    test('joins Devanagari vowel signs typed in two parts', () => {
        expect(normalizeTarget('माेआबकाे')).toBe(normalizeTarget('मोआबको'));
    });
});

describe('sourceKeys', () => {
    test('strips Hebrew prefixes only at the second level', () => {
        const keys = sourceKeys(src('בִּ⁠ימֵי', 'b:H3117', 'יוֹם'));
        expect(keys[0]).toBe('b:H3117');
        expect(keys[1]).toBe('H3117');
    });

    test('second level is empty when there is no prefix', () => {
        expect(sourceKeys(PAUL)[1]).toBe('');
    });
});

describe('stem', () => {
    test('keeps short words and cuts long ones', () => {
        expect(stem('काम')).toBe('काम');
        expect(stem('servants')).toBe('serva');
    });
});

describe('LookupSuggester', () => {
    test('span bonus changes the order, not the reported confidence', () => {
        const plain = new LookupSuggester({ spanBonus: 0 });
        const bonus = new LookupSuggester({ spanBonus: 0.6 });
        for (let n = 0; n < 5; n++) {
            plain.addVerse(verse1);
            bonus.addVerse(verse1);
        }
        const target = tgt('Paul a servant of God');
        const bySource = (x: { source: number[] }, y: { source: number[] }) => x.source[0] - y.source[0];
        const a = plain.suggest(verse1.source, target).sort(bySource);
        const b = bonus.suggest(verse1.source, target).sort(bySource);
        expect(b).toEqual(a); // nothing competes here, so the same suggestions and confidences, in another order
        b.forEach(x => expect(x.confidence).toBeLessThanOrEqual(1));
    });

    test('suggests what it learned, in a new verse', () => {
        const s = new LookupSuggester();
        s.addVerse(verse1);
        s.addVerse(verse1);
        // "God and Paul"
        const result = s.suggest([GOD, PAUL], tgt('God and Paul'));
        const byFirstSource = Object.fromEntries(result.map(r => [r.source[0], r.target]));
        expect(byFirstSource[1]).toEqual([2]); // Παῦλος -> Paul
        expect(byFirstSource[0]).toContain(0); // Θεοῦ -> God
    });

    test('does not reuse words the user already aligned', () => {
        const s = new LookupSuggester();
        s.addVerse(verse1);
        const result = s.suggest(verse1.source, verse1.target, [[[0], [0]]]);
        expect(result.some(r => r.source.includes(0) || r.target.includes(0))).toBe(false);
    });

    test('pairs repeated words in order', () => {
        const s = new LookupSuggester();
        s.addVerse(verse1);
        const god1 = src('Θεοῦ', 'G23160', 'θεός', 'Gr,N,,,,,GMS,', 1, 2);
        const god2 = src('Θεοῦ', 'G23160', 'θεός', 'Gr,N,,,,,GMS,', 2, 2);
        const result = s.suggest([god1, god2], tgt('God and God'), []);
        const first = result.find(r => r.source[0] === 0);
        const second = result.find(r => r.source[0] === 1);
        expect(first?.target).toContain(0);
        expect(second?.target).toContain(2);
    });

    test('serializes and loads to the same suggestions', () => {
        const s = new LookupSuggester();
        s.addVerse(verse1);
        const copy = LookupSuggester.load(JSON.parse(JSON.stringify(s.serialize())));
        expect(copy.suggest(verse1.source, verse1.target)).toEqual(s.suggest(verse1.source, verse1.target));
    });

    test('gap filling stops at the user\'s alignments and skips stray words elsewhere', () => {
        // 1 Samuel 1:1 ending: "the son of Zuph an Ephraimite"; the user aligned "son of" and "Zuph" but
        // left "the" unaligned. The last word should get "an Ephraimite", not "the ... an Ephraimite".
        const son = src('בֶן', 'H1121a', 'בֵּן');
        const zuph = src('צוּף', 'H6689', 'צוּף');
        const ephraimite = src('אֶפְרָתִי', 'H0673', 'אֶפְרָתִי');
        const result = new LookupSuggester().suggest([son, zuph, ephraimite], tgt('the son of Zuph an Ephraimite'),
            [[[0], [1, 2]], [[1], [3]]]);
        expect(result).toEqual([{ source: [2], target: [4, 5], confidence: 0.05, kind: 'gap' }]);
    });

    test('gap filling takes only target words next to each other', () => {
        // the user's alignments cross: the gap for source word 1 is target words 1-4, and 2 is taken
        const words = ['a', 'b', 'c', 'd'].map((w, i) => src(w, `H000${i}`, w));
        const result = new LookupSuggester().suggest(words, tgt('w x y z v u'), [[[0], [0]], [[3], [2]], [[2], [5]]]);
        expect(result).toEqual([]);
    });

    test('returns nothing without history', () => {
        expect(new LookupSuggester().suggest(verse1.source, verse1.target)).toEqual([]);
    });
});
