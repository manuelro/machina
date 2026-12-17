"""One local CLI call; orchestration and accounting policy belong to TypeScript.

Command and event handling adapted from resume-tool/ui/authoring_execution.py.
"""
from __future__ import annotations
import json
import math
import re
import shutil
import subprocess
import time
from pathlib import Path
from jsonschema import Draft202012Validator
from .contracts import validate_schema, provider_error
from .process import ProcessControl, ExecutionStopped, run_process
from .usage import UsageAccumulator

VERSION = 1


class RuntimeFailure(ValueError):
    """A safe, actionable diagnosis derived from known runtime error shapes."""
    def __init__(self, kind, message):
        self.kind = kind
        super().__init__(message)


REQUEST_SCHEMA = {
    'type': 'object', 'additionalProperties': False,
    'required': ['version', 'runtime', 'role', 'prompt', 'schema', 'workspace', 'artifacts', 'timeout_seconds'],
    'properties': {
        'version': {'const': VERSION}, 'runtime': {'enum': ['claude', 'codex']},
        'role': {'enum': ['specifier', 'builder']}, 'prompt': {'type': 'string', 'minLength': 1},
        'schema': {'type': 'object'}, 'workspace': {'type': 'string', 'minLength': 1},
        'artifacts': {'type': 'string', 'minLength': 1},
        'timeout_seconds': {'type': 'number', 'exclusiveMinimum': 0, 'maximum': 600},
        'max_cost_usd': {'type': 'number', 'exclusiveMinimum': 0, 'maximum': 5},
    },
}


def validate_request(request):
    Draft202012Validator(REQUEST_SCHEMA).validate(request)
    if not math.isfinite(request['timeout_seconds']):
        raise ValueError('Timeout must be finite')
    if 'max_cost_usd' in request and not math.isfinite(request['max_cost_usd']):
        raise ValueError('Cost allowance must be finite')
    validate_schema(request['schema'], request['runtime'])
    work = Path(request['workspace'])
    artifacts = Path(request['artifacts'])
    if not work.is_absolute() or not artifacts.is_absolute() or not work.is_dir():
        raise ValueError('Existing absolute workspace and absolute artifact paths are required')
    work, artifacts = work.resolve(), artifacts.resolve()
    if artifacts == work or work in artifacts.parents or artifacts in work.parents:
        raise ValueError('Artifacts and workspace must be separate, non-nested directories')


def build_command(request, directory):
    """Role sandbox/tool controls plus post-call activity validation, as in resume-tool."""
    schema = json.dumps(request['schema'], separators=(',', ':'))
    if request['runtime'] == 'claude':
        tools = '' if request['role'] == 'specifier' else 'Read,Write,Edit,Glob,Grep,Bash'
        cmd = ['claude', '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
               '-p', '--output-format', 'stream-json', '--verbose', '--tools', tools,
               '--json-schema', schema, '--no-session-persistence', '--prompt-suggestions', 'false',
               '--permission-mode', 'dontAsk']
        if tools:
            cmd += ['--allowedTools', tools]
        if 'max_cost_usd' in request:
            cmd += ['--max-budget-usd', str(request['max_cost_usd'])]
        return cmd
    # Auth still uses the existing CODEX_HOME. Read-only is not a tool-free runtime:
    # instructions and parse_events reject forbidden Specifier activity after exit.
    cmd = ['codex', '--no-daemon', '-a', 'never', 'exec', '--json', '--skip-git-repo-check', '--ephemeral',
            '--ignore-user-config', '--ignore-rules', '--strict-config', '--disable', 'hooks', '--disable', 'plugins',
            '--disable', 'apps', '-s', 'read-only' if request['role'] == 'specifier' else 'workspace-write',
            '-C', request['workspace'], '--output-schema', str(directory/'schema.json'),
            '-o', str(directory/'answer.json'), '--disable', 'multi_agent_v2',
            '-c', 'agents.enabled=false', '-c', 'tools.update_plan.enabled=false',
            '-c', 'tools.experimental_request_user_input.enabled=false',
            '-c', 'project_doc_max_bytes=0', '-c', 'web_search="disabled"']
    if request['role'] == 'specifier':
        cmd += ['--disable', 'shell_tool']
    else:
        cmd += ['-c', 'sandbox_workspace_write.network_access=true']
    return cmd + ['-']


