#!/usr/bin/env bash
# Fails when the repository or a built artifact names a brand or a listed name.
#
#   tools/check-neutral-names.sh [--names FILE] [--brands DIR]... [--brand ID] [ARTIFACT ...]
#   tools/check-neutral-names.sh --selftest
#
# Two lists of names:
#   - every registered brand (each brands/<id>/brand.json but `_template`, from
#     the repository's brands/ and each --brands DIR): its appName and
#     shortName, its Android package and application ids, and its domains;
#   - the listed names: a file outside the repository (--names FILE, else
#     $NEUTRAL_NAMES_FILE), one Python regular expression per line, matched
#     without regard to case; blank lines and lines starting with '#' are
#     skipped. Without it the check refuses to run (exit 2), so a missing
#     list never passes as clean.
#
# Sources: every file of the repository (git's tracked and untracked files
# when it is a work tree, else a walk without build outputs and
# node_modules), names and contents, except brands/ (where brands are
# defined) for the brand names. Listed names are checked in brands/ too.
#
# Artifacts (APK, AAB, JAR, ZIP): every entry's name, and every entry's bytes
# read as UTF-8 and as UTF-16 at both alignments (dex string pools are
# MUTF-8; resources.arsc and the binary manifest may hold UTF-16), nested
# archives two levels deep. An artifact is built for one brand (--brand ID,
# else the -Pbrand default `_template`), whose own names it may hold.
#
# A brand name matches in any case, but not inside a lowercase word: before
# and after it there is no lowercase letter (so a name inside an ordinary
# word does not count, and one starting a camel-case identifier does).
#
# Exit status: 0 clean, 1 on any hit, 2 on a usage error.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v python3 > /dev/null || { echo "error: python3 is needed" >&2; exit 2; }
exec python3 -I - "$(dirname "$(dirname "$here")")" "$@" <<'PY'
import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

REPO = sys.argv[1]
ARGS = sys.argv[2:]
SKIP_DIRS = {'.git', 'build', '.gradle', '.kotlin', 'node_modules', 'dist', '.astro', '.turbo', '.idea'}
ARCHIVE_MAGIC = b'PK\x03\x04'
MAX_DEPTH = 2
CONTEXT = 30


def usage(message):
    print(f'check-neutral-names: {message}', file=sys.stderr)
    print('usage: check-neutral-names.sh [--names FILE] [--brands DIR]... [--brand ID] [ARTIFACT ...] | --selftest',
          file=sys.stderr)
    sys.exit(2)


# ── Names ────────────────────────────────────────────────────────────────

def read_listed(path):
    """The listed names file: one regular expression per line."""
    out = []
    with open(path, encoding='utf-8') as fh:
        for n, line in enumerate(fh, 1):
            line = line.rstrip('\n')
            if not line.strip() or line.lstrip().startswith('#'):
                continue
            try:
                out.append(re.compile(line, re.IGNORECASE))
            except re.error as e:
                usage(f'{path}:{n}: not a regular expression ({e})')
    if not out:
        usage(f'{path}: holds no name')
    return out


# A value a brand kept from the template or a reserved test name: example
# domains (RFC 2606), .test, .invalid, .localhost and com.example ids. Tests
# use them freely, so they name no brand.
PLACEHOLDER = re.compile(
    r'(^|\.)example\.(com|org|net)$|\.(example|test|invalid|localhost)$|^(example|test|invalid|localhost)$|^com\.example(\.|$)',
    re.IGNORECASE,
)


def brand_values(doc):
    """What names a brand in its brand.json."""
    values = []

    def add(v):
        if isinstance(v, str) and len(v.strip()) >= 3 and not PLACEHOLDER.search(v.strip()):
            values.append(v.strip())

    add(doc.get('appName'))
    add(doc.get('shortName'))
    android = doc.get('android') or {}
    add(android.get('package'))
    ids = android.get('applicationId') or {}
    if isinstance(ids, dict):
        for v in ids.values():
            add(v)
    domains = doc.get('domains') or {}
    if isinstance(domains, dict):
        for v in domains.values():
            add(v)
    return sorted(set(values), key=lambda s: (-len(s), s))


def brand_pattern(value):
    """A brand value: any case, spaces as any separator, not inside a lowercase word."""
    parts = [re.escape(p) for p in re.split(r'\s+', value)]
    body = r'[\s_.\-]?'.join(parts)
    return re.compile(rf'(?<![a-z\u00e0-\u024f])(?i:{body})(?![a-z\u00e0-\u024f])')


def read_brands(dirs):
    """brand id → its patterns, for every registered brand but the template."""
    brands = {}
    for d in dirs:
        if not os.path.isdir(d):
            usage(f'not a folder: {d}')
        for entry in sorted(os.listdir(d)):
            f = os.path.join(d, entry, 'brand.json')
            if entry == '_template' or not os.path.isfile(f):
                continue
            with open(f, encoding='utf-8') as fh:
                try:
                    doc = json.load(fh)
                except json.JSONDecodeError as e:
                    usage(f'{f}: not JSON ({e})')
            brands[entry] = [(v, brand_pattern(v)) for v in brand_values(doc)]
    return brands


