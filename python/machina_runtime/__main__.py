"""Versioned stdin JSON / stdout JSONL bridge. No terminal ownership."""
import json
import signal
import sys
from .process import ProcessControl
from .runtime import VERSION, execute, probe


def emit(event):
    print(json.dumps(event, allow_nan=False), flush=True)


def main():
    control = ProcessControl(
        on_spawn=lambda p: emit({'version': VERSION, 'type': 'process', 'state': 'started', 'pid': p.pid}),
        on_exit=lambda p: emit({'version': VERSION, 'type': 'process', 'state': 'exited', 'pid': p.pid}))
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: control.cancel())
    try:
        request = json.load(sys.stdin)
        if isinstance(request, dict) and request.get('operation') == 'probe':
            if request.get('runtime') not in {'claude', 'codex'} or request.get('version') != VERSION:
                raise ValueError('Invalid probe request')
            emit({'version': VERSION, 'type': 'probe', **probe(request['runtime'])})
        else:
            emit(execute(request, emit, control))
        return 0
    except Exception:
        emit({'version': VERSION, 'type': 'bridge_error', 'reason': 'Invalid request or bridge failure'})
        return 2


if __name__ == '__main__':
    sys.exit(main())