def probe(runtime):
    """Local help/auth queries only. Never read credentials or return account details."""
    executable = shutil.which(runtime)
    result = {'runtime': runtime, 'executable': executable, 'version_string': None,
              'authenticated': False, 'blockers': [], 'live_call_verified': False}
    if not executable:
        result['blockers'] = [f'{runtime} is not on PATH']
        return result
    try:
        def command(args):
            return subprocess.run([executable, *args], capture_output=True, text=True, timeout=5)
        version = command(['--version'])
        if version.returncode:
            raise ValueError('Version query failed')
        result['version_string'] = version.stdout.strip()[:200]
        auth = command(['auth', 'status'] if runtime == 'claude' else ['login', 'status'])
        if runtime == 'claude':
            account = json.loads(auth.stdout)
            result['authenticated'] = (auth.returncode == 0 and account.get('loggedIn') is True
                                       and account.get('authMethod') == 'claude.ai')
            help_text = command(['--help']).stdout
            required = ['--safe-mode', '--strict-mcp-config', '--tools', '--json-schema',
                        '--no-session-persistence', '--permission-mode', 'dontAsk', '--allowedTools', '--max-budget-usd']
            if any(flag not in help_text for flag in required):
                result['blockers'].append('Required Claude runtime flags are not documented by installed CLI')
        else:
            # Exit status alone is insufficient: require the CLI's explicit positive status.
            result['authenticated'] = auth.returncode == 0 and 'Logged in using ChatGPT' in auth.stdout + auth.stderr
            help_text = command(['exec', '--help']).stdout
            required = ['--json', '--ephemeral', '--ignore-user-config', '--ignore-rules',
                        '--strict-config', '--disable', '--sandbox', '--output-schema', '--output-last-message']
            if any(flag not in help_text for flag in required):
                result['blockers'].append('Required Codex runtime flags are not documented by installed CLI')
            features = command(['features', 'list']).stdout
            if any(not any(line.split() and line.split()[0] == name for line in features.splitlines())
                   for name in ['hooks', 'plugins', 'apps', 'shell_tool', 'multi_agent_v2']):
                result['blockers'].append('Required Codex feature controls are not available in installed CLI')
            if '--no-daemon' not in command(['--help']).stdout:
                result['blockers'].append('Codex needs the supported no-daemon process-ownership option')
        if not result['authenticated']:
            result['blockers'].append(f'An existing account login is required. Run {"claude auth login" if runtime == "claude" else "codex login"} locally; API-key authentication is not selected automatically.')
    except (OSError, ValueError, subprocess.TimeoutExpired):
        result['blockers'].append('Local runtime readiness query failed')
    return result


