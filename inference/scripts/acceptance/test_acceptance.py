"""Offline checks for the acceptance harness. No network, no Pod."""
import ast
import copy
from contextlib import redirect_stderr
import io
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import acceptance as acc  # noqa: E402

GIB = 1024**3


def cfg(n=4):
    return acc.parse(['--pod', 'pod123', '--concurrency', str(n), 'status'])[0]


def status_row(c):
    args = ['vllm', 'serve', c.model_path, '--served-model-name', 'qwen-4bit',
            '--max-num-seqs', str(c.concurrency), '--max-model-len', str(c.context),
            '--kv-cache-dtype', 'fp8']
    return {'processes': [{'pid': 1, 'args': args}], 'health_status': 200, 'gateway_http': 200,
            'gateway_health': {'ready': True, 'imageInputVersion': 1, 'limits': {'contextTokens': c.context},
                               'admission': {'maxConcurrentRequests': c.concurrency, 'maxWaitingRequests': c.waiting,
                                             'activeRequests': 0, 'waitingRequests': 0}},
            'idle_counts': {g: 0 for g in acc.IDLE_GAUGES},
            'memory': {'memory.max': 100 * GIB, 'memory.current': 40 * GIB, 'memory.swap.current': 0,
                       'memory.events': {'oom': 0, 'oom_kill': 0}, 'shm_available_bytes': 16 * GIB}}


def remote_mixed_kind():
    """Load mixed_kind from remote_prompts.py without running its tokenizer code."""
    tree = ast.parse((Path(acc.HERE) / 'remote_prompts.py').read_text(encoding='utf-8'))
    fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'mixed_kind')
    scope = {}
    exec(compile(ast.Module([fn], []), 'remote_prompts', 'exec'), scope)
    return scope['mixed_kind']


def corpus(c):
    kind = remote_mixed_kind()
    rows = []
    for wave in acc.WAVES:
        for i in range(c.concurrency):
            k = kind(i, c.concurrency) if wave == 'mixed' else 'base'
            tokens = c.context - 128 - acc.SAFETY_TOKENS if wave == 'nearcontext' else 512
            rows.append({'wave': wave, 'id': i, 'target_input_tokens': tokens, 'max_tokens': 128,
                         'vision': k == 'vision'})
    return rows


class ParseTests(unittest.TestCase):
    def test_defaults(self):
        c = cfg(4)
        self.assertEqual((c.waiting, c.context), (12, 102400))
        self.assertEqual(c.model_path, '/workspace/qwen-4bit/model')
        self.assertTrue(str(c.token_file).endswith('4bit-chat-token'))
        self.assertEqual(c.host, 'pod123-8001.proxy.runpod.net')
        self.assertIn('acceptance-results', str(c.run_dir))

    def test_rejects_zero_concurrency(self):
        with self.assertRaises(SystemExit), redirect_stderr(io.StringIO()):
            acc.parse(['--pod', 'p', '--concurrency', '0', 'all'])

    def test_the_profile_option_is_gone(self):
        for profile in ('4bit', 'bf16'):
            with self.subTest(profile=profile), self.assertRaises(SystemExit), redirect_stderr(io.StringIO()):
                acc.parse(['--profile', profile, '--pod', 'p', '--concurrency', '4', 'all'])

    def test_prompt_code_injects_params(self):
        code = acc.build_prompt_code(cfg(3))
        params = ast.literal_eval(code.splitlines()[0].split('=', 1)[1].strip())
        self.assertEqual(params['concurrency'], 3)
        self.assertEqual(params['model_path'], '/workspace/qwen-4bit/model')
        self.assertNotIn('adapter', params)


class CorpusTests(unittest.TestCase):
    def test_mixed_wave_keeps_its_base_text_and_vision_split(self):
        kind = remote_mixed_kind()
        expected = {1: ['vision'], 2: ['base', 'vision'], 3: ['base', 'base', 'vision'],
                    4: ['base', 'base', 'base', 'vision'],
                    6: ['base'] * 5 + ['vision'],
                    8: ['base'] * 6 + ['vision'] * 2}
        for n, kinds in expected.items():
            with self.subTest(n=n):
                self.assertEqual([kind(i, n) for i in range(n)], kinds)

    def test_mixed_wave_has_vision_and_passes_for_every_concurrency(self):
        for n in (1, 2, 4, 8):
            c = cfg(n)
            acc.check_corpus(c, corpus(c))

    def test_corpus_without_vision_in_the_mixed_wave_is_refused(self):
        c = cfg(4)
        rows = corpus(c)
        for row in rows:
            row['vision'] = False
        with self.assertRaises(AssertionError):
            acc.check_corpus(c, rows)


