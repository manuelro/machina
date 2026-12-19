"""Classify saved calls with the current code. Starts no CLI and never writes to the call folder."""
import gzip
import json
import sys
import tempfile
from pathlib import Path
from .runtime import RuntimeFailure, interpret


def recheck(folder):
    folder = Path(folder)

    def saved(name):
        plain, packed = folder/name, folder/(name + '.gz')
        if plain.is_file():
            return plain.read_bytes()
        return gzip.decompress(packed.read_bytes()) if packed.is_file() else None
    try:
        request, schema, result, stdout = (saved(name) for name in ('request.json', 'schema.json', 'result.json', 'stdout.jsonl'))
        if not request or not schema or not result or stdout is None:
            return {'status': 'unavailable', 'reason': 'This call has no complete saved output'}
        request = {**json.loads(request), 'schema': json.loads(schema)}
        exit_code = json.loads(result).get('exit_code')
        if exit_code is None:
            return {'status': 'unavailable', 'reason': 'The call was stopped before its CLI finished'}
        with tempfile.TemporaryDirectory(prefix='machina-recheck-') as temporary:
            directory = Path(temporary)
            (directory/'stdout.jsonl').write_bytes(stdout)
            answer = saved('answer.json')
            if answer is not None:
                (directory/'answer.json').write_bytes(answer)
            try:
                interpret(request, directory, exit_code)
            except Exception as exc:
                known = isinstance(exc, RuntimeFailure)
                return {'status': 'rejected', 'kind': exc.kind if known else type(exc).__name__,
                        'reason': str(exc) if known else 'The saved reply is not valid'}
        return {'status': 'accepted'}
    except (OSError, ValueError, KeyError, AttributeError):
        return {'status': 'unavailable', 'reason': 'The saved call could not be read'}


if __name__ == '__main__':
    for path in sys.argv[1:]:
        print(json.dumps({'call': path, **recheck(path)}), flush=True)
