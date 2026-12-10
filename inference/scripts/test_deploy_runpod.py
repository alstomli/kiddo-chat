"""Offline tests for the deployment safety decisions."""
from contextlib import redirect_stderr
import importlib.util
import io
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('deploy', Path(__file__).with_name('deploy-runpod.py'))
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)
IMAGE = 'zihan000/qwen-inference@sha256:' + 'a' * 64
PREVIOUS = 'zihan000/qwen-inference@sha256:' + 'b' * 64
ENV = {'RUNPOD_4BIT_POD_ID': 'int4pod', 'DEPLOY_IMAGE': IMAGE,
       'RUNPOD_API_KEY': 'test-api', 'RUNPOD_4BIT_CHAT_TOKEN': 'int4-token'}
WEB_ENV = {**ENV, 'TAVILY_API_KEY': 'fixture-provider-key'}
RETIRED = {'RUNPOD_POD_ID': 'retiredpod', 'RUNPOD_CHAT_TOKEN': 'retired-token',
           'RUNPOD_BF16_POD_ID': 'bf16pod', 'RUNPOD_BF16_CHAT_TOKEN': 'bf16-token'}
POD_ENV = {'MODEL_PROFILE': '4bit', 'SERVED_MODEL_NAME': 'qwen-4bit', 'MAX_NUM_SEQS': '2',
           'MAX_MODEL_LEN': '40960', 'JUPYTER_PASSWORD': 'fixture-existing-secret'}
