import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from machina_runtime.runtime import execute, build_command, validate_request, probe
from machina_runtime.contracts import validate_schema, provider_error
from machina_runtime.process import ExecutionStopped

SCHEMA = {'type': 'object', 'properties': {'ok': {'type': 'string'}},
          'required': ['ok'], 'additionalProperties': False}
PAYLOAD = {'ok': 'yes'}
# Event shapes adapted from resume-tool tests/test_authoring_process.py.
def events(runtime):
    if runtime == 'codex':
        return [{'type': 'item.completed', 'item': {'type': 'agent_message', 'text': json.dumps(PAYLOAD)}},
                {'type': 'turn.completed', 'usage': {'input_tokens': 12, 'output_tokens': 4}}]
    return [{'type': 'assistant', 'message': {'content': [{'type': 'text', 'text': json.dumps(PAYLOAD)}]}},
            {'type': 'result', 'subtype': 'success', 'num_turns': 1, 'is_error': False,
             'structured_output': PAYLOAD, 'total_cost_usd': 0.02, 'modelUsage': {'model-b': {}, 'model-a': {}}, 'usage': {'input_tokens': 3, 'output_tokens': 4}}]


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root/'work').mkdir()
        self.sequence = 0

    def request(self, runtime='claude', role='specifier'):
        self.sequence += 1
        return {'version': 1, 'runtime': runtime, 'role': role, 'prompt': 'exact prompt $() `literal`\nsecond line',
                'schema': SCHEMA, 'workspace': str(self.root/'work'),
                'artifacts': str(self.root/f'capture-{self.sequence}'), 'timeout_seconds': 3}

    def run_events(self, request, stream, *, exit_code=0, error=None, answer=PAYLOAD):
        def runner(command, *, directory, stdin_text, **kwargs):
            self.assertEqual(stdin_text, request['prompt'])
            self.assertNotIn(stdin_text, command)
            (directory/'stdout.jsonl').write_text('\n'.join(json.dumps(e) for e in stream)+'\n')
            (directory/'stderr.txt').write_text('')
            (directory/'answer.json').write_text(json.dumps(answer))
            if error: raise error
            return exit_code
        return execute(request, lambda e: None, process_runner=runner, check_readiness=False)

    def test_both_formats_retain_exact_prompt_and_unknown_codex_cost(self):
        for runtime in ['claude', 'codex']:
            request = self.request(runtime)
            result = self.run_events(request, events(runtime))
            self.assertEqual(result['status'], 'ok')
            self.assertEqual(result['reply'], PAYLOAD)
            self.assertEqual((Path(request['artifacts'])/'prompt.txt').read_text(), request['prompt'])
            saved = json.loads((Path(request['artifacts'])/'request.json').read_text())
            self.assertNotIn('prompt', saved); self.assertEqual(saved['role'], request['role'])
            self.assertEqual(result['reported_cost_usd'], .02 if runtime == 'claude' else None)
            self.assertEqual(result, json.loads((Path(request['artifacts'])/'result.json').read_text()))

    def test_invalid_payload_and_nonzero_exit_never_succeed(self):
        stream = events('claude'); stream[-1]['structured_output'] = {'wrong': 'shape'}
        for stream, code in [(stream, 0), (events('claude'), 1), ([], 0), ([{'type': 'result'}], 0)]:
            result = self.run_events(self.request(), stream, exit_code=code)
            self.assertEqual(result['status'], 'error'); self.assertIsNone(result['reply'])

    def test_missing_final_error_events_and_extra_results_fail(self):
        for runtime in ['claude', 'codex']:
            base = events(runtime)
            for stream in [base[:-1], base + [base[-1]], [{'type': 'error', 'message': 'bad'}, *base],
                           base + [{'type': 'unexpected'}], [42, *base]]:
                with self.subTest(runtime=runtime, stream=stream):
                    self.assertEqual(self.run_events(self.request(runtime), stream)['status'], 'error')

    def test_codex_file_and_stream_answer_must_match(self):
        self.assertEqual(self.run_events(self.request('codex'), events('codex'), answer={'ok': 'different'})['status'], 'error')

    def test_role_tool_rules_and_no_delegation(self):
        for runtime in ['claude', 'codex']:
            stream = events(runtime)
            if runtime == 'claude':
                stream[0]['message']['content'].append({'type': 'tool_use', 'name': 'Bash'})
            else:
                stream.insert(0, {'type': 'item.completed', 'item': {'type': 'command_execution'}})
            self.assertEqual(self.run_events(self.request(runtime), stream)['status'], 'error')
            self.assertEqual(self.run_events(self.request(runtime, 'builder'), stream)['status'], 'ok')
        stream = events('claude'); stream[0]['message']['content'].append({'type': 'tool_use', 'name': 'Agent'})
        self.assertEqual(self.run_events(self.request('claude', 'builder'), stream)['status'], 'error')

    def test_codex_exec_tool_wrapper_is_supported_only_for_builder(self):
        fixture = Path(__file__).parent/'fixtures/codex-exec-tool-wrapper.jsonl'
        stream = [json.loads(line) for line in fixture.read_text().splitlines()]
        result = self.run_events(self.request('codex', 'builder'), stream)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['reply'], PAYLOAD)
        self.assertEqual(self.run_events(self.request('codex', 'specifier'), stream)['status'], 'error')
        for tool in ['spawn_agent', 'mcp', 'unknown', None]:
            altered = json.loads(json.dumps(stream))
            for event in altered:
                if (event.get('item') or {}).get('type') == 'tool_call':
                    event['item']['tool'] = tool
            result = self.run_events(self.request('codex', 'builder'), altered)
            self.assertEqual(result['status'], 'error')
            self.assertIn('Unsupported Codex tool call or delegation', result['reason'])

    def test_claude_five_hour_limit_has_reset_time_and_preserves_zero_cost(self):
        fixture = Path(__file__).parent/'fixtures/claude-five-hour-limit.jsonl'
        stream = [json.loads(line) for line in fixture.read_text().splitlines()]
        result = self.run_events(self.request(), stream, exit_code=1)
        self.assertEqual(result['status'], 'error')
        self.assertIn('Claude account usage limit reached', result['reason'])
        self.assertIn('4:30pm (Etc/UTC)', result['reason'])
        self.assertIn('No automatic retry', result['reason'])
        self.assertEqual(result['reported_cost_usd'], 0)
        # Structured limit events alone are sufficient; regular successful rate
        # telemetry must not be classified as an account rejection.
        self.assertIn('account usage limit', self.run_events(self.request(), stream[:1], exit_code=1)['reason'])
        allowed = [{'type':'rate_limit_event','rate_limit_info':{'status':'allowed','rateLimitType':'five_hour'}}]
        result = self.run_events(self.request(), allowed + events('claude'))
        self.assertEqual((result['status'], result['model']), ('ok', 'model-a, model-b'))

    def test_timeout_and_interruption_preserve_telemetry(self):
        for error, status in [(subprocess.TimeoutExpired('fixture', 1), 'timeout'), (ExecutionStopped(), 'interrupted')]:
            result = self.run_events(self.request('codex'), events('codex'), error=error)
            self.assertEqual(result['status'], status)
            self.assertEqual(result['usage']['output_tokens'], 4)
            self.assertIsNone(result['model'])
            self.assertIsNone(result['reported_cost_usd'])

    def test_argv_default_model_and_role_permissions(self):
        for runtime in ['claude', 'codex']:
            for role in ['specifier', 'builder']:
                request = self.request(runtime, role)
                command = build_command(request, Path(request['artifacts']))
                self.assertNotIn('--model', command); self.assertNotIn('-m', command)
                self.assertFalse(any('bypass' in item or 'dangerously' in item for item in command))
                if runtime == 'claude':
                    self.assertEqual(command[command.index('--tools')+1], '' if role == 'specifier' else 'Read,Write,Edit,Glob,Grep,Bash')
                else:
                    self.assertIn('read-only' if role == 'specifier' else 'workspace-write', command)

    def test_bad_limits_schema_and_nested_paths_fail_before_launch(self):
        for value in [0, -1, True, float('inf'), float('nan'), 601]:
            request = self.request(); request['timeout_seconds'] = value
            with self.assertRaises(Exception): validate_request(request)
        request = self.request(); request['artifacts'] = str(self.root/'work'/'artifacts')
        with self.assertRaises(ValueError): validate_request(request)
        with self.assertRaises(ValueError): validate_schema({'type': 'object', 'properties': {'x': {'type': 'string'}}}, 'codex')

    def test_codex_capability_blocker_prevents_runtime_launch(self):
        with patch('machina_runtime.runtime.probe', return_value={'blockers': ['unverified role permissions']}):
            result = execute(self.request('codex'), lambda e: None,
                             process_runner=lambda *a, **kw: self.fail('Runtime launched'))
        self.assertEqual(result['status'], 'blocked')

    def test_nested_provider_error(self):
        error = provider_error({'error': {'message': json.dumps({'error': {'code': 'invalid_json_schema', 'message': 'bad'}})}})
        self.assertEqual(error['category'], 'request_contract')

    def test_probe_does_not_return_account_details(self):
        def command(args, **kwargs):
            if args[-1] == '--version': return subprocess.CompletedProcess(args, 0, 'fixture-v1', '')
            if args[-1] == '--help':
                return subprocess.CompletedProcess(args, 0, '--safe-mode --strict-mcp-config --tools --json-schema --no-session-persistence --permission-mode dontAsk --allowedTools --max-budget-usd', '')
            return subprocess.CompletedProcess(args, 0, json.dumps({'loggedIn': True, 'authMethod': 'claude.ai', 'email': 'private@example.org'}), '')
        with patch('shutil.which', return_value='/fake/claude'), patch('subprocess.run', side_effect=command):
            result = probe('claude')
        self.assertTrue(result['authenticated']); self.assertNotIn('private', json.dumps(result))

    def test_api_key_authentication_does_not_satisfy_account_readiness(self):
        for runtime in ['claude', 'codex']:
            def command(args, **kwargs):
                output = json.dumps({'loggedIn': True, 'authMethod': 'apiKey'}) if runtime == 'claude' else 'Logged in using API key'
                return subprocess.CompletedProcess(args, 0, 'fixture-v1' if args[-1] == '--version' else output, '')
            with patch('shutil.which', return_value='/fake/runtime'), patch('subprocess.run', side_effect=command):
                result = probe(runtime)
            self.assertFalse(result['authenticated'])
            self.assertTrue(any('existing account login' in item for item in result['blockers']))

    def test_observed_claude_session_limit_is_actionable_and_keeps_reported_zero(self):
        fixture = Path(__file__).parent/'fixtures/claude-2.1.197-session-limit.jsonl'
        stream = [json.loads(line) for line in fixture.read_text().splitlines()]
        result = self.run_events(self.request(), stream, exit_code=1)
        self.assertEqual(result['status'], 'error')
        self.assertIn('account session limit reached', result['reason'])
        self.assertEqual(result['reported_cost_usd'], 0)
        self.assertIsNone(result['reply'])

    def test_observed_codex_usage_limit_is_actionable(self):
        fixture = Path(__file__).parent/'fixtures/codex-0.177.4-usage-limit.jsonl'
        stream = [json.loads(line) for line in fixture.read_text().splitlines()]
        result = self.run_events(self.request('codex', 'builder'), stream, exit_code=1)
        self.assertEqual(result['status'], 'error')
        self.assertIn('account usage limit reached', result['reason'])
        self.assertIsNone(result['reply'])

    def test_remaining_allowance_is_passed_to_claude_without_changing_model(self):
        request = self.request(); request['max_cost_usd'] = 1.25
        validate_request(request)
        command = build_command(request, Path(request['artifacts']))
        self.assertEqual(command[command.index('--max-budget-usd')+1], '1.25')
        self.assertNotIn('--model', command)
        for value in [0, -1, 6, float('nan'), float('inf')]:
            request['max_cost_usd'] = value
            with self.assertRaises(Exception): validate_request(request)

    def test_codex_profile_uses_role_permissions_without_claiming_no_tools(self):
        for role in ['specifier', 'builder']:
            request = self.request('codex', role)
            command = build_command(request, Path(request['artifacts']))
            self.assertIn('--no-daemon', command)
            self.assertIn('agents.enabled=false', command)
            self.assertIn('read-only' if role == 'specifier' else 'workspace-write', command)
            self.assertEqual('shell_tool' in command, role == 'specifier')

    def test_codex_delegation_or_unexpected_events_are_rejected_for_both_roles(self):
        for role in ['specifier', 'builder']:
            for forbidden in [{'type': 'item.completed', 'item': {'type': 'collab_tool_call'}}, {'type': 'delegation.started'}]:
                stream = events('codex'); stream.insert(0, forbidden)
                self.assertEqual(self.run_events(self.request('codex', role), stream)['status'], 'error')
