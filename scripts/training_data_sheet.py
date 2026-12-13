#!/usr/bin/env python3
"""
Builds spreadsheets/training-data.xlsx: an overview of trainingData/ (the alignment data the eval
harness scores suggesters on), with the books of each target language and testament.

    python scripts/training_data_sheet.py [trainingDataDir] [out.xlsx]

Needs openpyxl. The split follows eval/__tests__/evalSuggesters.test.ts bookHoldout mode (pickTestBook) and
eval/evalUtils.ts (groupKey, usableTestVerseCount, TUNING_PROJECTS); keep them in step.
Summary counts are formulas over the Books sheet: recalculate (open in Excel or LibreOffice) to see them.
"""
import json
import os
import re
import sys
import unicodedata
from collections import defaultdict

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'trainingData')
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, 'spreadsheets', 'training-data.xlsx')
MIN_TEST_VERSES = 100  # EVAL_MIN_TEST_VERSES default
MAX_TEST = 150  # EVAL_MAX_TEST default

# from eval/evalUtils.ts
TUNING_PROJECTS = ['en_ult_gal_book', 'hi_glt_heb_book', 'ta_irv_heb_book', 'es-419_glt_est_book',
                   'ne_glt_rut_book', 'fa_glt_jas_book']

LANGUAGES = {
    'ar': 'Arabic', 'bn': 'Bengali', 'en': 'English', 'es-419': 'Spanish (Latin America)',
    'fa': 'Persian (Farsi)', 'gu': 'Gujarati', 'hi': 'Hindi', 'id': 'Indonesian', 'ne': 'Nepali',
    'or': 'Odia', 'ru': 'Russian', 'ta': 'Tamil', 'te': 'Telugu', 'tg': 'Tajik', 'vi': 'Vietnamese',
}

BOOKS = [  # canonical order
    ('gen', 'Genesis'), ('exo', 'Exodus'), ('lev', 'Leviticus'), ('num', 'Numbers'), ('deu', 'Deuteronomy'),
    ('jos', 'Joshua'), ('jdg', 'Judges'), ('rut', 'Ruth'), ('1sa', '1 Samuel'), ('2sa', '2 Samuel'),
    ('1ki', '1 Kings'), ('2ki', '2 Kings'), ('1ch', '1 Chronicles'), ('2ch', '2 Chronicles'), ('ezr', 'Ezra'),
    ('neh', 'Nehemiah'), ('est', 'Esther'), ('job', 'Job'), ('psa', 'Psalms'), ('pro', 'Proverbs'),
    ('ecc', 'Ecclesiastes'), ('sng', 'Song of Songs'), ('isa', 'Isaiah'), ('jer', 'Jeremiah'),
    ('lam', 'Lamentations'), ('ezk', 'Ezekiel'), ('dan', 'Daniel'), ('hos', 'Hosea'), ('jol', 'Joel'),
    ('amo', 'Amos'), ('oba', 'Obadiah'), ('jon', 'Jonah'), ('mic', 'Micah'), ('nam', 'Nahum'),
    ('hab', 'Habakkuk'), ('zep', 'Zephaniah'), ('hag', 'Haggai'), ('zec', 'Zechariah'), ('mal', 'Malachi'),
    ('mat', 'Matthew'), ('mrk', 'Mark'), ('luk', 'Luke'), ('jhn', 'John'), ('act', 'Acts'), ('rom', 'Romans'),
    ('1co', '1 Corinthians'), ('2co', '2 Corinthians'), ('gal', 'Galatians'), ('eph', 'Ephesians'),
    ('php', 'Philippians'), ('col', 'Colossians'), ('1th', '1 Thessalonians'), ('2th', '2 Thessalonians'),
    ('1ti', '1 Timothy'), ('2ti', '2 Timothy'), ('tit', 'Titus'), ('phm', 'Philemon'), ('heb', 'Hebrews'),
    ('jas', 'James'), ('1pe', '1 Peter'), ('2pe', '2 Peter'), ('1jn', '1 John'), ('2jn', '2 John'),
    ('3jn', '3 John'), ('jud', 'Jude'), ('rev', 'Revelation'),
]
BOOK_NAME = dict(BOOKS)
BOOK_ORDER = {b: i for i, (b, _) in enumerate(BOOKS)}

