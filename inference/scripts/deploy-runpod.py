"""Update one Runpod image and restore the previous image if verification fails.

With no arguments this is the deploy workflow's step. The set-env, copy-env and stop
subcommands manage one Pod by hand; see --help.
"""
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

IMAGE = re.compile(r'zihan000/qwen-inference@sha256:[0-9a-f]{64}\Z')
POD = re.compile(r'[A-Za-z0-9_-]+\Z')
SCRIPT = Path(__file__).with_name('check-chat-deployment.py')
CONCURRENCIES = tuple(str(n) for n in range(2, 9))
# Settings Runpod writes itself: never sent, copied or compared.
RUNPOD_MANAGED = frozenset({'PUBLIC_KEY'})
# Settings that belong to one Pod: a copy keeps the target's own.
POD_OWNED = RUNPOD_MANAGED | {'JUPYTER_PASSWORD'}
ROLLBACK_PROFILE = ('MODEL_PROFILE', '4bit')
SETTING = re.compile(r'[A-Z][A-Z0-9_]*\Z')
# Runpod REST API v2; v1 (rest.runpod.io) was retired in November 2026.
API_BASE = 'https://api.runpod.io/v2'


SETTINGS_PREFIX = 'RUNPOD_4BIT'
CHAT_TOKEN = SETTINGS_PREFIX + '_CHAT_TOKEN'
CHAT_URL = SETTINGS_PREFIX + '_CHAT_URL'
ALIAS = 'qwen-4bit'
LABEL = '4-bit'
WEB_ACTIONS = ('keep', 'stage', 'enable-base', 'disable')
IMAGE_GENERATION = {'CHAT_IMAGE_GENERATION_ENABLED': 'true', 'CHAT_WEB_SEARCH_TOOL_PARSER': 'qwen3_xml'}


def api(method, path, body=None):
    request = Request(API_BASE + path,
                      data=json.dumps(body).encode() if body is not None else None,
                      headers={'Authorization': 'Bearer ' + os.environ['RUNPOD_API_KEY'],
                               'User-Agent': 'llm-inference-deployer/1.0',
                               'Content-Type': 'application/json'}, method=method)
    try:
        with urlopen(request, timeout=30) as response:
            data = response.read()
            return json.loads(data) if data else {}
    except HTTPError as error:
        raise RuntimeError(f'Runpod API {method} failed: HTTP {error.code}') from None
    except URLError:
        raise RuntimeError(f'Runpod API {method} connection failed') from None


def require_jupyter_password(env):
    """Refuse a settings change that would drop the Pod's Jupyter password.

    Runpod never reports JUPYTER_PASSWORD, and sending settings replaces all of them, so
    the change would leave JUPYTER_ENABLED=true without a password and the launcher
    would refuse to start.
    """
    if (env.get('JUPYTER_ENABLED') in ('true', '1')
            and not env.get('JUPYTER_PASSWORD') and not env.get('JUPYTER_TOKEN')):
        raise RuntimeError('Runpod does not report this Pod\'s JUPYTER_PASSWORD, so changing its settings '
                           'would remove it and the Pod would not start. Change the settings in the Runpod '
                           'console, or set JUPYTER_ENABLED=false there first.')


def summary(message):
    print(message, flush=True)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as output:
            output.write(message + '\n\n')