class StatusTests(unittest.TestCase):
    def test_valid_row_passes(self):
        c = cfg(4)
        acc.validate_status(c, status_row(c))

    def test_requires_fp8_kv(self):
        c = cfg(4)
        row = status_row(c)
        args = row['processes'][0]['args']
        args[args.index('--kv-cache-dtype') + 1] = 'auto'
        with self.assertRaises(AssertionError):
            acc.validate_status(c, row)

    def test_requires_the_4bit_alias(self):
        c = cfg(4)
        row = status_row(c)
        args = row['processes'][0]['args']
        args[args.index('--served-model-name') + 1] = 'qwen-bf16-base'
        with self.assertRaises(AssertionError):
            acc.validate_status(c, row)

    def test_concurrency_mismatch_fails(self):
        c = cfg(4)
        row = status_row(c)
        row['gateway_health']['admission']['maxConcurrentRequests'] = 8
        with self.assertRaises(AssertionError):
            acc.validate_status(c, row)

    def test_busy_or_short_on_ram_fails(self):
        c = cfg(4)
        busy = status_row(c)
        busy['gateway_health']['admission']['activeRequests'] = 1
        low = status_row(c)
        low['memory']['memory.current'] = low['memory']['memory.max'] - 4 * GIB
        for row in (busy, low):
            with self.assertRaises(AssertionError):
                acc.validate_status(c, row)

    def test_oom_growth_against_baseline_fails(self):
        c = cfg(4)
        baseline = status_row(c)
        row = copy.deepcopy(baseline)
        row['memory']['memory.events']['oom_kill'] = 1
        with self.assertRaises(AssertionError):
            acc.validate_status(c, row, baseline)


class ResponseTests(unittest.TestCase):
    def headers(self, model, tokens=512, vision=False, extra=()):
        h = [('X-Context-Trimmed', '0'), ('Cache-Control', 'no-store'),
             ('X-Chat-Diagnostics', json.dumps({'model': model, 'gatewayTrimmedMessages': 0, 'inputTokensAfter': tokens})),
             *extra]
        if vision:
            h.append(('X-Chat-Image-Accepted', 'true'))
        return h

    def row(self, vision=False):
        return {'vision': vision, 'target_input_tokens': 512, 'max_tokens': 128}

    def test_base_headers_from_the_current_and_the_new_gateway(self):
        c = cfg(4)
        acc.check_headers(c, self.row(), self.headers('qwen-4bit'))
        acc.check_headers(c, self.row(), self.headers('qwen-4bit', extra=[('X-Chat-Adapter-Enabled', 'false')]))
        acc.check_headers(c, self.row(vision=True), self.headers('qwen-4bit', tokens=600, vision=True))
        for model in ('qwen-bf16-base', 'qwen-bf16'):
            with self.subTest(model=model), self.assertRaises(AssertionError):
                acc.check_headers(c, self.row(), self.headers(model))

    def test_requests_never_send_use_adapter(self):
        c = cfg(4)
        for row in (self.row(), self.row(vision=True)):
            row['content'] = 'What is 2+2?'
            self.assertNotIn('useAdapter', acc.payload(c, row))

    def test_vision_requests_ask_only_about_the_image(self):
        row = {**self.row(vision=True), 'content': 'Reply only with the integer 4.'}
        body = acc.payload(cfg(4), row)
        self.assertEqual(body['messages'], [{'role': 'user', 'content': acc.VISION_QUESTION}],
                         'The 4-bit model keeps an earlier "reply only 4" over a later override, '
                         'so the vision row tests vision alone')
        self.assertTrue(body['image'].startswith('data:image/png;base64,'))

    def test_oracles(self):
        self.assertTrue(acc.arithmetic_correct('4\n4\n4'))
        self.assertFalse(acc.arithmetic_correct('4 and 5'))
        self.assertFalse(acc.arithmetic_correct('four'))
        self.assertTrue(acc.vision_correct('Red.'))
        self.assertFalse(acc.vision_correct('red and blue'))

    def test_fixture_is_png(self):
        self.assertTrue(acc.png_uri().startswith('data:image/png;base64,iVBOR'))


if __name__ == '__main__':
    unittest.main()
