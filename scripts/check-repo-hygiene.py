"""Fail when tracked files are oversized, archives, badly encoded, or Markdown links point nowhere."""
from pathlib import Path, PurePosixPath
import posixpath
import re
import subprocess
import sys
from urllib.parse import unquote

MAX_TRACKED_FILE_BYTES = 2 * 1024 * 1024
ARCHIVE_SUFFIXES = ('.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.zst')
BINARY_SUFFIXES = frozenset({'.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.pdf',
                             '.woff', '.woff2', '.ttf', '.otf', '.eot'})
MARKDOWN_SUFFIXES = frozenset({'.md', '.markdown'})
REPLACEMENT_CHARACTER = chr(0xFFFD)
ALLOWLIST = Path(__file__).with_name('allowed-broken-links.txt')
INLINE_LINK = re.compile(r'!?\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)')
REFERENCE_DEFINITION = re.compile(r'^\s{0,3}\[[^\]]+\]:\s*(<[^>]*>|\S+)')
INLINE_CODE = re.compile(r'`[^`]*`')
URL_SCHEME = re.compile(r'^[A-Za-z][A-Za-z0-9+.-]*:')
FENCE = re.compile(r'^\s{0,3}(```|~~~)')


def read_allowlist(path):
    if not path.is_file():
        return set()
    pairs = (line.split() for line in path.read_text(encoding='utf-8').splitlines())
    return {(fields[0], fields[1]) for fields in pairs if len(fields) == 2}


def link_targets(text):
    in_fence = False
    for number, line in enumerate(text.splitlines(), start=1):
        if FENCE.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        code_free = INLINE_CODE.sub('', line)
        for match in [*INLINE_LINK.finditer(code_free), *REFERENCE_DEFINITION.finditer(code_free)]:
            yield number, match.group(1).strip('<>')


def repository_path(source, target):
    if URL_SCHEME.match(target):
        return None
    path = unquote(re.split(r'[#?]', target, maxsplit=1)[0])
    if not path:
        return None
    joined = path.lstrip('/') if path.startswith('/') else posixpath.join(posixpath.dirname(source), path)
    return posixpath.normpath(joined)


def broken_links(source, text, existing, allowed_links):
    for number, target in link_targets(text):
        resolved = repository_path(source, target)
        if resolved is None or (source, target) in allowed_links:
            continue
        if resolved not in existing:
            yield f'{source}:{number}: broken link {target}'


def existing_paths(tracked):
    paths = set(tracked)
    for path in tracked:
        paths.update(str(parent) for parent in PurePosixPath(path).parents)
    return paths


def findings(root, tracked, allowed_links):
    existing = existing_paths(tracked)
    found = []
    for path in tracked:
        file = Path(root, path)
        if not file.is_file():
            continue
        lowered = path.lower()
        if lowered.endswith(ARCHIVE_SUFFIXES):
            found.append(f'{path}: archive files are not allowed')
            continue
        size = file.stat().st_size
        if size > MAX_TRACKED_FILE_BYTES:
            found.append(f'{path}: {size} bytes exceeds the size limit of {MAX_TRACKED_FILE_BYTES} bytes')
            continue
        data = file.read_bytes()
        if PurePosixPath(lowered).suffix in BINARY_SUFFIXES or b'\0' in data:
            continue
        try:
            text = data.decode('utf-8')
        except UnicodeDecodeError:
            found.append(f'{path}: not valid UTF-8')
            continue
        if REPLACEMENT_CHARACTER in text:
            found.append(f'{path}: contains the Unicode replacement character U+FFFD')
        if PurePosixPath(lowered).suffix in MARKDOWN_SUFFIXES:
            found.extend(broken_links(path, text, existing, allowed_links))
    return found


def tracked_files(root):
    listing = subprocess.run(['git', 'ls-files', '-z'], cwd=root, check=True, capture_output=True).stdout
    return [name for name in listing.decode('utf-8').split('\0') if name]


def main():
    root = Path(subprocess.run(['git', 'rev-parse', '--show-toplevel'], check=True,
                               capture_output=True, text=True).stdout.strip())
    found = findings(root, tracked_files(root), read_allowlist(ALLOWLIST))
    for finding in found:
        print(finding)
    print(f'{len(found)} hygiene problem(s) found' if found else 'Repository hygiene check passed')
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main())