def check_transition(base, timeout=180):
    """Require an observed interruption so old-container readiness cannot pass."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urlopen(Request(base + '/health'), timeout=5) as response:
                status = response.status
        except HTTPError as error:
            status = error.code
        except (URLError, TimeoutError, OSError):
            return
        if status != 401:
            return
        time.sleep(2)
    raise RuntimeError('Did not observe service interruption; cannot verify new container is serving')


def deploy_image(path, image, base, env=None, concurrency=None):
    # Runpod's update operation resets the Pod; do not separately restart it.
    update = {'image': image}
    if env is not None:
        update['env'] = env
    api('PATCH', path, update)
    check_transition(base)
    # Runpod v2 reports env without settings whose value is empty; an empty setting and a
    # missing one mean the same thing to the launcher, so compare without them. Runpod also
    # rewrites the settings it manages, so those are not compared either.
    present = lambda settings: {key: value for key, value in (settings or {}).items()
                                if value != '' and key not in RUNPOD_MANAGED}
    deadline = time.monotonic() + 180
    differing = []
    while time.monotonic() < deadline:
        reported = api('GET', path)
        differing = [] if env is None else sorted(
            key for key in present(env).keys() | present(reported.get('env')).keys()
            if present(env).get(key) != present(reported.get('env')).get(key))
        if reported.get('image') == image and not differing:
            break
        time.sleep(3)
    else:
        image_note = '' if reported.get('image') == image else 'image; '
        raise RuntimeError(f'Runpod did not report the requested {image_note}settings differ: '
                           + (', '.join(differing) or 'none'))
    wait = 3600
    checker = [sys.executable, str(SCRIPT), '--wait', str(wait),
               '--expected-model', ALIAS, '--read-timeout', '180']
    if concurrency is not None:
        checker += ['--expected-concurrency', str(concurrency)]
    subprocess.run(checker, check=True, timeout=wait + 900)


def deployment_target(env):
    pod = env.get(SETTINGS_PREFIX + '_POD_ID', '')
    token = env.get(CHAT_TOKEN, '')
    if not pod or not token:
        raise ValueError(f'Configure {SETTINGS_PREFIX}_POD_ID and {CHAT_TOKEN} for this environment')
    return pod, token


def web_environment(current, action, verified_alias, key):
    """Only these named operations may change the server-owned web settings."""
    target = dict(current)
    if current.get('SERVED_MODEL_NAME', ALIAS) != ALIAS:
        raise ValueError(f'Web configuration requires the {ALIAS} alias')
    if current.get('CHAT_GATEWAY_IMPLEMENTATION', 'go') != 'go':
        raise ValueError('Web configuration requires the Go gateway')
    if action == 'disable':
        target.update(CHAT_WEB_SEARCH_ENABLED='false', CHAT_WEB_SEARCH_MODEL_VERIFIED='false', CHAT_WEB_SEARCH_VERIFIED_MODEL='')
        return target
    if not key or len(key) > 512 or any(char.isspace() for char in key):
        raise ValueError('Configure the server-only Tavily production environment secret')
    target.update(TAVILY_API_KEY=key, CHAT_WEB_SEARCH_TOOL_PARSER='qwen3_xml')
    if action == 'stage':
        if verified_alias:
            raise ValueError('Parser staging must not assert a verified alias')
        target.update(CHAT_WEB_SEARCH_ENABLED='false', CHAT_WEB_SEARCH_MODEL_VERIFIED='false', CHAT_WEB_SEARCH_VERIFIED_MODEL='')
    elif action == 'enable-base':
        if verified_alias != ALIAS:
            raise ValueError('Enable requires the exact independently verified alias')
        if current.get('CHAT_WEB_SEARCH_TOOL_PARSER') != 'qwen3_xml' or not current.get('TAVILY_API_KEY'):
            raise ValueError('Stage the private parser and provider key before enabling web search')
        target.update(CHAT_WEB_SEARCH_ENABLED='true', CHAT_WEB_SEARCH_MODEL_VERIFIED='true', CHAT_WEB_SEARCH_VERIFIED_MODEL=ALIAS)
    else:
        raise ValueError('Invalid web configuration action')
    return target


def check_web_capability(base, action, environment):
    request = Request(base + '/health', headers={'Authorization': 'Bearer ' + os.environ[CHAT_TOKEN], 'User-Agent': 'qwen-web-deployment-check/1.0'})
    with urlopen(request, timeout=15) as response:
        health = json.load(response)
    web = health.get('webSearch', {})
    models = web.get('models', [])
    if health.get('webSearchVersion') != 1 or len(models) != 1:
        raise RuntimeError('Versioned single-model web capability unavailable')
    if action in ('stage', 'disable'):
        if web.get('reason') != 'disabled' or any(model.get('available') for model in models):
            raise RuntimeError('Staged or disabled gateway advertised web search readiness')
    else:
        alias = environment['CHAT_WEB_SEARCH_VERIFIED_MODEL']
        if not any(model.get('model') == alias and model.get('available') and model.get('reason') == 'ready' for model in models):
            raise RuntimeError('Verified alias did not advertise web search readiness')
        if any(model.get('available') for model in models if model.get('model') != alias):
            raise RuntimeError('Unverified alias advertised web search readiness')


def main():
    pod, chat_token = deployment_target(os.environ)
    image = os.environ['DEPLOY_IMAGE']
    web_action = os.environ.get('DEPLOY_WEB_SEARCH_ACTION', 'keep')
    verified_alias = os.environ.get('DEPLOY_WEB_SEARCH_VERIFIED_ALIAS', '')
    if web_action not in WEB_ACTIONS:
        raise ValueError('Invalid web action')
    if web_action == 'keep' and verified_alias:
        raise ValueError('Unchanged web settings must not assert a verified alias')
    if web_action == 'enable-base' and verified_alias != ALIAS:
        raise ValueError(f'enable-base requires the exact independently verified alias {ALIAS}')
    os.environ[CHAT_TOKEN] = chat_token
    if not POD.fullmatch(pod) or not IMAGE.fullmatch(image):
        raise ValueError('Invalid Pod ID or image digest')
    first = os.environ.get('DEPLOY_FIRST_OFFICIAL_RELEASE', 'false')
    if first not in ('true', 'false'):
        raise ValueError('Invalid first-release setting')
    first_release = first == 'true'
    sequences = os.environ.get('DEPLOY_MAX_NUM_SEQS', '')
    if sequences not in ('',) + CONCURRENCIES:
        raise ValueError('DEPLOY_MAX_NUM_SEQS must be empty or an integer from 2 through 8')
    if not os.environ.get('RUNPOD_API_KEY'):
        raise ValueError('Missing RUNPOD_API_KEY')
    base = f'https://{pod}-8001.proxy.runpod.net'
    os.environ[CHAT_URL] = base
    path = '/pods/' + pod
    current = api('GET', path)
    previous = current.get('image')
    if not isinstance(previous, str) or not re.fullmatch(r'[A-Za-z0-9_./:@-]+', previous):
        raise RuntimeError('Cannot safely determine the previous image')
    if current.get('status') != 'RUNNING':
        raise RuntimeError('Pod must be running before deployment')
    if not first_release and not IMAGE.fullmatch(previous):
        raise RuntimeError(f'No previous official {LABEL} image; use first official release mode')
    current_env = current.get('env')
    image_generation_off = not isinstance(current_env, dict) or any(
        current_env.get(key) != value for key, value in IMAGE_GENERATION.items())
    changes_env = bool(sequences or web_action != 'keep' or image_generation_off)
    previous_env = current.get('env') if changes_env else None
    if changes_env and (not isinstance(previous_env, dict) or not all(isinstance(key, str) and isinstance(value, str) for key, value in previous_env.items())):
        raise RuntimeError('Cannot safely preserve the current Pod environment')
    target_env = dict(previous_env) if changes_env else None
    if sequences:
        # Gateway slots then follow the engine: N active and 3N waiting.
        target_env['MAX_NUM_SEQS'] = sequences
        for key in ('CHAT_MAX_CONCURRENT', 'CHAT_MAX_WAITING'):
            target_env.pop(key, None)
    if web_action != 'keep':
        target_env = web_environment(target_env, web_action, verified_alias, os.environ.get('TAVILY_API_KEY', ''))
    if changes_env:
        require_jupyter_password(previous_env)
        target_env.update(IMAGE_GENERATION)
    if image == previous and target_env == previous_env and not first_release:
        raise RuntimeError('Requested image is already configured')
    summary(f'Pod: `{pod}`; previous image: `{previous}`; requested image: `{image}`; commit: `{os.environ.get("GITHUB_SHA", "local")}`')
    # A timeout during PATCH can leave its outcome unknown, so attempt rollback
    # even if the API did not acknowledge the update.
    try:
        if changes_env:
            summary('Applying allowlisted deployment settings; preserving other environment variables. No credential values are recorded.')
            deploy_image(path, image, base, env=target_env, concurrency=int(sequences) if sequences else None)
        else:
            deploy_image(path, image, base)
        if web_action != 'keep':
            check_web_capability(base, web_action, target_env)
            summary(f'Web configuration action `{web_action}` passed its capability checks.')
    except Exception as failure:
        if first_release:
            summary(f'First official {LABEL} deployment failed; no previous official {LABEL} release exists. Diagnose the migration and retry in first-release mode; no automatic legacy rollback was attempted.')
            raise RuntimeError(f'First official {LABEL} deployment failed') from failure
        summary(f'Deployment failed ({type(failure).__name__}); attempting to restore previous image.')
        try:
            if changes_env:
                deploy_image(path, previous, base, env=previous_env)
            else:
                deploy_image(path, previous, base)
            summary('Rollback passed the live chat checks.')
        except Exception as rollback:
            summary(f'ROLLBACK FAILED ({type(rollback).__name__}): inspect the Pod immediately. Previous image: `{previous}`')
        raise RuntimeError('Deployment failed; inspect workflow logs and rollback status') from failure
    summary(f'First official {LABEL} release passed the live chat checks.' if first_release else 'Deployment passed the live chat checks.')


def require_pod(pod):
    if not POD.fullmatch(pod):
        raise ValueError('Invalid Pod ID')
    return pod


def load_api_key():
    """Use RUNPOD_API_KEY from the environment, else from the repo's git-ignored .env."""
    if not os.environ.get('RUNPOD_API_KEY'):
        dotenv = Path(__file__).resolve().parent.parent / '.env'
        if dotenv.exists():
            for line in dotenv.read_text(encoding='utf-8').splitlines():
                key, _, value = line.partition('=')
                if key.strip() == 'RUNPOD_API_KEY' and value.strip():
                    os.environ['RUNPOD_API_KEY'] = value.strip().strip('"\'')
    if not os.environ.get('RUNPOD_API_KEY'):
        raise ValueError('Set RUNPOD_API_KEY or add it to the repo .env')