# styles copied from checking-tool-wrapper/spreadsheets/training-data.xlsx
OCEAN = '014263'
TITLE_FONT = Font(size=16, bold=True, color=OCEAN)
SUBTITLE_FONT = Font(italic=True, color='555555')
HEADER_FONT = Font(bold=True, color='FFFFFF')
HEADER_FILL = PatternFill('solid', fgColor=OCEAN)
HEADER_ALIGN = Alignment(horizontal='center', vertical='center', wrap_text=True)
THIN = Side(style='thin', color='BFBFBF')
HEADER_BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
BAND_FILL = PatternFill('solid', fgColor='EAF6FB')
TEST_FILL = PatternFill('solid', fgColor='FCEBD3')
BOLD = Font(bold=True)
NUM = '#,##0'


def is_punctuation(text):
    """eval/evalUtils.ts isPunctuationToken: no letter and no decimal digit"""
    return not any(unicodedata.category(ch).startswith('L') or unicodedata.category(ch) == 'Nd' for ch in text)


def load_projects():
    projects = {}
    for f in sorted(os.listdir(DATA_DIR)):
        if not f.endswith('_book.json'):
            continue
        with open(os.path.join(DATA_DIR, f), encoding='utf8') as fh:
            d = json.load(fh)
        verses = d['verses'].values()
        aligned = [v for v in verses if v['alignments']]

        def complete(v):  # eval/evalUtils.ts isComplete: punctuation tokens may stay unaligned
            used = {i for a in v['alignments'] for i in a[1]}
            return bool(v['alignments']) and all(i in used or is_punctuation(t['text'])
                                                 for i, t in enumerate(v['target']))

        usable = [v for v in verses
                  if complete(v) and v.get('sourceOrder') == 'bible' and v.get('targetOrder') == 'text']
        testament = 'OT' if d['origLang'] == 'uhb' else 'NT'
        name = d['project']
        projects[name] = {
            'project': name,
            'short': re.sub(r'_book$', '', name),
            'lang': d['languageId'],
            'langName': LANGUAGES.get(d['languageId'], d.get('languageName') or d['languageId']),
            'bible': d['resourceId'],
            'book': d['bookId'],
            'testament': testament,
            'orig': f"{'UHB' if d['origLang'] == 'uhb' else 'UGNT'} {d['origBible'].split('_')[0]}",
            'group': f"{d['languageId']}_{d['resourceId'].lower()}_{testament}",
            'verses': len(d['verses']),
            'aligned': len(aligned),
            'usable': len(usable),
            'alignments': sum(len(v['alignments']) for v in verses),
            'sourceWords': sum(len(v['source']) for v in verses),
            'targetWords': sum(len(v['target']) for v in verses),
            'tuning': name in TUNING_PROJECTS,
        }
    return projects


def pick_test_book(names, projects):
    """eval/__tests__/evalSuggesters.test.ts pickTestBook"""
    if len(names) < 2:
        return None, 'only one book'
    by_size = sorted(names, key=lambda p: projects[p]['aligned'])  # stable, like Array.sort
    largest = by_size[-1]
    for p in by_size:
        if p != largest and projects[p]['usable'] >= MIN_TEST_VERSES:
            return p, None
    return None, f'no book besides the largest has {MIN_TEST_VERSES}+ usable verses'


def header(ws, row, titles, widths):
    for i, (t, w) in enumerate(zip(titles, widths), start=1):
        c = ws.cell(row=row, column=i, value=t)
        c.font, c.fill, c.alignment, c.border = HEADER_FONT, HEADER_FILL, HEADER_ALIGN, HEADER_BORDER
        ws.column_dimensions[c.column_letter].width = w
    ws.row_dimensions[row].height = 32


def title(ws, text, subtitle=None):
    ws['A1'] = text
    ws['A1'].font = TITLE_FONT
    if subtitle:
        ws['A2'] = subtitle
        ws['A2'].font = SUBTITLE_FONT


