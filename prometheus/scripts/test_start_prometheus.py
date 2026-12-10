"""Exercise the actual startup renderer with an isolated fake Prometheus binary."""
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import unittest

RETIRED_POD_ID = 'RUNPOD_' + 'BF' + '16_POD_ID'
SHELL = shutil.which('sh') or (r'C:\Program Files\Git\bin\sh.exe' if os.name == 'nt' else None)

@unittest.skipUnless(SHELL and Path(SHELL).exists(), 'A POSIX shell is required')
class StartupTests(unittest.TestCase):
    def render(self, variables):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            stub = root / 'prometheus'
            stub.write_text('#!/bin/sh\nexit 0\n')
            stub.chmod(0o755)
            source = Path(__file__).with_name('start-prometheus.sh').read_text()
            source = source.replace('/tmp/', root.as_posix() + '/').replace('/bin/prometheus', stub.as_posix())
            env = {key: value for key, value in os.environ.items()
                   if key not in ('RUNPOD_METRICS_TOKEN',
                                  'RUNPOD_4BIT_POD_ID', RETIRED_POD_ID,
                                  'FLUX2_METRICS_TARGET', 'FLUX2_METRICS_TOKEN', 'FLUX2_ALERT_RULES')}
            env.update(variables)
            result = subprocess.run([SHELL, '-c', source], env=env, text=True, capture_output=True)
            config = (root / 'prometheus.yml').read_text().replace(root.as_posix(), '/tmp') if (root / 'prometheus.yml').exists() else ''
            token = root / 'metrics-token'
            mode = stat.S_IMODE(token.stat().st_mode) if token.exists() else None
            if result.returncode == 0 and os.environ.get('PROMTOOL'):
                checked = subprocess.run([os.environ['PROMTOOL'], 'check', 'config', str(root / 'prometheus.yml')],
                                         text=True, capture_output=True)
                self.assertEqual(checked.returncode, 0, checked.stdout + checked.stderr)
            return result, config, mode

    def test_pod_id_gives_one_labelled_target_in_the_vllm_job(self):
        result, config, mode = self.render({'RUNPOD_METRICS_TOKEN': 'x' * 64,
                                            'RUNPOD_4BIT_POD_ID': 'fourbitpod1'})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(config.count('job_name:'), 1)
        self.assertIn('job_name: vllm', config)
        self.assertIn('scheme: https', config)
        self.assertIn('scrape_timeout: 12s', config)
        self.assertNotIn('rule_files:', config)
        if os.name != 'nt':
            self.assertEqual(mode, 0o600)
        self.assertEqual(config.split('static_configs:\n')[1],
                         '      - targets:\n'
                         '          - "fourbitpod1-8889.proxy.runpod.net"\n'
                         '        labels:\n'
                         '          profile: "4bit"\n')
        self.assertNotIn('instance', config)
        self.assertNotIn('relabel', config)
        self.assertNotIn('x' * 64, config + result.stdout + result.stderr)

    def test_retired_pod_id_is_ignored_whether_set_empty_or_malformed(self):
        _, expected, _ = self.render({'RUNPOD_METRICS_TOKEN': 'x' * 64, 'RUNPOD_4BIT_POD_ID': 'fourbitpod1'})
        for retired in ('', 'otherpod2', 'https://not-a-pod-id', 'POD 1'):
            with self.subTest(retired=retired):
                result, config, _ = self.render({'RUNPOD_METRICS_TOKEN': 'x' * 64,
                                                 'RUNPOD_4BIT_POD_ID': 'fourbitpod1', RETIRED_POD_ID: retired})
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(config, expected)
                self.assertEqual(re.findall(r'profile: "([^"]+)"', config), ['4bit'])

    def test_malformed_pod_id_fails_before_generating_config(self):
        for pod in ['pod1-8889.proxy.runpod.net', 'https://pod1', 'pod1-8889', 'pod1,pod2', 'POD1',
                    ' ', ' pod1', 'pod1\n', 'pod1\n  evil: true', 'pod1"', 'pod1;echo unsafe', '*']:
            with self.subTest(pod=pod):
                result, config, mode = self.render({'RUNPOD_METRICS_TOKEN': 'x' * 64, 'RUNPOD_4BIT_POD_ID': pod})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(config, '')
                self.assertIsNone(mode)
                self.assertIn('RUNPOD_4BIT_POD_ID', result.stderr)
                self.assertNotIn('x' * 64, result.stdout + result.stderr)

    def test_missing_pod_id_fails_before_generating_config(self):
        for variables in ({}, {'RUNPOD_4BIT_POD_ID': ''}, {RETIRED_POD_ID: 'otherpod2'}):
            with self.subTest(variables=variables):
                result, config, mode = self.render({'RUNPOD_METRICS_TOKEN': 'x' * 64, **variables})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(config, '')
                self.assertIsNone(mode)
                self.assertIn('RUNPOD_4BIT_POD_ID', result.stderr)
                self.assertNotIn('x' * 64, result.stdout + result.stderr)
    def test_examples_and_tests_name_no_real_pod(self):
        root = Path(__file__).parent.parent
        # Real Pod IDs are 14 lower-case letters and digits; placeholders here are not.
        pod_id = re.compile(r'\b(?=[a-z]*[0-9])(?=[0-9]*[a-z])[a-z0-9]{14}\b')
        for name in ('prometheus.example.yml', '.env.example', 'compose.yaml', 'README.md',
                     'scripts/start-prometheus.sh', 'scripts/test_start_prometheus.py'):
            with self.subTest(file=name):
                text = (root / name).read_text(encoding='utf-8')
                self.assertEqual(pod_id.findall(text), [])

    def test_old_flux2_variables_are_ignored_and_change_nothing(self):
        base = {'RUNPOD_METRICS_TOKEN': 'chat-secret-' + 'x' * 40,
                'RUNPOD_4BIT_POD_ID': 'fourbitpod1'}
        _, expected, _ = self.render(base)
        leftovers = [
            {'FLUX2_METRICS_TARGET': 'images-8889.proxy.runpod.net',
             'FLUX2_METRICS_TOKEN': 'image-secret-' + 'y' * 40,
             'FLUX2_ALERT_RULES': 'groups: []'},
            # Values that the old startup script rejected must no longer fail startup.
            {'FLUX2_METRICS_TARGET': 'https://not-a-hostname/metrics', 'FLUX2_METRICS_TOKEN': 'short'},
            {'FLUX2_METRICS_TARGET': 'flux.example'},
            {'FLUX2_METRICS_TOKEN': base['RUNPOD_METRICS_TOKEN']},
        ]
        for extra in leftovers:
            with self.subTest(extra=sorted(extra)):
                result, config, _ = self.render({**base, **extra})
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(config, expected)
                self.assertEqual(config.count('job_name:'), 1)
                self.assertNotIn('rule_files:', config)
                for value in extra.values():
                    self.assertNotIn(value, config + result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