# ── Matching ─────────────────────────────────────────────────────────────

def hits_in(text, patterns):
    out = []
    for rx in patterns:
        for m in rx.finditer(text):
            a, b = max(0, m.start() - CONTEXT), min(len(text), m.end() + CONTEXT)
            out.append(text[a:b].replace('\n', ' ').replace('\x00', '.').strip())
    return out


def decodings(data):
    yield data.decode('utf-8', errors='ignore')
    yield data.decode('utf-16-le', errors='ignore')
    if len(data) > 1:
        yield data[1:].decode('utf-16-le', errors='ignore')


# ── Sources ──────────────────────────────────────────────────────────────

def source_files(root):
    try:
        out = subprocess.run(
            ['git', '-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
            check=True, capture_output=True,
        ).stdout
        files = [p for p in out.decode('utf-8', errors='surrogateescape').split('\0') if p]
        return [p for p in files if os.path.isfile(os.path.join(root, p))]
    except (OSError, subprocess.CalledProcessError):
        files = []
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(x for x in dirnames if x not in SKIP_DIRS)
            for f in sorted(filenames):
                files.append(os.path.relpath(os.path.join(dirpath, f), root))
        return files


def check_sources(root, listed, all_brand_patterns):
    problems = []
    for rel in source_files(root):
        in_brands = rel.split('/', 1)[0] == 'brands'
        patterns = listed if in_brands else listed + all_brand_patterns
        for h in hits_in(rel, patterns):
            problems.append(f'{rel}: file name: {h}')
        with open(os.path.join(root, rel), 'rb') as fh:
            data = fh.read()
        if b'\x00' in data[:4096] or data[:4] == ARCHIVE_MAGIC:
            seen = set()
            for text in decodings(data):
                for h in hits_in(text, patterns):
                    if h not in seen:
                        seen.add(h)
                        problems.append(f'{rel}: bytes: {h}')
        else:
            for n, line in enumerate(data.decode('utf-8', errors='replace').split('\n'), 1):
                for h in hits_in(line, patterns):
                    problems.append(f'{rel}:{n}: {h}')
    return problems


# ── Artifacts ────────────────────────────────────────────────────────────

def check_archive(label, data, patterns, problems, depth=0):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for info in z.infolist():
            where = f'{label}!{info.filename}'
            for h in hits_in(info.filename, patterns):
                problems.append(f'{where}: entry name: {h}')
            if info.is_dir():
                continue
            blob = z.read(info)
            if depth < MAX_DEPTH and blob[:4] == ARCHIVE_MAGIC:
                try:
                    check_archive(where, blob, patterns, problems, depth + 1)
                    continue
                except zipfile.BadZipFile:
                    pass
            seen = set()
            for text in decodings(blob):
                for h in hits_in(text, patterns):
                    if h not in seen:
                        seen.add(h)
                        problems.append(f'{where}: {h}')


def check_artifacts(paths, patterns):
    problems = []
    for p in paths:
        with open(p, 'rb') as fh:
            data = fh.read()
        try:
            check_archive(os.path.basename(p), data, patterns, problems)
        except zipfile.BadZipFile:
            usage(f'not an archive: {p}')
    return problems


# ── Run ──────────────────────────────────────────────────────────────────

def report(title, problems, clean):
    if problems:
        print(f'{title}: {len(problems)} hit(s):')
        for line in problems[:500]:
            print(f'  {line}')
        if len(problems) > 500:
            print(f'  … and {len(problems) - 500} more')
        return True
    print(clean)
    return False


def run(repo, names_file, brand_dirs, brand_id, artifacts):
    listed = read_listed(names_file)
    brands = read_brands(brand_dirs)
    if brand_id != '_template' and brand_id not in brands:
        usage(f'brand {brand_id!r} is not registered in {", ".join(brand_dirs)}')
    every = [rx for b in brands.values() for _, rx in b]
    failed = report(
        'Sources',
        check_sources(repo, listed, every),
        f'Sources: neutral ({len(brands)} registered brand(s), {len(listed)} listed name(s)).',
    )
    if artifacts:
        others = [rx for b, values in brands.items() if b != brand_id for _, rx in values]
        problems = check_artifacts(artifacts, listed + others)
        failed = report('Artifacts', problems, 'Artifacts: neutral: ' + ', '.join(os.path.basename(a) for a in artifacts)) or failed
    return 1 if failed else 0


def selftest():
    """Plants each kind of hit in a scratch repository and artifact; each must be found, a clean one must pass."""
    base = tempfile.mkdtemp(prefix='neutral-names-')
    failures = []
    try:
        def write(rel, data):
            p = os.path.join(base, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, 'wb') as fh:
                fh.write(data if isinstance(data, bytes) else data.encode('utf-8'))
            return p

        names = write('names.txt', '# planted\nqz[_.\\-]?vexl\n')
        brands = os.path.join(base, 'repo', 'brands')
        write('repo/brands/_template/brand.json', json.dumps({'appName': 'Template App'}))
        write('repo/brands/lumo/brand.json', json.dumps({
            'appName': 'Lumo Spark', 'shortName': 'Lsp',
            'android': {'package': 'com.lumo.dating', 'applicationId': {'play': 'com.lumo.dating'}},
            'domains': {'api': 'api.lumo-spark.net', 'cdn': 'cdn.example.com', 'legal': 'lumo.test'},
        }))
        write('repo/brands/other/brand.json', json.dumps({'appName': 'Orvane'}))
        # A brand name inside a lowercase word is not the name; a placeholder domain a brand kept names nothing.
        write('repo/app/Clean.kt', 'val lumosparkle = 1\nval unlumospark = 2\nval title = "{appName}"\n'
              'val cdn = "https://cdn.example.com/x"\nval legal = "https://lumo.test"\n')
        repo = os.path.join(base, 'repo')

        def outcome(artifacts=(), brand='_template'):
            with contextlib.redirect_stdout(io.StringIO()):
                return run(repo, names, [brands], brand, list(artifacts))

        def expect(label, code, *args):
            got = outcome(*args)
            if got != code:
                failures.append(f'{label}: exit {got}, expected {code}')

        expect('clean tree', 0)
        for label, rel, data in [
            ('listed name in a source line', 'app/A.kt', 'val x = "Qz-Vexl"\n'),
            ('brand name starting an identifier', 'app/B.kt', 'class LumoSparkTheme\n'),
            ('brand name with another separator', 'app/C.kt', '// lumo_spark\n'),
            ('brand package', 'app/D.xml', '<a b="com.lumo.dating"/>\n'),
            ('brand domain', 'app/E.ts', 'const u = "https://api.lumo-spark.net"\n'),
            ('listed name in a file name', 'app/qzvexl.png', b'\x89PNG\x00'),
            ('listed name in a binary file', 'app/F.bin', b'\x00\x01qzvexl\x00'),
        ]:
            p = write(f'repo/{rel}', data)
            expect(label, 1)
            os.remove(p)
        expect('clean tree again', 0)

        def apk(name, entries, nested=None):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, 'w') as z:
                for n, d in entries.items():
                    z.writestr(n, d)
                if nested:
                    inner = io.BytesIO()
                    with zipfile.ZipFile(inner, 'w') as zi:
                        for n, d in nested.items():
                            zi.writestr(n, d)
                    z.writestr('lib/inner.jar', inner.getvalue())
            return write(f'out/{name}', buf.getvalue())

        clean = apk('clean.apk', {'classes.dex': b'dex\nLapp/core/Main;\x00lumosparkle', 'res/a.xml': 'x'.encode('utf-16-le')})
        expect('clean artifact', 0, [clean])
        own = apk('own.apk', {'resources.arsc': 'Lumo Spark'.encode('utf-16-le')})
        expect('an artifact may hold its own brand', 0, [own], 'lumo')
        expect('but not under another brand', 1, [own])
        for label, entries, nested in [
            ('UTF-8 in dex', {'classes.dex': b'\x00qzvexl\x00'}, None),
            ('UTF-16 in resources', {'resources.arsc': 'QZVEXL'.encode('utf-16-le')}, None),
            ('UTF-16 at an odd offset', {'resources.arsc': b'\x01' + 'qzvexl'.encode('utf-16-le')}, None),
            ('entry name', {'assets/qz.vexl.json': b'{}'}, None),
            ('nested archive', {'a': b'x'}, {'b.txt': b'Orvane'}),
            ('another brand in an artifact', {'classes.dex': b'\x00Orvane\x00'}, None),
        ]:
            expect(label, 1, [apk('bad.apk', entries, nested)])

        try:
            with contextlib.redirect_stderr(io.StringIO()):
                outcome((), 'nobody')
            failures.append('an unknown brand: no refusal')
        except SystemExit as e:
            if e.code != 2:
                failures.append(f'an unknown brand: exit {e.code}, expected 2')
    finally:
        shutil.rmtree(base, ignore_errors=True)
    if failures:
        print('Self-test failed:')
        for f in failures:
            print(f'  {f}')
        return 1
    print('Self-test passed: every planted name was found, the clean tree and artifacts passed.')
    return 0


def main():
    if ARGS == ['--selftest']:
        sys.exit(selftest())
    names_file = os.environ.get('NEUTRAL_NAMES_FILE') or None
    brand_dirs = [os.path.join(REPO, 'brands')]
    brand_id = '_template'
    artifacts = []
    it = iter(ARGS)
    for a in it:
        if a in ('--names', '--brands', '--brand'):
            v = next(it, None)
            if v is None:
                usage(f'{a} needs a value')
            if a == '--names':
                names_file = v
            elif a == '--brands':
                brand_dirs.append(os.path.abspath(v))
            else:
                brand_id = v
        elif a.startswith('-'):
            usage(f'unknown option {a}')
        elif not os.path.isfile(a):
            usage(f'not a file: {a}')
        else:
            artifacts.append(a)
    if not names_file:
        usage('the listed names are kept outside the repository: pass --names FILE or set NEUTRAL_NAMES_FILE')
    if not os.path.isfile(names_file):
        usage(f'not a file: {names_file}')
    sys.exit(run(REPO, names_file, brand_dirs, brand_id, artifacts))


main()
PY
