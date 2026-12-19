import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from machina_runtime.runtime import execute, build_command, validate_request, probe, runtime_input
from machina_runtime.contracts import validate_schema, provider_error
from machina_runtime.process import ExecutionStopped, run_process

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
            self.assertEqual(stdin_text, runtime_input(request))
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

    def test_prompt_too_long_reports_context_limit_without_exposing_provider_text(self):
        for code in [0, 1]:
            request = self.request()
            stream = [{'type': 'result', 'is_error': True, 'subtype': 'success',
                       'terminal_reason': 'prompt_too_long', 'total_cost_usd': 0,
                       'result': 'PRIVATE_PROVIDER_TEXT', 'usage': {}}]
            result = self.run_events(request, stream, exit_code=code)
            self.assertEqual(result['status'], 'error')
            self.assertIn('prompt exceeds its context limit', result['reason'])
            self.assertNotIn('PRIVATE_PROVIDER_TEXT', result['reason'])
            self.assertEqual(result['reported_cost_usd'], 0)
            failure = json.loads((Path(request['artifacts'])/'failure.json').read_text())
            self.assertEqual(failure['kind'], 'context_limit')

    def test_budget_exhaustion_is_a_limit_and_keeps_actual_cost(self):
        for code in [0, 1]:
            request = self.request()
            stream = [{'type': 'result', 'is_error': True, 'subtype': 'error_max_budget_usd',
                       'terminal_reason': 'budget_exhausted', 'total_cost_usd': .99,
                       'errors': ['PRIVATE_PROVIDER_TEXT'], 'usage': {}}]
            result = self.run_events(request, stream, exit_code=code)
            self.assertEqual(result['status'], 'limit_reached')
            self.assertIn('remaining run budget', result['reason'])
            self.assertNotIn('PRIVATE_PROVIDER_TEXT', result['reason'])
            self.assertEqual(result['reported_cost_usd'], .99)
            self.assertEqual(json.loads((Path(request['artifacts'])/'failure.json').read_text())['kind'], 'budget_limit')

    def test_a_reply_accepted_before_the_budget_ran_out_is_kept_but_stays_a_limit(self):
        def use(id, value):
            return {'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'id': id, 'name': 'StructuredOutput', 'input': value}]}}
        def answer(id, **extra):
            return {'type': 'user', 'message': {'content': [{'type': 'tool_result', 'tool_use_id': id, 'content': 'text', **extra}]}}
        end = {'type': 'result', 'is_error': True, 'subtype': 'error_max_budget_usd', 'terminal_reason': 'budget_exhausted',
               'total_cost_usd': .52, 'num_turns': 3, 'usage': {}}
        unreadable = [use('a', {'__unparsedToolInput': {'raw': '{'}}), answer('a', is_error=True)]
        other = {'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'id': 'c', 'name': 'Bash', 'input': {}}]}}
        cases = [('specifier', [*unreadable, use('b', PAYLOAD), answer('b'), end], PAYLOAD),
                 ('specifier', [*unreadable, end], None),                                    # only a rejected reply
                 ('specifier', [use('b', PAYLOAD), end], None),                              # never confirmed
                 ('specifier', [use('b', {'wrong': 1}), answer('b'), end], None),            # not the agreed shape
                 ('specifier', [other, use('b', PAYLOAD), answer('b'), end], None),          # a tool it may not use
                 ('builder', [use('b', PAYLOAD), answer('b'), end], None)]                   # builds are unchanged
        for role, stream, expected in cases:
            request = self.request(role=role)
            result = self.run_events(request, stream, exit_code=1)
            self.assertEqual((result['status'], result['reply'], result['success_terminator']), ('limit_reached', expected, None))
            self.assertEqual(result['reported_cost_usd'], .52)
            self.assertEqual((Path(request['artifacts'])/'raw-reply.json').exists(), expected is not None)

    def test_screenshot_inputs_are_inline_for_claude_and_attached_for_codex_without_extra_tools(self):
        import base64
        png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6N8AAAAASUVORK5CYII=')
        browser = self.root/'browser'
        browser.mkdir()
        image = browser/'screen.png'
        image.write_bytes(png)
        for runtime in ['claude', 'codex']:
            request = self.request(runtime)
            request['images'] = [str(image)]
            validate_request(request)
            command = build_command(request, Path(request['artifacts']))
            if runtime == 'claude':
                self.assertEqual(command[command.index('--input-format') + 1], 'stream-json')
                content = json.loads(runtime_input(request))['message']['content']
                self.assertEqual(content[0]['text'], request['prompt'])
                source = content[-1]['source']
                self.assertEqual(base64.b64decode(source['data']), png)
                self.assertEqual(source['media_type'], 'image/png')
                self.assertEqual(command[command.index('--tools') + 1], '')
            else:
                self.assertEqual(command[command.index('--image') + 1], str(image))
                self.assertEqual(runtime_input(request), request['prompt'])
                self.assertIn('shell_tool', command)
            self.assertEqual(self.run_events(request, events(runtime))['status'], 'ok')
        for names in [[str(self.root/'outside.png')], [str(image)] * 7]:
            request = self.request(); request['images'] = names
            with self.assertRaises(Exception): validate_request(request)
        outside = self.root/'outside.png'
        outside.write_bytes(png)
        link = browser/'linked.png'
        link.symlink_to(outside)
        request = self.request(); request['images'] = [str(link)]
        with self.assertRaises(ValueError): validate_request(request)
        image.write_bytes(png + b'x' * 2_000_000)
        request = self.request(); request['images'] = [str(image)]
        with self.assertRaises(ValueError): validate_request(request)
        image.write_bytes(b'not an image')
        request = self.request(); request['images'] = [str(image)]
        with self.assertRaises(ValueError): validate_request(request)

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

    def test_claude_progress_heartbeats_for_allowed_tools_are_not_delegation(self):
        def stream_with(parent_name, event):
            stream = events('claude')
            stream[0]['message']['content'].append({'type': 'tool_use', 'id': 'toolu_1', 'name': parent_name})
            stream.insert(1, event)
            return stream
        heartbeat = {'type': 'tool_progress', 'tool_use_id': 'toolu_1-heartbeat-0', 'tool_name': 'Bash', 'parent_tool_use_id': 'toolu_1', 'heartbeat': True}
        # Recorded from a Bash command that ran longer than 30 seconds.
        self.assertEqual(self.run_events(self.request('claude', 'builder'), stream_with('Bash', heartbeat))['status'], 'ok')
        # Still rejected: the Specifier may not use Bash; a heartbeat for an Agent call;
        # a parent not called in this stream; any other event type with a parent.
        self.assertEqual(self.run_events(self.request('claude'), stream_with('Bash', heartbeat))['status'], 'error')
        self.assertEqual(self.run_events(self.request('claude', 'builder'), stream_with('Agent', heartbeat))['status'], 'error')
        self.assertEqual(self.run_events(self.request('claude', 'builder'), stream_with('Bash', {**heartbeat, 'parent_tool_use_id': 'toolu_other'}))['status'], 'error')
        subagent = {'type': 'assistant', 'parent_tool_use_id': 'toolu_1', 'message': {'content': []}}
        self.assertEqual(self.run_events(self.request('claude', 'builder'), stream_with('Bash', subagent))['status'], 'error')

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

    def test_bounded_artifacts_stop_output_and_keep_accounting_within_capacity(self):
        request = self.request('claude')
        request['artifact_limit_bytes'] = 65536
        stream = json.dumps(events('claude')[-1])+'\n'
        script = 'import os,time; os.write(1,'+repr(stream.encode())+'); os.write(1,b"x"*100000); time.sleep(30)'
        with patch('machina_runtime.runtime.build_command', return_value=[sys.executable,'-c',script]):
            result = execute(request, lambda event:None, check_readiness=False)
        directory=Path(request['artifacts'])
        self.assertEqual(result['status'],'limit_reached')
        self.assertIn('truncated',result['reason'])
        self.assertEqual(result['reported_cost_usd'],.02)
        self.assertLessEqual(sum(path.stat().st_size for path in directory.iterdir()),65536)
        self.assertIsNone(result['reply'])

    def test_bounded_codex_uses_captured_final_message_and_preserves_permission_flags(self):
        request=self.request('codex'); request['artifact_limit_bytes']=65536
        bounded=build_command(request,Path(request['artifacts']))
        self.assertEqual(bounded[bounded.index('-o')+1],'/dev/null')
        original=build_command({k:v for k,v in request.items() if k!='artifact_limit_bytes'},Path(request['artifacts']))
        original[original.index('-o')+1]='/dev/null'
        self.assertEqual(bounded,original)
        result=self.run_events(request,events('codex'))
        self.assertEqual(result['status'],'ok')
        self.assertEqual(result['reply'],PAYLOAD)

    def test_a_real_process_reports_activity_and_gets_the_command_limit(self):
        stream = [{'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'id': 'a', 'name': 'Bash', 'input': {}}]}},
                  {'type': 'user', 'message': {'content': [{'type': 'tool_result', 'tool_use_id': 'a', 'content': 'x'}]}},
                  {'type': 'rate_limit_event', 'rate_limit_info': {'status': 'allowed', 'unifiedWindows': {'five_hour': {'utilization': .5, 'resetsAt': 9}}}}, *events('claude')]
        for hang, status in [(0, 'ok'), (30, 'timeout')]:
            script = f"import os,time\nassert os.environ['BASH_MAX_TIMEOUT_MS']=='120000'\nlines={[json.dumps(event) for event in stream]!r}\nprint(lines[0],flush=True);time.sleep(1.1)\nprint(lines[1],flush=True);time.sleep({hang})\nprint('\\n'.join(lines[2:]),flush=True)"
            request = {**self.request(role='builder'), 'timeout_seconds': 20, 'model_seconds': 1, 'command_seconds': 120}; seen = []
            result = execute(request, seen.append, check_readiness=False, process_runner=lambda command, **kwargs: run_process([sys.executable, '-c', script], **kwargs))
            self.assertEqual(result['status'], status, result['reason']); self.assertGreaterEqual(result['command_seconds'], 1)
            self.assertEqual([(event['type'], event.get('busy')) for event in seen], [('progress', None), ('activity', True), ('activity', False), *([] if hang else [('account', None)])])
            if hang: self.assertIn('the model used its limit of 1 seconds', result['reason'])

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
        for value in [0, -1, True, float('inf'), float('nan'), 2701]:
            for name in ['timeout_seconds', 'model_seconds', 'command_seconds']:
                request = self.request(); request[name] = value
                with self.assertRaises(Exception): validate_request(request)
        for name in ['model_seconds', 'command_seconds']:
            request = self.request(); request[name] = 601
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
        request = self.request()
        for allowance in [1.25, 6, 25, 100]:
            request['max_cost_usd'] = allowance
            validate_request(request)
            command = build_command(request, Path(request['artifacts']))
            self.assertEqual(command[command.index('--max-budget-usd')+1], str(allowance))
            self.assertNotIn('--model', command)
        for value in [0, -1, True, float('nan'), float('inf')]:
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
