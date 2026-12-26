"""Cut the landing's typefaces down to the characters the site uses.

    python apps/docs/tools/fonts/build.py <folder with the original .ttf files>

Needs fontTools and brotli. The originals are not in the repo; each comes from
https://github.com/google/fonts (folder `ofl/<family>`), under the SIL Open Font
License 1.1. None of the three names a Reserved Font Name, so a subset may keep
its name. The licence texts are in public/fonts/licenses.

Writes public/fonts/*.woff2 (the hash in the name lets the CDN keep them for a
year) and data/fonts.generated.json, which lib/fonts.ts turns into @font-face
rules. The first heading and the check box's heading have their own small files
with only their letters (hero, heroJapanese), so the first screen needs little.
Every file loads when a letter of it is drawn. When a new text needs another character, lib/fonts.test.ts
names it. Run this again then.
"""
import glob
import hashlib
import io
import json
import os
import re
import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

DOCS = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
OUT = os.path.join(DOCS, 'public', 'fonts')

LATIN = set(range(0x20, 0x7F)) | set(range(0xA0, 0x100)) | {
    0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2026, 0x2022, 0x2192, 0x2212, 0x20AC, 0x2032}
# What the first screens' headings say, in Latin letters. The rest of the marks the running text needs.
TEXT = set(range(0x20, 0x7F)) | {0xA0, 0xB7, 0xD7, 0xE9, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2026, 0x2192, 0x2212}
# All kana and the usual marks, so most new headings need no new file.
KANA = set(range(0x3041, 0x3097)) | set(range(0x30A1, 0x30FF)) | {ord(c) for c in '、。・「」『』（）ー〜！？：々…'}


def read(*path):
    with open(os.path.join(DOCS, *path), encoding='utf-8') as f:
        return f.read()


# Copy keys whose text is running text, never set in the display face.
BODY_KEYS = 'a|you|role|lead|pain|line|desc|detail|text|provenance|editorLead|editorRest|why|note|priceNote|sampleLead|stayInCharge|summary|caption|shop|cause|fix'


def beyond_latin(text):
    return {ord(c) for c in text if ord(c) > 0x2FFF}


def hero_chars():
    """The letters of the first heading and the check box's heading, both languages."""
    out = ''
    for page, copy, name in (('index.mdx', 'landing-copy.ts', 'LANDING_CHECK'), ('ja.mdx', 'landing-copy-ja.ts', 'LANDING_CHECK_JA')):
        title = re.search(r'title=\{<>(.*?)</>\}', read('content', page)).group(1)
        body = read('lib', copy)
        body = body[re.search(rf'const {name}\b', body).start():]
        out += re.sub(r'<[^>]+>', '', title) + re.search(r"heading: '([^']*)'", body).group(1)
    return {ord(c) for c in out}


def japanese_chars():
    """(kana and the first screen, everything below it), without overlap."""
    page = read('content', 'ja.mdx')
    copy = read('lib', 'landing-copy-ja.ts')
    said = re.search(r"said: '([^']*)'", copy).group(1)
    first = beyond_latin(said) | {c for c in hero_chars() if c > 0x2FFF} | KANA
    # Leave out what is known to be running text rather than list the headings:
    # a key nobody listed then costs some bytes, not one letter in another face.
    copy = re.sub(r'(?s)/\*.*?\*/', '', copy)
    copy = re.sub(rf"(?m)^\s*(?:{BODY_KEYS}):\s*(?:\{{.*\}}|'(?:[^'\\]|\\.)*')", '', copy)
    headings = ''.join(re.findall(r'(?m)^#+ (.*)$', page))
    return first, beyond_latin(headings + copy) - first


def cut(src, chars, axes=None, features=None):
    font = TTFont(src, recalcTimestamp=False)
    if axes:
        font = instantiateVariableFont(font, axes)
        buf = io.BytesIO()
        font.save(buf)
        buf.seek(0)
        font = TTFont(buf, recalcTimestamp=False)
    options = subset.Options()
    options.flavor = 'woff2'
    options.layout_features = features or ['kern', 'liga', 'calt', 'ccmp', 'locl', 'mark', 'mkmk']
    options.name_IDs = ['*']
    options.notdef_outline = True
    s = subset.Subsetter(options)
    s.populate(unicodes=chars)
    s.subset(font)
    have = set(font.getBestCmap())
    font.flavor = 'woff2'
    buf = io.BytesIO()
    font.save(buf)
    return buf.getvalue(), have


def main(originals):
    ja_first, ja_rest = japanese_chars()
    palt = ['kern', 'palt', 'liga', 'ccmp', 'locl']
    hero = hero_chars()
    faces = [
        ('hero', 'Mushi Hero', 'Piazzolla[opsz,wght].ttf', {c for c in hero if c < 0x2FFF}, {'opsz': 30, 'wght': 760}, ['kern'], '760'),
        ('heroJapanese', 'Mushi Hero', 'KaiseiTokumin-ExtraBold.ttf', {c for c in hero if c > 0x2FFF}, None, palt, '760'),
        ('display', 'Mushi Display', 'Piazzolla[opsz,wght].ttf', LATIN, {'opsz': 30, 'wght': (600, 800)}, None, '600 800'),
        ('text', 'Mushi Text', 'AlegreyaSans-Regular.ttf', TEXT, None, ['kern'], '400'),
        ('textBold', 'Mushi Text', 'AlegreyaSans-Bold.ttf', TEXT, None, ['kern'], '600 700'),
        ('japaneseFirst', 'Mushi Kaisei', 'KaiseiTokumin-ExtraBold.ttf', ja_first, None, palt, '600 800'),
        ('japaneseRest', 'Mushi Kaisei', 'KaiseiTokumin-ExtraBold.ttf', ja_rest, None, palt, '600 800'),
    ]
    os.makedirs(OUT, exist_ok=True)
    for old in glob.glob(os.path.join(OUT, '*.woff2')):
        os.remove(old)
    data = {}
    for key, family, src, chars, axes, features, weight in faces:
        body, have = cut(os.path.join(originals, src), chars, axes, features)
        digest = hashlib.sha256(body).hexdigest()
        name = f"{re.sub(r'[^a-z]+', '-', src.split('.')[0].split('[')[0].lower()).strip('-')}.{digest[:8]}.woff2"
        with open(os.path.join(OUT, name), 'wb') as f:
            f.write(body)
        entry = {'family': family, 'file': f'fonts/{name}', 'weight': weight, 'sha256': digest, 'bytes': len(body)}
        if 'apanese' in key or key == 'hero':
            entry['chars'] = ''.join(chr(c) for c in sorted(have & chars))
        missing = sorted(chr(c) for c in chars - have if c > 0x2FFF)
        print(f'{name}: {len(body) / 1024:.1f} KB', f'not in the original: {"".join(missing)}' if missing else '')
        data[key] = entry
    with open(os.path.join(DOCS, 'data', 'fonts.generated.json'), 'w', encoding='utf-8', newline='\n') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')


if __name__ == '__main__':
    main(sys.argv[1])