def pod_state(pod):
    state = api('GET', '/pods/' + pod)
    env = state.get('env') or {}
    if not isinstance(env, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in env.items()):
        raise RuntimeError(f'Cannot safely read the settings of Pod {pod}')
    return state.get('image'), state.get('status'), env


def sendable(env):
    return {key: value for key, value in env.items() if key not in RUNPOD_MANAGED}


def apply_settings(pod, image, env, previous_image, previous_env):
    """Apply an image and full settings, run the live chat check, and restore the previous ones on failure."""
    base = f'https://{pod}-8001.proxy.runpod.net'
    os.environ[CHAT_URL] = base
    path = '/pods/' + pod
    require_jupyter_password(env)
    sequences = env.get('MAX_NUM_SEQS')
    concurrency = int(sequences) if sequences in CONCURRENCIES else None
    try:
        deploy_image(path, image, base, env=sendable(env), concurrency=concurrency)
    except Exception as failure:
        summary(f'Update of `{pod}` failed ({type(failure).__name__}); restoring its previous image and settings.')
        try:
            deploy_image(path, previous_image, base, env=sendable(previous_env))
            summary('Restore passed the live chat checks.')
        except Exception as restore:
            summary(f'RESTORE FAILED ({type(restore).__name__}): inspect Pod `{pod}` immediately.')
        raise RuntimeError(f'Update of {pod} failed; see the log for the restore status') from failure
    summary(f'Pod `{pod}` passed the live chat checks.')