def parse_events(runtime, role, events, directory):
    """Require explicit final success; a zero process exit is insufficient."""
    if not events or any(not isinstance(e, dict) for e in events):
        raise RuntimeFailure('runtime_protocol', 'Missing or malformed runtime event stream')
    errors = [provider_error(e) for e in events]
    if any(errors) or any(e.get('type') in {'error', 'turn.failed'} for e in events):
        raise RuntimeFailure('runtime_protocol', 'Runtime reported an error; see raw artifacts')
    final_type = 'result' if runtime == 'claude' else 'turn.completed'
    if events[-1].get('type') != final_type or sum(e.get('type') == final_type for e in events) != 1:
        raise RuntimeFailure('runtime_protocol', 'Expected exactly one final success terminator')
    if runtime == 'claude':
        result = events[-1]
        if (result.get('is_error') is not False or result.get('subtype') != 'success'
                or type(result.get('num_turns')) is not int or result['num_turns'] < 1):
            raise RuntimeFailure('runtime_protocol', 'Runtime result is not successful')
        tools = {b.get('name') for e in events if e.get('type') == 'assistant'
                 for b in (e.get('message') or {}).get('content', [])
                 if isinstance(b, dict) and b.get('type') == 'tool_use'}
        allowed = {'StructuredOutput'}
        if role == 'builder':
            allowed |= {'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'}
        if tools - allowed or any(e.get('parent_tool_use_id') for e in events):
            raise RuntimeFailure('runtime_protocol', 'Unexpected tools or delegation')
        payload = result.get('structured_output')
        if payload is None:
            payload = json.loads(result.get('result', ''))
        return payload
    if sum(e.get('type') == 'turn.started' for e in events) > 1:
        raise RuntimeFailure('runtime_protocol', 'Unexpected extra runtime turns')
    known_events = {'thread.started', 'turn.started', 'turn.completed', 'item.started', 'item.updated', 'item.completed'}
    if any(e.get('type') not in known_events for e in events):
        raise RuntimeFailure('runtime_protocol', 'Unexpected runtime event or delegation')
    allowed = {'reasoning', 'agent_message'}
    if role == 'builder':
        allowed |= {'command_execution', 'file_change'}
    if role == 'builder':
        allowed.add('tool_call')
    # New Codex streams wrap shell execution in a tool_call item. Only the
    # observed exec wrapper is supported; other tools/delegation remain rejected.
    if any((e.get('item') or {}).get('type') == 'tool_call'
           and (role != 'builder' or e['item'].get('tool') != 'exec') for e in events):
        raise RuntimeFailure('runtime_activity', 'Unsupported Codex tool call or delegation; see stdout.jsonl.')
    if any(e.get('item') and e['item'].get('type') not in allowed for e in events):
        raise RuntimeFailure('runtime_protocol', 'Unexpected tools or delegation')
    payload = json.loads((directory/'answer.json').read_text())
    answers = [e['item']['text'] for e in events if e.get('type') == 'item.completed'
               and (e.get('item') or {}).get('type') == 'agent_message']
    if not answers or json.loads(answers[-1]) != payload:
        raise RuntimeFailure('runtime_protocol', 'Saved answer does not match final agent message')
    return payload