def write_row(ws, row, values, fill=None, bold=False, num_from=None):
    for i, v in enumerate(values, start=1):
        c = ws.cell(row=row, column=i, value=v)
        if fill:
            c.fill = fill
        if bold:
            c.font = BOLD
        if isinstance(v, (int, float)) or (isinstance(v, str) and v.startswith('=')):
            c.number_format = NUM
        if num_from and i >= num_from:
            c.number_format = NUM


def main():
    projects = load_projects()
    with open(os.path.join(DATA_DIR, 'index.json'), encoding='utf8') as fh:
        generated = json.load(fh).get('generated', '')[:10]

    groups = defaultdict(list)
    for name in sorted(projects):  # listProjects order
        groups[projects[name]['group']].append(name)
    group_info = {}
    for g, names in groups.items():
        test, skipped = pick_test_book(names, projects)
        group_info[g] = {'test': test, 'skipped': skipped}
        for n in names:
            projects[n]['role'] = 'not held out' if skipped else ('test' if n == test else 'training')

    def sort_key(p):
        return (p['langName'], p['testament'] != 'OT', p['bible'].lower(), BOOK_ORDER.get(p['book'], 999))

    rows = sorted(projects.values(), key=sort_key)
    first, last = 5, 4 + len(rows)

    wb = Workbook()

    # --- Books -----------------------------------------------------------------------------------
    ws = wb.active
    ws.title = 'Books'
    title(ws, 'Books', 'One row per translationCore project (one book) in trainingData/. '
                       'Book-holdout test books are shaded.')
    cols = ['Project', 'Book', 'Testament', 'Target language', 'Code', 'Bible', 'Group', 'Original text',
            'Verses', 'Aligned verses', 'Usable test verses', 'Alignments', 'Source words', 'Target words',
            'Book-holdout role', 'Tuning project']
    header(ws, 4, cols, [16, 16, 10, 22, 8, 7, 14, 15, 9, 10, 10, 11, 11, 11, 12, 9])
    band = False
    for r, p in enumerate(rows, start=first):
        fill = TEST_FILL if p['role'] == 'test' else (BAND_FILL if band else None)
        band = not band
        write_row(ws, r, [p['short'], BOOK_NAME.get(p['book'], p['book']), p['testament'], p['langName'],
                          p['lang'], p['bible'], p['group'], p['orig'], p['verses'], p['aligned'], p['usable'],
                          p['alignments'], p['sourceWords'], p['targetWords'], p['role'],
                          'yes' if p['tuning'] else ''], fill)
    ws.freeze_panes = 'B5'
    ws.auto_filter.ref = f'A4:P{last}'

    B = lambda col: f"Books!${col}${first}:${col}${last}"  # noqa: E731

    # --- Summary ---------------------------------------------------------------------------------
    s = wb.create_sheet('Summary', 0)
    title(s, 'Word alignment training and test data',
          f'From trainingData/ (index.json generated {generated}); split as the eval bookHoldout mode uses it '
          '(each group\'s test book is never trained on).')
    header(s, 4, ['Split', 'Books', 'Target languages', 'Groups', 'OT books', 'NT books', 'Aligned verses',
                  'Usable test verses', 'Alignments', 'Target words'], [14, 9, 11, 9, 9, 9, 11, 11, 12, 12])
    splits = [('training', None), ('test', TEST_FILL), ('not held out', BAND_FILL)]
    for r, (split, fill) in enumerate(splits, start=5):
        cond = f'{B("O")},"{split}"'
        distinct = lambda col: (f'=SUMPRODUCT(({B("O")}="{split}")/'  # noqa: E731
                                f'COUNTIFS({B(col)},{B(col)},{B("O")},{B("O")}))')
        write_row(s, r, [split, f'=COUNTIFS({cond})', distinct('E'), distinct('G'),
                         f'=COUNTIFS({cond},{B("C")},"OT")', f'=COUNTIFS({cond},{B("C")},"NT")',
                         f'=SUMIFS({B("J")},{cond})', f'=SUMIFS({B("K")},{cond})',
                         f'=SUMIFS({B("L")},{cond})', f'=SUMIFS({B("N")},{cond})'], fill)
    write_row(s, 8, ['all', f'=COUNTA({B("A")})', f'=SUMPRODUCT(1/COUNTIF({B("E")},{B("E")}))',
                     f'=SUMPRODUCT(1/COUNTIF({B("G")},{B("G")}))', f'=COUNTIF({B("C")},"OT")',
                     f'=COUNTIF({B("C")},"NT")', f'=SUM({B("J")})', f'=SUM({B("K")})', f'=SUM({B("L")})',
                     f'=SUM({B("N")})'], bold=True)
    tests = sorted((gi['test'] for gi in group_info.values() if gi['test']), key=lambda n: projects[n]['short'])
    tuning = [projects[n]['short'] for n in TUNING_PROJECTS if n in projects]
    s.freeze_panes = 'B5'
    s.auto_filter.ref = 'A4:J7'
    s['A10'] = ('Groups: target language + Bible + testament, as the app keeps alignment history. A group is '
                f'held out only if it has 2+ books and a test book with {MIN_TEST_VERSES}+ usable verses.')
    s['A11'] = f'Test books ({len(tests)}): ' + ', '.join(projects[n]['short'] for n in tests)
    s['A12'] = f'Tuning projects ({len(tuning)}): ' + ', '.join(tuning) + ' (eval/evalUtils.ts TUNING_PROJECTS)'

    # --- By target language ----------------------------------------------------------------------
    lang = wb.create_sheet('By target language')
    title(lang, 'By target language', 'The books of each target language, by testament. Test books are '
                                      'marked with *; counts are aligned verses.')
    header(lang, 4, ['Language', 'Code', 'Bibles', 'OT books', 'NT books', 'OT books #', 'NT books #',
                     'OT aligned verses', 'NT aligned verses', 'Alignments', 'Test books'],
           [24, 8, 12, 34, 52, 9, 9, 11, 11, 12, 9])
    langs = sorted({(p['langName'], p['lang']) for p in rows})
    for r, (name, code) in enumerate(langs, start=5):
        def books(t):
            return ', '.join(f"{BOOK_NAME[p['book']]}{'*' if p['role'] == 'test' else ''}"
                             + (f" ({p['bible'].lower()})" if len({q['bible'].lower() for q in rows if q['lang'] == code
                                                         and q['testament'] == t}) > 1 else '')
                             for p in rows if p['lang'] == code and p['testament'] == t)
        bibles = ', '.join(sorted({p['bible'].lower() for p in rows if p['lang'] == code}))
        c = f'{B("E")},$B{r}'
        write_row(lang, r, [name, code, bibles, books('OT'), books('NT'),
                            f'=COUNTIFS({c},{B("C")},"OT")', f'=COUNTIFS({c},{B("C")},"NT")',
                            f'=SUMIFS({B("J")},{c},{B("C")},"OT")', f'=SUMIFS({B("J")},{c},{B("C")},"NT")',
                            f'=SUMIFS({B("L")},{c})', f'=COUNTIFS({c},{B("O")},"test")'],
                  BAND_FILL if (r - 5) % 2 else None)
        for col in 'DE':
            lang[f'{col}{r}'].alignment = Alignment(wrap_text=True, vertical='top')
    tr = 5 + len(langs)
    write_row(lang, tr, ['All', '', '', '', ''] + [f'=SUM({col}5:{col}{tr - 1})' for col in 'FGHIJK'],
              BAND_FILL if len(langs) % 2 else None, bold=True)
    lang.freeze_panes = 'B5'
    lang.auto_filter.ref = f'A4:K{tr - 1}'

    # --- By group --------------------------------------------------------------------------------
    grp = wb.create_sheet('By group')
    title(grp, 'By group', 'Target language + Bible + testament: the books the app learns from together. '
                           'Held-out groups are shaded where they have a test book.')
    header(grp, 4, ['Group', 'Language', 'Testament', 'Bible', 'Books #', 'Books', 'Test book', 'Training books',
                    'Holdout', 'Aligned verses', 'Usable test verses', 'Alignments', 'Test verses scored'],
           [14, 22, 10, 7, 8, 40, 14, 34, 36, 10, 10, 12, 10])
    gkeys = sorted(groups, key=lambda g: (projects[groups[g][0]]['langName'], groups[g][0].split('_')[0],
                                          projects[groups[g][0]]['testament'] != 'OT', g))
    for r, g in enumerate(gkeys, start=5):
        names = sorted(groups[g], key=lambda n: BOOK_ORDER.get(projects[n]['book'], 999))
        p0 = projects[names[0]]
        gi = group_info[g]
        test = gi['test']
        train = [BOOK_NAME[projects[n]['book']] for n in names if n != test] if test else []
        scored = min(MAX_TEST, projects[test]['usable']) if test else 0
        c = f'{B("G")},$A{r}'
        write_row(grp, r, [g, p0['langName'], p0['testament'], p0['bible'].lower(), f'=COUNTIFS({c})',
                           ', '.join(BOOK_NAME[projects[n]['book']] for n in names),
                           BOOK_NAME[projects[test]['book']] if test else '', ', '.join(train),
                           'test book held out' if test else f'skipped: {gi["skipped"]}',
                           f'=SUMIFS({B("J")},{c})', f'=SUMIFS({B("K")},{c})', f'=SUMIFS({B("L")},{c})', scored],
                  TEST_FILL if test else None)
        for col in 'FHI':
            grp[f'{col}{r}'].alignment = Alignment(wrap_text=True, vertical='top')
    tr = 5 + len(gkeys)
    write_row(grp, tr, ['All', '', '', '', f'=SUM(E5:E{tr - 1})', '', f'=COUNTIF(G5:G{tr - 1},"?*")', '', '',
                        f'=SUM(J5:J{tr - 1})', f'=SUM(K5:K{tr - 1})', f'=SUM(L5:L{tr - 1})',
                        f'=SUM(M5:M{tr - 1})'], bold=True)
    grp.freeze_panes = 'B5'
    grp.auto_filter.ref = f'A4:M{tr - 1}'

    # --- Notes -----------------------------------------------------------------------------------
    notes = wb.create_sheet('Notes')
    title(notes, 'Notes')
    notes.column_dimensions['A'].width = 120
    lines = [
        'Data: trainingData/<project>.json, extracted from translationCore projects by scripts/extractTrainingData.js. '
        'A verse holds its original-language (source) words, target words and the alignments between them.',
        'Aligned verses have at least one alignment. Usable test verses are complete (every target word aligned, except punctuation tokens such as the Bengali danda ৷) '
        'with reliable word order (source order from the original-language bible, target order from the verse '
        'text); only these are scored. Source and target words count every verse, as in index.json.',
        'Testament: Old Testament books align to the Hebrew (UHB) and New Testament books to the Greek (UGNT).',
        'Group: target language + Bible (case-insensitive) + testament (eval/evalUtils.ts groupKey), the same way '
        'the app keeps one set of count tables per group.',
        f'Split (bookHoldout mode, eval/__tests__/evalSuggesters.test.ts pickTestBook): in a group of 2+ books, the test book '
        f'is the smallest book (by aligned verses), other than the largest, with {MIN_TEST_VERSES}+ usable verses. '
        f'The suggester learns from the group\'s other books (training) and is scored on up to {MAX_TEST} of the '
        'test book\'s usable verses. Groups with one book, or no such book, are not held out.',
        'Other eval modes use every book: verses mode holds out 10% of each book\'s usable verses (up to 150); '
        'sequential mode walks each book verse by verse. Tuning projects were used to tune LookupSuggester options, '
        'so their scores are also reported without them.',
        'Built by scripts/training_data_sheet.py. Summary, By target language and By group counts are formulas '
        'over the Books sheet.',
    ]
    for i, text in enumerate(lines, start=3):
        c = notes.cell(row=i, column=1, value=text)
        c.alignment = Alignment(wrap_text=True, vertical='top')
        notes.row_dimensions[i].height = 15 * (1 + len(text) // 130)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    wb.save(OUT)
    print(f'{OUT}: {len(rows)} books, {len(langs)} languages, {len(groups)} groups, {len(tests)} test books')


if __name__ == '__main__':
    main()
