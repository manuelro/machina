import gzip
import json
from pathlib import Path
import sys
import tempfile
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from machina_runtime.recheck import recheck

SCHEMA = {'type': 'object', 'properties': {'ok': {'type': 'string'}}, 'required': ['ok'], 'additionalProperties': False}


def stream(**final):
    return [
        {'type': 'assistant', 'message': {'content': [{'type': 'tool_use', 'id': 'toolu_1', 'name': 'Bash'}]}},
        # The shape that was once rejected as delegation: a heartbeat naming its own tool call.
        {'type': 'tool_progress', 'tool_use_id': 'toolu_1-heartbeat-0', 'tool_name': 'Bash', 'parent_tool_use_id': 'toolu_1'},
        {'type': 'result', 'subtype': 'success', 'num_turns': 1, 'is_error': False, 'structured_output': {'ok': 'yes'}, **final}]


class RecheckTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.call = Path(temporary.name)

    def save(self, events, exit_code=0, packed=False):
        files = {'request.json': json.dumps({'runtime': 'claude', 'role': 'builder'}), 'schema.json': json.dumps(SCHEMA),
                 'result.json': json.dumps({'exit_code': exit_code}), 'stdout.jsonl': '\n'.join(json.dumps(event) for event in events)}
        for name, text in files.items():
            if packed:
                (self.call/(name + '.gz')).write_bytes(gzip.compress(text.encode()))
            else:
                (self.call/name).write_text(text)

    def test_a_fixed_false_rejection_is_accepted_plain_or_compressed(self):
        for packed in (False, True):
            for item in self.call.iterdir():
                item.unlink()
            self.save(stream(), packed=packed)
            before = sorted(item.name for item in self.call.iterdir())
            self.assertEqual(recheck(self.call), {'status': 'accepted'})
            self.assertEqual(sorted(item.name for item in self.call.iterdir()), before)

    def test_a_recorded_long_command_is_accepted(self):
        # Event shapes from a real run that an older parser rejected. All text, paths and IDs were replaced.
        events = (Path(__file__).parent/'fixtures/claude-long-command.jsonl').read_text().splitlines()
        self.save([json.loads(line) for line in events])
        self.assertEqual(recheck(self.call), {'status': 'accepted'})

    def test_real_failures_keep_their_current_kind(self):
        self.save(stream(is_error=True, terminal_reason='prompt_too_long'), exit_code=1)
        self.assertEqual(recheck(self.call)['kind'], 'context_limit')
        self.save(stream(structured_output={'ok': 3}))
        self.assertEqual(recheck(self.call), {'status': 'rejected', 'kind': 'ValidationError', 'reason': 'The saved reply is not valid'})

    def test_incomplete_calls_are_unavailable(self):
        self.assertEqual(recheck(self.call)['status'], 'unavailable')
        self.save(stream(), exit_code=None)
        self.assertEqual(recheck(self.call)['status'], 'unavailable')


if __name__ == '__main__':
    unittest.main()