def set_env(pod, assignments):
    """Change named settings on a running Pod and keep every other one."""
    changes = {}
    for assignment in assignments:
        key, sep, value = assignment.partition('=')
        if not sep or not SETTING.fullmatch(key):
            raise ValueError('Each setting must be KEY=VALUE with an upper-case KEY')
        if key in RUNPOD_MANAGED:
            raise ValueError(f'{key} is managed by Runpod')
        changes[key] = value
    image, status, env = pod_state(pod)
    if status != 'RUNNING':
        raise RuntimeError(f'Pod {pod} must be running')
    changed = sorted(key for key, value in changes.items() if env.get(key) != value)
    if not changed:
        summary(f'Pod `{pod}` already has these settings; nothing changed.')
        return
    summary(f'Changing on `{pod}`: {", ".join(changed)}. Other settings and the image are kept; no values are recorded.')
    apply_settings(pod, image, {**env, **changes}, image, env)


def copy_env(source, target):
    """Give a running target Pod the source Pod's image and settings, keeping the target's own settings."""
    if source == target:
        raise ValueError('The source and target Pods must differ')
    image, _, source_env = pod_state(source)
    if not isinstance(image, str) or not IMAGE.fullmatch(image):
        raise RuntimeError(f'Source Pod {source} does not run an official image')
    target_image, status, target_env = pod_state(target)
    if status != 'RUNNING':
        raise RuntimeError(f'Target Pod {target} must be running')
    env = {key: value for key, value in source_env.items() if key not in POD_OWNED}
    env.update({key: value for key, value in target_env.items() if key in POD_OWNED})
    key, value = ROLLBACK_PROFILE
    if target_env.get(key) == value:
        env[key] = value
    summary(f'Copying the image and {len(env)} settings from `{source}` to `{target}`; '
            'the target keeps its own Jupyter password and SSH key. No values are recorded.')
    apply_settings(target, image, env, target_image, target_env)


