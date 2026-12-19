import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from machina_runtime.call_clock import CallClock, CallLimit
from machina_runtime.process import run_process
from machina_runtime.runtime import runtime_environment


def use(id, name='Bash'):
    return {'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'id': id, 'name': name, 'input': {}}]}}


def answer(id):
    return {'type': 'user', 'message': {'content': [{'type': 'tool_result', 'tool_use_id': id, 'content': 'text'}]}}


class Clocks(unittest.TestCase):
    def clock(self, runtime='claude', **limits):
        self.time, self.seen = 0.0, []
        return CallClock(runtime, emit=self.seen.append, now=lambda: self.time, **limits)

    def send(self, clock, *events):
        clock.feed(''.join(json.dumps(event)+'\n' for event in events).encode())

    def test_a_long_command_does_not_use_the_models_time(self):
        started = {'claude': use('a'), 'codex': {'type': 'item.started', 'item': {'id': 'a', 'type': 'command_execution'}}}
        ended = {'claude': answer('a'), 'codex': {'type': 'item.completed', 'item': {'id': 'a', 'type': 'command_execution'}}}
        for runtime in started:
            clock = self.clock(runtime, model_seconds=600, command_seconds=600)
            self.time = 200; self.send(clock, started[runtime])
            self.time = 790; clock.check(); self.send(clock, ended[runtime])
            self.time = 1100; clock.check()
            self.assertEqual((clock.model, clock.commands), (510, 590))
            self.assertEqual(self.seen, [{'type': 'activity', 'busy': True}, {'type': 'activity', 'busy': False}])
            self.time = 1190
            with self.assertRaisesRegex(CallLimit, 'the model used its limit of 10 minutes'): clock.check()

    def test_one_command_has_its_own_limit_and_parallel_tools_count_once(self):
        clock = self.clock(model_seconds=600, command_seconds=100)
        self.send(clock, use('a'), use('b')); self.time = 60; self.send(clock, answer('a')); self.send(clock, use('c'))
        self.time = 90; self.send(clock, answer('b')); self.assertEqual(len(self.seen), 1) # still busy with c
        self.time = 150; clock.check(); self.assertEqual(clock.commands, 150)
        self.time = 160
        with self.assertRaisesRegex(CallLimit, 'one command ran longer than its limit of 1.67 minutes'): clock.check()

    def test_the_final_answer_is_not_a_command_and_bad_lines_are_ignored(self):
        clock = self.clock(model_seconds=10)
        clock.feed(b'not json\n[1]\n{"type":"assistant","message":null}\n{"type":"user","message":{"content":"x"}}\n')
        self.send(clock, use('a', 'StructuredOutput')); self.assertEqual(self.seen, [])
        line = json.dumps(use('b')).encode(); clock.feed(line[:9]); clock.feed(line[9:]); self.assertEqual(self.seen, [])
        clock.feed(b'\n'); self.assertEqual(len(self.seen), 1)

    def test_account_use_is_reported_once_per_change(self):
        def report(used): return {'type': 'rate_limit_event', 'rate_limit_info': {'unifiedWindows': {'five_hour': {'utilization': used, 'resetsAt': 9}, 'seven_day': {'utilization': 'x', 'resetsAt': 9}}}}
        clock = self.clock(); self.send(clock, report(.41), report(.41), {'type': 'rate_limit_event', 'rate_limit_info': None}, report(.5))
        self.assertEqual(self.seen, [{'type': 'account', 'windows': [{'name': 'session', 'used': used, 'resets_at': 9}]} for used in (.41, .5)])

    def test_the_cli_gets_the_command_limit_only_when_one_is_set(self):
        self.assertEqual(runtime_environment({'runtime': 'claude', 'command_seconds': 300})['BASH_MAX_TIMEOUT_MS'], '300000')
        self.assertEqual(runtime_environment({'runtime': 'claude'}), {}); self.assertEqual(runtime_environment({'runtime': 'codex', 'command_seconds': 300}), {})


class RealProcesses(unittest.TestCase):
    def run_fixture(self, script, directory, **options):
        return run_process([sys.executable, '-c', script], work=directory, directory=Path(directory), stdin_text='', **options)

    def test_a_process_is_stopped_by_the_models_clock_but_not_while_it_runs_a_command(self):
        script = f"import time\nprint({json.dumps(use('a'))!r},flush=True); time.sleep(1.2)\nprint({json.dumps(answer('a'))!r},flush=True); time.sleep(float(__import__('os').environ['REST']))"
        with tempfile.TemporaryDirectory() as directory:
            for rest, ends in (('0', True), ('30', False)):
                clock = CallClock('claude', model_seconds=1); options = dict(timeout=20, watch=clock, env={'REST': rest})
                if ends: self.assertEqual(self.run_fixture(script, directory, **options), 0)
                else:
                    with self.assertRaises(CallLimit): self.run_fixture(script, directory, **options)
                self.assertGreater(clock.commands, 1)

    def test_a_tool_in_its_own_group_is_stopped_and_can_clean_up_first(self):
        with tempfile.TemporaryDirectory() as directory:
            tool = "trap 'echo restored > restored' EXIT; echo ready > ready; while true; do sleep 0.1; date +%s%N > beat; done"
            script = f"import subprocess,time\nsubprocess.Popen(['bash','-c',{tool!r}],start_new_session=True)\ntime.sleep(60)"
            with self.assertRaises(subprocess.TimeoutExpired): self.run_fixture(script, directory, timeout=2)
            self.assertTrue((Path(directory)/'ready').exists()); self.assertTrue((Path(directory)/'restored').exists())
            last = (Path(directory)/'beat').read_text(); time.sleep(.5); self.assertEqual((Path(directory)/'beat').read_text(), last)


if __name__ == '__main__':
    unittest.main()