IMAGE_ON = {'CHAT_IMAGE_GENERATION_ENABLED': 'true', 'CHAT_WEB_SEARCH_TOOL_PARSER': 'qwen3_xml'}
WITHOUT_PROFILE = {key: value for key, value in POD_ENV.items() if key != 'MODEL_PROFILE'}


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        network = patch.object(deploy, 'urlopen', side_effect=AssertionError('Unmocked network request'))
        network.start()
        self.addCleanup(network.stop)

    def test_pod_api_uses_runpod_rest_api_v2(self):
        response = unittest.mock.MagicMock()
        response.__enter__.return_value.read.return_value = b'{"image": "x"}'
        with patch.dict(os.environ, {'RUNPOD_API_KEY': 'test-api'}), \
                patch.object(deploy, 'urlopen', return_value=response) as opened:
            self.assertEqual(deploy.api('GET', '/pods/testpod'), {'image': 'x'})
        request = opened.call_args.args[0]
        self.assertEqual(request.full_url, 'https://api.runpod.io/v2/pods/testpod',
                         'REST API v1 (rest.runpod.io) was retired')
        self.assertEqual(request.get_header('Authorization'), 'Bearer test-api')

    def test_web_staging_preserves_all_unrelated_settings_and_never_verifies(self):
        for current in (POD_ENV, WITHOUT_PROFILE):
            with self.subTest(current=current):
                result = deploy.web_environment(current, 'stage', '', 'fixture-provider-key')
                for key, value in current.items():
                    self.assertEqual(result[key], value)
                self.assertEqual('MODEL_PROFILE' in result, 'MODEL_PROFILE' in current)
                self.assertEqual(result['CHAT_WEB_SEARCH_TOOL_PARSER'], 'qwen3_xml')
                self.assertEqual(result['CHAT_WEB_SEARCH_ENABLED'], 'false')
                self.assertEqual(result['CHAT_WEB_SEARCH_MODEL_VERIFIED'], 'false')
                self.assertEqual(result['CHAT_WEB_SEARCH_VERIFIED_MODEL'], '')
                self.assertEqual(result['TAVILY_API_KEY'], 'fixture-provider-key')
        self.assertNotIn('TAVILY_API_KEY', POD_ENV)

    def test_web_enable_requires_staging_and_the_exact_4bit_alias(self):
        staged = deploy.web_environment(POD_ENV, 'stage', '', 'fixture-provider-key')
        enabled = deploy.web_environment(staged, 'enable-base', 'qwen-4bit', 'fixture-provider-key')
        self.assertEqual(enabled['CHAT_WEB_SEARCH_VERIFIED_MODEL'], 'qwen-4bit')
        self.assertEqual(enabled['CHAT_WEB_SEARCH_ENABLED'], 'true')
        self.assertEqual(enabled['CHAT_WEB_SEARCH_MODEL_VERIFIED'], 'true')
        self.assertEqual(enabled['JUPYTER_PASSWORD'], POD_ENV['JUPYTER_PASSWORD'])
        for alias in ('unverified', 'qwen-bf16', 'qwen-bf16-base', 'qwen-4bit-base'):
            with self.subTest(alias=alias), self.assertRaises(ValueError):
                deploy.web_environment(staged, 'enable-base', alias, 'fixture-provider-key')
        with self.assertRaises(ValueError):
            deploy.web_environment(POD_ENV, 'enable-base', 'qwen-4bit', 'fixture-provider-key')

    def test_enable_adapter_is_not_a_web_action(self):
        staged = deploy.web_environment(POD_ENV, 'stage', '', 'fixture-provider-key')
        for alias in ('qwen-4bit', 'qwen-bf16'):
            with self.subTest(alias=alias), self.assertRaises(ValueError):
                deploy.web_environment(staged, 'enable-adapter', alias, 'fixture-provider-key')

    def test_web_settings_accept_the_launcher_default_alias_and_refuse_others(self):
        self.assertEqual(deploy.web_environment({'MAX_NUM_SEQS': '4'}, 'stage', '', 'key')['CHAT_WEB_SEARCH_ENABLED'], 'false')
        for current in ({**POD_ENV, 'SERVED_MODEL_NAME': 'qwen-bf16'}, {**POD_ENV, 'SERVED_MODEL_NAME': 'other'},
                        {**POD_ENV, 'CHAT_GATEWAY_IMPLEMENTATION': 'python'}):
            with self.subTest(current=current), self.assertRaises(ValueError):
                deploy.web_environment(current, 'stage', '', 'key')

    def test_web_stage_rejects_a_missing_key_and_a_verified_alias(self):
        for alias, key in [('', ''), ('qwen-4bit', 'fixture-key'), ('', 'two words')]:
            with self.subTest(alias=alias, key=key), self.assertRaises(ValueError):
                deploy.web_environment(POD_ENV, 'stage', alias, key)

    def test_web_disable_preserves_key_parser_and_ordinary_serving_settings(self):
        staged = deploy.web_environment(POD_ENV, 'stage', '', 'fixture-provider-key')
        enabled = deploy.web_environment(staged, 'enable-base', 'qwen-4bit', 'fixture-provider-key')
        disabled = deploy.web_environment(enabled, 'disable', '', '')
        self.assertEqual(disabled['CHAT_WEB_SEARCH_ENABLED'], 'false')
        self.assertEqual(disabled['CHAT_WEB_SEARCH_MODEL_VERIFIED'], 'false')
        self.assertEqual(disabled['CHAT_WEB_SEARCH_VERIFIED_MODEL'], '')
        self.assertEqual(disabled['TAVILY_API_KEY'], enabled['TAVILY_API_KEY'])
        self.assertEqual(disabled['CHAT_WEB_SEARCH_TOOL_PARSER'], enabled['CHAT_WEB_SEARCH_TOOL_PARSER'])
        self.assertEqual(disabled['MODEL_PROFILE'], '4bit')

    @patch.dict(os.environ, {**WEB_ENV, 'DEPLOY_WEB_SEARCH_ACTION': 'stage'}, clear=True)
    @patch.object(deploy, 'summary')
    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'check_web_capability', side_effect=RuntimeError('capability failed'))
    @patch.object(deploy, 'api', return_value={'image': IMAGE, 'status': 'RUNNING', 'env': POD_ENV})
    def test_web_capability_failure_rolls_back_full_environment_and_image_without_logging_key(self, api, check, apply, summary):
        with self.assertRaises(RuntimeError):
            deploy.main()
        self.assertEqual(apply.call_count, 2)
        target = apply.call_args_list[0].kwargs['env']
        self.assertEqual(target['CHAT_WEB_SEARCH_ENABLED'], 'false')
        self.assertEqual(target['TAVILY_API_KEY'], 'fixture-provider-key')
        self.assertEqual(apply.call_args_list[1].kwargs['env'], POD_ENV)
        self.assertEqual(apply.call_args_list[1].args[1], IMAGE)
        self.assertNotIn('fixture-provider-key', str(summary.call_args_list))
        self.assertNotIn('fixture-existing-secret', str(summary.call_args_list))

    def deploy_web_action(self, action, alias, pod_env, models):
        """Deploy a web action against a fake Runpod API whose gateway health lists `models`."""
        environment = {**WEB_ENV, 'DEPLOY_WEB_SEARCH_ACTION': action, 'DEPLOY_WEB_SEARCH_VERIFIED_ALIAS': alias}
        health = {'webSearchVersion': 1, 'webSearch': {'reason': 'disabled' if action in ('stage', 'disable') else 'ready', 'models': models}}

        class Health:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def read(self, *args):
                return json.dumps(health).encode()

        patched = []

        def api(method, path, body=None):
            if method == 'PATCH':
                patched.append(body)
                return {}
            return {'image': PREVIOUS, 'status': 'RUNNING', 'env': pod_env, **(patched[-1] if patched else {})}

        with patch.dict(os.environ, environment, clear=True), patch.object(deploy, 'api', side_effect=api), \
                patch.object(deploy, 'check_transition'), patch.object(deploy, 'summary'), \
                patch.object(deploy.subprocess, 'run'), patch.object(deploy, 'urlopen', return_value=Health()):
            deploy.main()
        return patched

    def test_web_search_uses_the_single_alias_and_one_model(self):
        pod_env = {'MODEL_PROFILE': '4bit', 'SERVED_MODEL_NAME': 'qwen-4bit', 'MAX_NUM_SEQS': '4'}
        one = [{'model': 'qwen-4bit', 'available': False, 'reason': 'disabled'}]
        staged = self.deploy_web_action('stage', '', pod_env, one)[0]['env']
        self.assertEqual(staged['CHAT_WEB_SEARCH_TOOL_PARSER'], 'qwen3_xml')
        self.assertEqual(staged['CHAT_WEB_SEARCH_ENABLED'], 'false')
        ready = [{'model': 'qwen-4bit', 'available': True, 'reason': 'ready'}]
        enabled = self.deploy_web_action('enable-base', 'qwen-4bit', staged, ready)[0]['env']
        self.assertEqual(enabled['CHAT_WEB_SEARCH_VERIFIED_MODEL'], 'qwen-4bit')
        self.assertEqual(enabled['CHAT_WEB_SEARCH_ENABLED'], 'true')
        self.assertEqual(enabled['MAX_NUM_SEQS'], '4')
        self.assertEqual(enabled['MODEL_PROFILE'], '4bit')
        disabled = self.deploy_web_action('disable', '', enabled, one)[0]['env']
        self.assertEqual(disabled['CHAT_WEB_SEARCH_ENABLED'], 'false')

    def test_web_health_from_the_current_gateway_with_use_adapter_fields_is_accepted(self):
        one = [{'model': 'qwen-4bit', 'useAdapter': False, 'available': False, 'reason': 'disabled'}]
        self.assertEqual(len(self.deploy_web_action('stage', '', POD_ENV, one)), 1)

    def test_web_check_fails_and_rolls_back_unless_exactly_one_model_is_advertised(self):
        pod_env = {'MODEL_PROFILE': '4bit', 'SERVED_MODEL_NAME': 'qwen-4bit'}
        two = [{'model': 'qwen-4bit', 'available': False, 'reason': 'disabled'},
               {'model': 'qwen-4bit-base', 'available': False, 'reason': 'disabled'}]
        with self.assertRaises(RuntimeError):
            self.deploy_web_action('stage', '', pod_env, two)

    @patch.object(deploy, 'api')
    def test_enable_adapter_and_bf16_aliases_are_refused_before_any_pod_api(self, api):
        for action, alias in [('enable-adapter', 'qwen-4bit'), ('enable-adapter', 'qwen-bf16'),
                              ('enable-base', 'qwen-bf16-base'), ('enable-base', '')]:
            with self.subTest(action=action, alias=alias), self.assertRaises(ValueError), patch.dict(os.environ, {
                    **WEB_ENV, 'DEPLOY_WEB_SEARCH_ACTION': action, 'DEPLOY_WEB_SEARCH_VERIFIED_ALIAS': alias}, clear=True):
                deploy.main()
        api.assert_not_called()

    def deploy_with_live_check(self, environment, pod_env=None):
        """Run the deploy command against a fake Runpod API; return the PATCH body and checker argv."""
        result = self.deploy_against_fake_runpod(environment, pod_env)
        return result['patched'], result['checker']

    def deploy_against_fake_runpod(self, environment, pod_env=None):
        """Run the deploy command against a fake Runpod API and record what it touched."""
        current = {'image': PREVIOUS, 'status': 'RUNNING',
                   'env': {'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '1', **IMAGE_ON} if pod_env is None else pod_env}
        patched, paths, checker_env = {}, [], {}

        def api(method, path, body=None):
            paths.append(path)
            if method == 'PATCH':
                patched.update(body)
                return {}
            return {**current, **patched}

        def run(argv, **kwargs):
            checker_env.update(os.environ)

        with patch.dict(os.environ, environment, clear=True), patch.object(deploy, 'api', side_effect=api), \
                patch.object(deploy, 'check_transition'), patch.object(deploy, 'summary'), \
                patch.object(deploy.subprocess, 'run', side_effect=run) as runner:
            deploy.main()
        return {'patched': patched, 'paths': set(paths), 'checker': runner.call_args.args[0], 'checker_env': checker_env}

    def test_deploys_only_the_4bit_pod_and_checks_its_alias_whatever_else_is_configured(self):
        for extra in ({}, RETIRED, {**RETIRED, 'DEPLOY_MODEL_PROFILE': 'bf16'}):
            with self.subTest(extra=extra):
                result = self.deploy_against_fake_runpod({**ENV, **extra})
                self.assertEqual(result['paths'], {'/pods/int4pod'})
                checker = result['checker']
                self.assertNotIn('--profile', checker)
                self.assertEqual(checker[checker.index('--expected-model') + 1], 'qwen-4bit')
                self.assertEqual(result['checker_env']['RUNPOD_4BIT_CHAT_URL'], 'https://int4pod-8001.proxy.runpod.net')
                self.assertEqual(result['checker_env']['RUNPOD_4BIT_CHAT_TOKEN'], 'int4-token')

    def test_pod_with_or_without_model_profile_is_deployed_and_keeps_its_settings(self):
        for pod_env in ({'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '1', 'CHAT_ENABLED': 'true', **IMAGE_ON},
                        {'MAX_NUM_SEQS': '1', 'CHAT_ENABLED': 'true', **IMAGE_ON},
                        {'MODEL_PROFILE': 'bf16', 'MAX_NUM_SEQS': '1', 'CHAT_ENABLED': 'true', **IMAGE_ON}):
            with self.subTest(pod_env=pod_env):
                patched, _ = self.deploy_with_live_check(ENV, pod_env)
                self.assertEqual(patched, {'image': IMAGE}, 'An image-only deploy sends no settings')
                patched, _ = self.deploy_with_live_check({**ENV, 'DEPLOY_MAX_NUM_SEQS': '4'}, pod_env)
                self.assertEqual(patched['env'], {**pod_env, 'MAX_NUM_SEQS': '4'})

    def test_any_concurrency_from_two_to_eight_is_applied_and_verified_by_the_live_check(self):
        for sequences in ('2', '4', '5', '8'):
            with self.subTest(sequences=sequences):
                patched, checker = self.deploy_with_live_check({**ENV, 'DEPLOY_MAX_NUM_SEQS': sequences})
                self.assertEqual(patched['env'], {'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': sequences, **IMAGE_ON})
                self.assertEqual(checker[checker.index('--expected-concurrency') + 1], sequences)

    def test_deploy_turns_on_image_generation_and_tool_calling_for_the_4bit_pod(self):
        pod_env = {'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '2', 'CHAT_WEB_SEARCH_ENABLED': 'false'}
        patched, _ = self.deploy_with_live_check(ENV, pod_env)
        self.assertEqual(patched['env'], {**pod_env, 'CHAT_IMAGE_GENERATION_ENABLED': 'true',
                                          'CHAT_WEB_SEARCH_TOOL_PARSER': 'qwen3_xml'},
                         'Image generation needs the tool-call parser even with web search off')
        self.assertEqual(patched['image'], IMAGE)

    def test_settings_change_is_refused_when_runpod_hides_the_jupyter_password(self):
        # Runpod never reports JUPYTER_PASSWORD, and sending settings replaces all of them,
        # so a settings change would drop it and the launcher would refuse to start.
        pod_env = {'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '2', 'JUPYTER_ENABLED': 'true'}
        for extra in ({}, {'DEPLOY_MAX_NUM_SEQS': '4'}):
            with self.subTest(extra=extra), self.assertRaisesRegex(RuntimeError, 'JUPYTER_PASSWORD'):
                self.deploy_against_fake_runpod({**ENV, **extra}, pod_env)

    def test_settings_change_proceeds_when_jupyter_is_off_or_its_password_is_reported(self):
        for jupyter in ({'JUPYTER_ENABLED': 'false'}, {}, {'JUPYTER_ENABLED': 'true', 'JUPYTER_PASSWORD': 'fixture-secret'}):
            with self.subTest(jupyter=jupyter):
                pod_env = {'MODEL_PROFILE': '4bit', **jupyter}
                patched, _ = self.deploy_with_live_check(ENV, pod_env)
                self.assertEqual(patched['env'], {**pod_env, **IMAGE_ON})

    def test_image_only_deploy_never_needs_the_jupyter_password(self):
        pod_env = {'MODEL_PROFILE': '4bit', 'JUPYTER_ENABLED': 'true', **IMAGE_ON}
        patched, _ = self.deploy_with_live_check(ENV, pod_env)
        self.assertEqual(patched, {'image': IMAGE})

    def test_pod_with_image_generation_on_gets_an_image_only_deploy(self):
        pod_env = {'MODEL_PROFILE': '4bit', **IMAGE_ON}
        patched, _ = self.deploy_with_live_check(ENV, pod_env)
        self.assertEqual(patched, {'image': IMAGE})

    def test_web_actions_keep_image_generation_on(self):
        pod_env = {'MODEL_PROFILE': '4bit', 'SERVED_MODEL_NAME': 'qwen-4bit', **IMAGE_ON}
        one = [{'model': 'qwen-4bit', 'available': False, 'reason': 'disabled'}]
        for action in ('stage', 'disable'):
            with self.subTest(action=action):
                env = self.deploy_web_action(action, '', pod_env, one)[0]['env']
                self.assertEqual({key: env[key] for key in IMAGE_ON}, IMAGE_ON)

    def test_image_only_deploy_keeps_concurrency_and_skips_its_live_check(self):
        patched, checker = self.deploy_with_live_check(ENV)
        self.assertNotIn('env', patched)
        self.assertNotIn('--expected-concurrency', checker)

    @patch.dict(os.environ, {**ENV, 'DEPLOY_MAX_NUM_SEQS': '4'}, clear=True)
    @patch.object(deploy, 'summary')
    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api', return_value={'image': PREVIOUS, 'status': 'RUNNING', 'env': {
        'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '8', 'CHAT_MAX_CONCURRENT': '8',
        'CHAT_MAX_WAITING': '24', 'CHAT_RATE_LIMIT_PER_MINUTE': '80', **IMAGE_ON}})
    def test_new_concurrency_drops_old_gateway_slot_overrides_but_keeps_rate_limit(self, api, apply, summary):
        deploy.main()
        self.assertEqual(apply.call_args.kwargs['env'], {'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '4',
                                                         'CHAT_RATE_LIMIT_PER_MINUTE': '80', **IMAGE_ON})

    @patch.dict(os.environ, {**ENV, 'DEPLOY_MAX_NUM_SEQS': '2'}, clear=True)
    @patch.object(deploy, 'summary')
    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api', return_value={'image': PREVIOUS, 'status': 'RUNNING', 'env': {'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '1', 'CHAT_ENABLED': 'true', 'PRIVATE_VALUE': 'test-secret'}})
    def test_concurrency_failure_restores_image_and_full_environment(self, api, apply, summary):
        apply.side_effect = [RuntimeError('failed'), None]
        with self.assertRaises(RuntimeError):
            deploy.main()
        old = {'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '1', 'CHAT_ENABLED': 'true', 'PRIVATE_VALUE': 'test-secret'}
        self.assertEqual(apply.call_args_list[0].kwargs['env'], {**old, 'MAX_NUM_SEQS': '2', **IMAGE_ON})
        self.assertEqual(apply.call_args_list[1].kwargs['env'], old, 'Rollback also restores image generation off')
        self.assertEqual([c.args[1] for c in apply.call_args_list], [IMAGE, PREVIOUS])
        self.assertNotIn('test-secret', str(summary.call_args_list))

    @patch.object(deploy, 'api')
    def test_concurrency_outside_two_to_eight_is_rejected_before_api(self, api):
        for sequences in ('1', '9', '0', '08', ' 4', 'x'):
            with self.subTest(sequences=sequences), \
                    patch.dict(os.environ, {**ENV, 'DEPLOY_MAX_NUM_SEQS': sequences}, clear=True), \
                    self.assertRaises(ValueError):
                deploy.main()
        api.assert_not_called()

    @patch.dict(os.environ, {**ENV, 'DEPLOY_MAX_NUM_SEQS': '2'}, clear=True)
    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api', return_value={'image': PREVIOUS, 'status': 'RUNNING'})
    def test_missing_environment_is_rejected_without_mutation(self, api, apply):
        with self.assertRaises(RuntimeError):
            deploy.main()
        apply.assert_not_called()

    @patch.object(deploy.subprocess, 'run')
    @patch.object(deploy, 'check_transition')
    @patch.object(deploy, 'api')
    def test_image_and_environment_are_sent_in_one_update(self, api, transition, run):
        environment = {'MAX_NUM_SEQS': '2', 'CHAT_ENABLED': 'true'}
        api.side_effect = [{}, {'image': IMAGE, 'env': environment}]
        deploy.deploy_image('/pods/testpod', IMAGE, 'https://test.invalid', env=environment)
        self.assertEqual(api.call_args_list[0].args, ('PATCH', '/pods/testpod', {'image': IMAGE, 'env': environment}))
        transition.assert_called_once()
        run.assert_called_once()

    @patch.object(deploy.subprocess, 'run')
    @patch.object(deploy, 'check_transition')
    @patch.object(deploy, 'api')
    def test_runpod_omitting_empty_settings_still_matches_the_requested_environment(self, api, transition, run):
        environment = {'MAX_NUM_SEQS': '2', 'CHAT_WEB_SEARCH_VERIFIED_MODEL': ''}
        api.side_effect = [{}, {'image': IMAGE, 'env': {'MAX_NUM_SEQS': '2'}}]
        deploy.deploy_image('/pods/testpod', IMAGE, 'https://test.invalid', env=environment)
        run.assert_called_once()

    @patch.object(deploy.time, 'sleep')
    @patch.object(deploy.time, 'monotonic', side_effect=[0, 1, 500])
    @patch.object(deploy, 'check_transition')
    @patch.object(deploy, 'api')
    def test_environment_mismatch_names_the_differing_settings_without_values(self, api, transition, clock, sleep):
        environment = {'MAX_NUM_SEQS': '2', 'TAVILY_API_KEY': 'fixture-secret'}
        api.side_effect = [{}, {'image': IMAGE, 'env': {'MAX_NUM_SEQS': '3'}}]
        with self.assertRaises(RuntimeError) as raised:
            deploy.deploy_image('/pods/testpod', IMAGE, 'https://test.invalid', env=environment)
        message = str(raised.exception)
        self.assertIn('MAX_NUM_SEQS', message)
        self.assertIn('TAVILY_API_KEY', message)
        self.assertNotIn('fixture-secret', message)

    @patch.dict(os.environ, ENV, clear=True)
    @patch.object(deploy, 'summary')
    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api', return_value={'image': PREVIOUS, 'status': 'RUNNING', 'env': {'MODEL_PROFILE': '4bit'}})
    def test_failed_deploy_restores_previous_image(self, api, apply, summary):
        apply.side_effect = [RuntimeError('failed'), None]
        with self.assertRaises(RuntimeError):
            deploy.main()
        self.assertEqual([call.args[1] for call in apply.call_args_list], [IMAGE, PREVIOUS])
        self.assertIn('Rollback passed', summary.call_args.args[0])

    @patch.dict(os.environ, ENV, clear=True)
    @patch.object(deploy, 'summary')
    @patch.object(deploy, 'deploy_image', side_effect=RuntimeError('failed'))
    @patch.object(deploy, 'api', return_value={'image': PREVIOUS, 'status': 'RUNNING', 'env': {'MODEL_PROFILE': '4bit'}})
    def test_failed_rollback_is_reported(self, api, apply, summary):
        with self.assertRaises(RuntimeError):
            deploy.main()
        self.assertTrue(any('ROLLBACK FAILED' in c.args[0] for c in summary.call_args_list))

    @patch.dict(os.environ, {**ENV, 'DEPLOY_IMAGE': 'zihan000/qwen-inference:latest'}, clear=True)
    @patch.object(deploy, 'api')
    def test_mutable_requested_tag_is_rejected_before_api_call(self, api):
        with self.assertRaises(ValueError):
            deploy.main()
        api.assert_not_called()

    @patch.dict(os.environ, ENV, clear=True)
    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api', return_value={'image': PREVIOUS, 'status': 'EXITED'})
    def test_stopped_pod_is_not_updated(self, api, apply):
        with self.assertRaises(RuntimeError):
            deploy.main()
        apply.assert_not_called()

    @patch.object(deploy.subprocess, 'run')
    @patch.object(deploy, 'check_transition')
    @patch.object(deploy, 'api')
    def test_runpod_managed_ssh_key_is_left_out_of_the_comparison(self, api, transition, run):
        api.side_effect = [{}, {'image': IMAGE, 'env': {'MAX_NUM_SEQS': '2', 'PUBLIC_KEY': 'ssh-ed25519 other'}}]
        deploy.deploy_image('/pods/testpod', IMAGE, 'https://test.invalid',
                            env={'MAX_NUM_SEQS': '2', 'PUBLIC_KEY': 'ssh-ed25519 sent'})
        run.assert_called_once()


POD_A = {'image': PREVIOUS, 'status': 'RUNNING', 'env': {
    'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '6', 'TAVILY_API_KEY': 'fixture-provider-key',
    'JUPYTER_PASSWORD': 'source-secret', 'PUBLIC_KEY': 'ssh-ed25519 source'}}


@patch.dict(os.environ, {'RUNPOD_API_KEY': 'test-api'}, clear=True)
@patch.object(deploy, 'summary')
class PodCommandTests(unittest.TestCase):
    def setUp(self):
        network = patch.object(deploy, 'urlopen', side_effect=AssertionError('Unmocked network request'))
        network.start()
        self.addCleanup(network.stop)

    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api')
    def test_set_env_adds_settings_keeps_the_rest_and_checks_the_concurrency(self, api, apply, summary):
        api.return_value = POD_A
        deploy.cli(['set-env', 'podb', 'METRICS_ENABLED=true', 'METRICS_PORT=8889'])
        args, kwargs = apply.call_args
        self.assertEqual(args[:3], ('/pods/podb', PREVIOUS, 'https://podb-8001.proxy.runpod.net'))
        self.assertEqual(kwargs['env'], {'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '6',
                                         'TAVILY_API_KEY': 'fixture-provider-key',
                                         'JUPYTER_PASSWORD': 'source-secret',
                                         'METRICS_ENABLED': 'true', 'METRICS_PORT': '8889'})
        self.assertEqual(kwargs['concurrency'], 6)
        self.assertNotIn('fixture-provider-key', str(summary.call_args_list))

    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api')
    def test_set_env_accepts_a_pod_without_model_profile_and_does_not_add_one(self, api, apply, summary):
        api.return_value = {**POD_A, 'env': {'MAX_NUM_SEQS': '6'}}
        deploy.cli(['set-env', 'podb', 'METRICS_ENABLED=true'])
        self.assertEqual(apply.call_args.kwargs['env'], {'MAX_NUM_SEQS': '6', 'METRICS_ENABLED': 'true'})

    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api', return_value=POD_A)
    def test_set_env_refuses_bad_assignments_runpod_keys_and_the_removed_profile_option(self, api, apply, summary):
        for argv in (['podb', 'lower=x'], ['podb', 'NOEQUALS'], ['podb', 'PUBLIC_KEY=x'],
                     ['--profile', '4bit', 'podb', 'A=1']):
            with self.subTest(argv=argv), self.assertRaises((ValueError, RuntimeError, SystemExit)), \
                    redirect_stderr(io.StringIO()):
                deploy.cli(['set-env', *argv])
        apply.assert_not_called()

    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api')
    def test_set_env_and_copy_env_refuse_a_jupyter_pod_whose_password_runpod_hides(self, api, apply, summary):
        hidden = {'image': PREVIOUS, 'status': 'RUNNING', 'env': {'MODEL_PROFILE': '4bit', 'JUPYTER_ENABLED': 'true'}}
        source = {**POD_A, 'image': IMAGE, 'env': {**POD_A['env'], 'JUPYTER_ENABLED': 'true'}}
        api.side_effect = lambda method, path, body=None: source if path == '/pods/poda' else hidden
        for argv in (['set-env', 'podb', 'METRICS_ENABLED=true'], ['copy-env', 'poda', 'podb']):
            with self.subTest(argv=argv), self.assertRaisesRegex(RuntimeError, 'JUPYTER_PASSWORD'):
                deploy.cli(argv)
        apply.assert_not_called()

    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api', return_value={**POD_A, 'status': 'EXITED'})
    def test_set_env_refuses_a_stopped_pod(self, api, apply, summary):
        with self.assertRaises(RuntimeError):
            deploy.cli(['set-env', 'podb', 'A=1'])
        apply.assert_not_called()

    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api')
    def test_set_env_failure_restores_the_previous_settings(self, api, apply, summary):
        api.return_value = POD_A
        apply.side_effect = [RuntimeError('failed'), None]
        with self.assertRaises(RuntimeError):
            deploy.cli(['set-env', 'podb', 'METRICS_ENABLED=true'])
        restored = apply.call_args_list[1]
        self.assertEqual(restored.args[1], PREVIOUS)
        self.assertNotIn('PUBLIC_KEY', restored.kwargs['env'])
        self.assertEqual(restored.kwargs['env']['TAVILY_API_KEY'], 'fixture-provider-key')

    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api')
    def test_copy_env_copies_image_and_settings_but_keeps_the_targets_own(self, api, apply, summary):
        target = {'image': IMAGE, 'status': 'RUNNING',
                  'env': {'JUPYTER_PASSWORD': 'target-secret', 'PUBLIC_KEY': 'ssh-ed25519 target'}}
        api.side_effect = lambda method, path, body=None: POD_A if path == '/pods/poda' else target
        deploy.cli(['copy-env', 'poda', 'podb'])
        args, kwargs = apply.call_args
        self.assertEqual(args[:3], ('/pods/podb', PREVIOUS, 'https://podb-8001.proxy.runpod.net'))
        self.assertEqual(kwargs['env'], {'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '6',
                                         'TAVILY_API_KEY': 'fixture-provider-key',
                                         'JUPYTER_PASSWORD': 'target-secret'})
        self.assertNotIn('fixture-provider-key', str(summary.call_args_list))
        self.assertNotIn('target-secret', str(summary.call_args_list))

    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api')
    def test_copy_env_accepts_a_source_without_model_profile(self, api, apply, summary):
        source = {**POD_A, 'env': {'MAX_NUM_SEQS': '6'}}
        target = {'image': IMAGE, 'status': 'RUNNING', 'env': {}}
        api.side_effect = lambda method, path, body=None: source if path == '/pods/poda' else target
        deploy.cli(['copy-env', 'poda', 'podb'])
        self.assertEqual(apply.call_args.kwargs['env'], {'MAX_NUM_SEQS': '6'})

    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api')
    def test_copy_env_keeps_the_targets_4bit_rollback_profile_whatever_the_source_says(self, api, apply, summary):
        target = {'image': IMAGE, 'status': 'RUNNING', 'env': {'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '4'}}
        for source_env in ({'MAX_NUM_SEQS': '6'}, {'MODEL_PROFILE': 'bf16', 'MAX_NUM_SEQS': '6'}):
            with self.subTest(source_env=source_env):
                source = {**POD_A, 'env': source_env}
                api.side_effect = lambda method, path, body=None: source if path == '/pods/poda' else target
                deploy.cli(['copy-env', 'poda', 'podb'])
                self.assertEqual(apply.call_args.kwargs['env'], {'MODEL_PROFILE': '4bit', 'MAX_NUM_SEQS': '6'},
                                 'a pre-removal image rolled back onto the target must still start the 4-bit model')

    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api', return_value=POD_A)
    def test_copy_env_refuses_one_pod_and_the_removed_profile_option(self, api, apply, summary):
        for argv in (['poda', 'poda'], ['--profile', '4bit', 'poda', 'podb']):
            with self.subTest(argv=argv), self.assertRaises((ValueError, RuntimeError, SystemExit)), \
                    redirect_stderr(io.StringIO()):
                deploy.cli(['copy-env', *argv])
        apply.assert_not_called()

    @patch.object(deploy.time, 'sleep')
    @patch.object(deploy, 'api')
    def test_stop_requests_the_stop_action_and_waits_for_exited(self, api, sleep, summary):
        api.side_effect = [{'status': 'RUNNING'}, {}, {'status': 'RUNNING'}, {'status': 'EXITED'}]
        deploy.cli(['stop', 'poda'])
        self.assertEqual(api.call_args_list[1].args, ('POST', '/pods/poda/action', {'action': 'stop'}))
        self.assertEqual(api.call_count, 4)

    @patch.object(deploy, 'api', return_value={'status': 'EXITED'})
    def test_stop_leaves_a_stopped_pod_alone(self, api, summary):
        deploy.cli(['stop', 'poda'])
        api.assert_called_once_with('GET', '/pods/poda')

    @patch.object(deploy, 'api')
    def test_invalid_pod_ids_fail_before_any_pod_api(self, api, summary):
        for argv in (['stop', '../x'], ['set-env', 'a/b', 'A=1'], ['copy-env', 'ok', 'bad id']):
            with self.subTest(argv=argv), self.assertRaises(ValueError):
                deploy.cli(argv)
        api.assert_not_called()


class LegacyEntryTests(unittest.TestCase):
    @patch.object(deploy, 'main')
    def test_no_arguments_still_runs_the_workflow_deploy(self, main):
        deploy.cli([])
        main.assert_called_once_with()


class DeploymentTargetTests(unittest.TestCase):
    def setUp(self):
        network = patch.object(deploy, 'urlopen', side_effect=AssertionError('Unmocked network request'))
        network.start()
        self.addCleanup(network.stop)

    def test_target_never_borrows_the_bf16_or_generic_connection(self):
        for values in (RETIRED, {**RETIRED, 'RUNPOD_4BIT_POD_ID': 'int4pod'},
                       {**RETIRED, 'RUNPOD_4BIT_CHAT_TOKEN': 'int4-only'}):
            with self.subTest(values=values), self.assertRaises(ValueError):
                deploy.deployment_target(values)
        values = {**RETIRED, 'RUNPOD_4BIT_POD_ID': 'int4pod', 'RUNPOD_4BIT_CHAT_TOKEN': 'int4-only'}
        self.assertEqual(deploy.deployment_target(values), ('int4pod', 'int4-only'))

    def test_a_bf16_pod_id_equal_to_the_4bit_one_is_no_longer_compared(self):
        values = {'RUNPOD_BF16_POD_ID': 'samepod', 'RUNPOD_4BIT_POD_ID': 'samepod', 'RUNPOD_4BIT_CHAT_TOKEN': 'int4-only'}
        self.assertEqual(deploy.deployment_target(values), ('samepod', 'int4-only'))

    @patch.dict(os.environ, {**ENV, 'DEPLOY_FIRST_OFFICIAL_RELEASE': 'true'}, clear=True)
    @patch.object(deploy, 'summary')
    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api', return_value={'image': IMAGE, 'status': 'RUNNING', 'env': {'MODEL_PROFILE': '4bit'}})
    def test_first_release_can_retry_the_same_configured_digest(self, api, apply, summary):
        deploy.main()
        apply.assert_called_once()
        self.assertEqual(apply.call_args.args[0], '/pods/int4pod')
        self.assertIn('First official 4-bit release passed', str(summary.call_args))

    @patch.dict(os.environ, {**ENV, 'DEPLOY_FIRST_OFFICIAL_RELEASE': 'true'}, clear=True)
    @patch.object(deploy, 'summary')
    @patch.object(deploy, 'deploy_image', side_effect=RuntimeError('failure'))
    @patch.object(deploy, 'api', return_value={'image': 'runpod/pytorch:old', 'status': 'RUNNING', 'env': {'MODEL_PROFILE': '4bit'}})
    def test_first_release_failure_does_not_claim_an_official_rollback(self, api, apply, summary):
        with self.assertRaises(RuntimeError):
            deploy.main()
        apply.assert_called_once()
        self.assertIn('no previous official 4-bit release exists', str(summary.call_args))

    @patch.dict(os.environ, {}, clear=True)
    @patch.object(deploy.subprocess, 'run')
    @patch.object(deploy, 'check_transition')
    @patch.object(deploy, 'api', side_effect=[{}, {'image': IMAGE}])
    def test_verification_uses_the_4bit_alias_and_long_startup_budget(self, api, transition, run):
        deploy.deploy_image('/pods/int4pod', IMAGE, 'https://int4.invalid')
        args = run.call_args.args[0]
        self.assertNotIn('--profile', args)
        self.assertEqual(args[args.index('--expected-model') + 1], 'qwen-4bit')
        self.assertGreaterEqual(int(args[args.index('--wait') + 1]), 3600)
        self.assertGreater(int(args[args.index('--read-timeout') + 1]), 74)

    @patch.dict(os.environ, ENV, clear=True)
    @patch.object(deploy, 'summary')
    @patch.object(deploy, 'deploy_image')
    @patch.object(deploy, 'api', return_value={'image': PREVIOUS, 'status': 'RUNNING', 'env': {'MODEL_PROFILE': '4bit'}})
    def test_later_failure_uses_the_same_official_image_rollback(self, api, apply, summary):
        apply.side_effect = [RuntimeError('failed'), None]
        with self.assertRaises(RuntimeError):
            deploy.main()
        self.assertEqual(apply.call_count, 2)
        self.assertEqual(apply.call_args_list[1].args[1], PREVIOUS)
        self.assertIn('Rollback passed', str(summary.call_args_list))


if __name__ == '__main__':
    unittest.main()