def execute(request, emit, control=None, *, process_runner=run_process, check_readiness=True):
    """Run once. Test injection is Python-only and cannot be set by bridge callers."""
    validate_request(request)
    directory = Path(request['artifacts'])
    directory.mkdir(parents=True, exist_ok=False)
    control = control or ProcessControl()
    started = time.monotonic()
    result = {'version': VERSION, 'type': 'result', 'status': 'error', 'exit_code': None,
              'reply': None, 'success_terminator': None, 'reported_cost_usd': None,
              'usage': UsageAccumulator(request['runtime']).report(), 'reason': None,
              'artifacts': str(directory), 'elapsed_seconds': 0.0, 'model': None}
    def save(name, value):
        (directory/name).write_text(json.dumps(value, indent=2, allow_nan=False)+'\n')
    # The prompt and schema are saved once each, in their own files.
    save('request.json', {k: v for k, v in request.items() if k not in {'prompt', 'schema'}})
    save('schema.json', request['schema'])
    (directory/'prompt.txt').write_text(request['prompt'])
    try:
        if check_readiness:
            readiness = probe(request['runtime'])
            save('readiness.json', readiness)
            if readiness['blockers']:
                result.update(status='blocked', reason='; '.join(readiness['blockers']))
                return result
        command = build_command(request, directory)
        executable = shutil.which(command[0])
        if check_readiness and executable:
            command[0] = executable
        save('command.json', command)
        emit({'version': VERSION, 'type': 'progress', 'stage': 'runtime_starting'})
        remaining = request['timeout_seconds'] - (time.monotonic() - started)
        if remaining <= 0:
            raise subprocess.TimeoutExpired(command, request['timeout_seconds'])
        result['exit_code'] = process_runner(command, work=request['workspace'], directory=directory,
            stdin_text=request['prompt'], timeout=remaining, control=control)
        events = [json.loads(line) for line in (directory/'stdout.jsonl').read_text().splitlines() if line.strip()]
        if request['runtime'] == 'claude':
            limit_events = [event for event in events if isinstance(event, dict) and (
                event.get('api_error') == 'usage_limit_reached'
                or (event.get('type') == 'rate_limit_event'
                    and isinstance(event.get('rate_limit_info'), dict)
                    and event['rate_limit_info'].get('status') == 'rejected'
                    and event['rate_limit_info'].get('rateLimitType') in {'five_hour', 'seven_day'})
                or (event.get('type') == 'result' and event.get('is_error') is True
                    and re.search(r"hit your (?:session|[0-9]+-hour|weekly|daily|usage) limit", str(event.get('result', '')), re.I)))]
            if limit_events:
                # Only a bounded reset-time pattern is copied into the bridge;
                # arbitrary provider messages remain in the local raw artifacts.
                reset = None
                texts = [str(event.get('result', '')) for event in limit_events]
                for value in texts:
                    match = re.search(r'resets ([0-9]{1,2}:[0-9]{2}(?:am|pm)(?: \([A-Za-z_+/-]+\))?)', value, re.I)
                    if match:
                        reset = match.group(1)
                label = 'session limit' if any('session limit' in value.lower() for value in texts) else 'usage limit'
                detail = f'reported reset: {reset}' if reset else 'see raw runtime events for the reported reset time'
                raise RuntimeFailure('account_usage_limit',
                    f'Claude account {label} reached; {detail}. Retry after the reported reset. No automatic retry was made.')
        # Codex reports an account usage limit via an error/turn.failed event rather
        # than a distinct exit shape; diagnose it actionably like the Claude case.
        if any(isinstance(event, dict)
               and (event.get('type') == 'error'
                    or (event.get('type') == 'turn.failed' and isinstance(event.get('error'), dict)))
               and 'usage limit' in (str(event.get('message', ''))
                                     + str((event.get('error') or {}).get('message', ''))).lower()
               for event in events):
            raise RuntimeFailure('account_usage_limit',
                'Codex account usage limit reached; see raw runtime events for the reported reset time. No automatic retry was made.')
        if result['exit_code'] != 0:
            raise RuntimeFailure('process_exit', 'Runtime process exited unsuccessfully; see stderr.txt and stdout.jsonl.')
        reply = parse_events(request['runtime'], request['role'], events, directory)
        save('raw-reply.json', reply)
        Draft202012Validator(request['schema']).validate(reply)
        result.update(status='ok', reply=reply,
                      success_terminator='result' if request['runtime'] == 'claude' else 'turn.completed')
    except ExecutionStopped:
        result.update(status='interrupted', reason='Runtime call cancelled')
    except subprocess.TimeoutExpired:
        result.update(status='timeout', reason='Runtime call timed out')
    except Exception as exc:
        # Do not embed provider text/credentials in the bridge protocol.
        result['reason'] = str(exc) if isinstance(exc, RuntimeFailure) else f'{type(exc).__name__}: runtime call failed; see local artifacts'
        save('failure.json', {'kind': exc.kind if isinstance(exc, RuntimeFailure) else type(exc).__name__})
    finally:
        meter = UsageAccumulator(request['runtime'])
        raw = directory/'stdout.jsonl'
        if raw.exists():
            for line in raw.read_text(errors='replace').splitlines():
                try:
                    event = json.loads(line)
                    if not isinstance(event, dict):
                        continue
                    meter.add(event)
                    if request['runtime'] == 'claude' and event.get('type') == 'result':
                        if isinstance(event.get('modelUsage'), dict) and event['modelUsage']:
                            result['model'] = ', '.join(sorted(event['modelUsage']))
                        cost = event.get('total_cost_usd')
                        if type(cost) in {int, float} and math.isfinite(cost) and cost >= 0:
                            result['reported_cost_usd'] = cost
                except (ValueError, TypeError, AttributeError):
                    continue
        result['usage'] = meter.report()
        result['elapsed_seconds'] = round(time.monotonic()-started, 6)
        save('result.json', result)
    return result
