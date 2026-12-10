# Repository scripts

## Hygiene check

`check-repo-hygiene.py` reads the tracked files (`git ls-files`) and fails, naming each file, when:

- a file is an archive (`.zip`, `.tar`, `.gz`, `.tgz`, `.bz2`, `.xz`, `.7z`, `.rar`, `.zst`)
- a file is larger than 2 MiB (`MAX_TRACKED_FILE_BYTES`); the largest legitimate file today is
  `chat/package-lock.json` at about 0.3 MB
- a text file is not valid UTF-8, or contains the Unicode replacement character U+FFFD
- a relative link in a Markdown file points at a path that is not tracked; the failure names the line

External links, links inside code, and pure `#anchor` links are skipped, so the check makes no network
requests. Images and fonts, and any file containing a NUL byte, are treated as binary and skip the text checks.

The script finds the checkout itself, so it runs from any directory when given its path. The commands in this file are written for the repository root. It needs no dependencies beyond Python 3:

```sh
python scripts/check-repo-hygiene.py
```

Run its tests with `python scripts/test_check_repo_hygiene.py`. The
[Repository hygiene workflow](../.github/workflows/repo-hygiene.yml) runs both on every pull request.

### Allowed broken links

`allowed-broken-links.txt` lists links the check accepts although their target is not tracked, one per line
as `<markdown file> <link target exactly as written>`. Keep it short: fix or remove a broken link where you
can, and allowlist only a link whose target deliberately lives outside the repository, such as a screenshot
in the git-ignored `images-in-chat/` folder.