def stop(pod, timeout=300):
    """Stop a Pod (never terminate it) and wait until Runpod reports it exited."""
    _, status, _ = pod_state(pod)
    if status == 'EXITED':
        summary(f'Pod `{pod}` is already stopped.')
        return
    api('POST', f'/pods/{pod}/action', {'action': 'stop'})
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        _, status, _ = pod_state(pod)
        if status == 'EXITED':
            summary(f'Pod `{pod}` is stopped; its volume is kept.')
            return
        time.sleep(5)
    raise RuntimeError(f'Pod {pod} did not report EXITED within {timeout} seconds')


def cli(argv):
    """No arguments: the workflow deploy, configured by environment. Otherwise one Pod command."""
    if not argv:
        main()
        return
    import argparse
    parser = argparse.ArgumentParser(description='Runpod Pod commands. Pod settings values are never printed.')
    commands = parser.add_subparsers(dest='command', required=True)
    command = commands.add_parser('set-env', help='change named settings on a running Pod, then run the live chat check')
    command.add_argument('pod')
    command.add_argument('settings', nargs='+', metavar='KEY=VALUE')
    command = commands.add_parser('copy-env', help="copy one Pod's image and settings to another running Pod, then run the live chat check")
    command.add_argument('source')
    command.add_argument('target')
    command = commands.add_parser('stop', help='stop a Pod and wait until it has exited')
    command.add_argument('pod')
    args = parser.parse_args(argv)
    for pod in (getattr(args, name) for name in ('pod', 'source', 'target') if hasattr(args, name)):
        require_pod(pod)
    load_api_key()
    if args.command == 'set-env':
        set_env(args.pod, args.settings)
    elif args.command == 'copy-env':
        copy_env(args.source, args.target)
    else:
        stop(args.pod)


if __name__ == '__main__':
    cli(sys.argv[1:])
