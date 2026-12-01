"""Offline tests for the repository hygiene check."""
import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('hygiene', Path(__file__).with_name('check-repo-hygiene.py'))
hygiene = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hygiene)
WORKFLOW = Path(__file__).resolve().parent.parent / '.github' / 'workflows' / 'repo-hygiene.yml'


class HygieneTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.tracked = []

    def tearDown(self):
        self.temporary.cleanup()

    def add(self, path, content):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content.encode('utf-8') if isinstance(content, str) else content)
        self.tracked.append(path)

    def findings(self, allowed_links=frozenset()):
        return hygiene.findings(self.root, self.tracked, allowed_links)

    def test_clean_repository_has_no_findings(self):
        self.add('README.md', '# Title\n\nSee [guide](docs/guide.md#setup) and [web](https://example.com).\n')
        self.add('docs/guide.md', 'Back to [root](../README.md) and [folder](../docs/).\n')
        self.add('docs/logo.png', b'\x89PNG\r\n\x1a\n\x00\x00\xff\xfe')
        self.assertEqual(self.findings(), [])

    def test_file_over_the_size_limit_is_named(self):
        self.add('data/big.json', 'x' * (hygiene.MAX_TRACKED_FILE_BYTES + 1))
        self.add('data/limit.json', 'x' * hygiene.MAX_TRACKED_FILE_BYTES)
        self.assertEqual(len(self.findings()), 1, 'a file exactly at the limit is allowed')
        self.assertIn('data/big.json', self.findings()[0])
        self.assertIn('size limit', self.findings()[0])

    def test_archive_is_named_whatever_its_size(self):
        for name in ['backup.zip', 'logs.tar.gz', 'bundle.7z', 'dump.tgz', 'old.rar']:
            self.add(name, b'tiny')
        self.assertEqual(sorted(self.findings()), sorted(f'{name}: archive files are not allowed'
                         for name in ['backup.zip', 'logs.tar.gz', 'bundle.7z', 'dump.tgz', 'old.rar']))

    def test_text_that_is_not_utf8_or_holds_a_replacement_character_is_named(self):
        self.add('notes/gbk.md', '中文说明\n'.encode('gbk'))
        self.add('notes/mangled.txt', f'broken {chr(0xFFFD)} text\n')
        found = self.findings()
        self.assertIn('notes/gbk.md: not valid UTF-8', found)
        self.assertIn('notes/mangled.txt: contains the Unicode replacement character U+FFFD', found)
        self.assertEqual(len(found), 2)

    def test_broken_relative_markdown_link_is_named_with_its_line(self):
        self.add('docs/report.md', '# Report\n\n![chart](images/chart.png)\n'
                 'Moved: [plan](../plan.md) and [ok](report.md)\n'
                 '```\n[not a link](missing.md)\n```\n'
                 'Inline `[code](missing.md)` and [mail](mailto:a@b.c) and [anchor](#top).\n'
                 '[ref]: ./gone/\n')
        self.assertEqual(self.findings(), [
            'docs/report.md:3: broken link images/chart.png',
            'docs/report.md:4: broken link ../plan.md',
            'docs/report.md:9: broken link ./gone/',
        ])

    def test_allowlisted_link_is_skipped(self):
        self.add('docs/report.md', '![chart](images/chart.png)\n')
        self.assertEqual(self.findings({('docs/report.md', 'images/chart.png')}), [])

    def test_allowlist_file_is_read_as_file_and_target_pairs(self):
        self.add('scripts/allowed.txt', 'docs/report.md images/chart.png\n\n')
        self.assertEqual(hygiene.read_allowlist(self.root / 'scripts/allowed.txt'),
                         {('docs/report.md', 'images/chart.png')})

    def test_workflow_states_the_same_size_limit_as_the_script(self):
        mebibytes = hygiene.MAX_TRACKED_FILE_BYTES // (1024 * 1024)
        self.assertRegex(WORKFLOW.read_text(encoding='utf-8'), rf'name: .*\b{mebibytes} MiB\b',
                         'the workflow step name must state the limit the script enforces')


if __name__ == '__main__':
    unittest.main()
