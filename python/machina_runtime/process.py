"""Owned, cancellable single-process transport shared by authoring scopes."""
from __future__ import annotations
import os
from pathlib import Path
import selectors
import signal
import subprocess
import threading
import time


class ExecutionStopped(RuntimeError):
    pass


class CleanupFailed(RuntimeError):
    pass

class OutputLimit(RuntimeError):
    pass


def group_alive(pid):
    try:
        os.killpg(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        # Darwin may return EPERM for a group whose leader has just exited.
        # Check process state instead of declaring cleanup successful on EPERM.
        snapshot = subprocess.run(['/bin/ps', '-axo', 'pgid=,stat='],
                                  capture_output=True, text=True, check=True, timeout=2)
        return any(len(parts := line.split()) == 2 and parts[0] == str(pid)
                   and not parts[1].startswith('Z') for line in snapshot.stdout.splitlines())


def descendant_groups(pid):
    """Process groups that the runtime's own children lead. A tool's shell runs in one of these."""
    try:
        snapshot = subprocess.run(['/bin/ps', '-axo', 'pid=,ppid=,pgid='], capture_output=True, text=True, timeout=2)
    except (OSError, subprocess.SubprocessError):
        return set()
    children, groups = {}, {}
    for line in snapshot.stdout.splitlines():
        parts = line.split()
        if len(parts) == 3 and all(part.isdigit() for part in parts):
            child, parent, group = map(int, parts)
            children.setdefault(parent, []).append(child)
            groups[child] = group
    found, waiting = set(), [pid]
    while waiting:
        for child in children.pop(waiting.pop(), []):
            found.add(groups[child])
            waiting.append(child)
    return {group for group in found if group > 1 and group not in {pid, os.getpgrp()}}


def stop_group(proc, others=()):
    """Reap the leader, then verify descendants instead of assuming success."""
    pids = [proc.pid, *others]
    for sig, grace in ((signal.SIGTERM, 1.0), (signal.SIGKILL, 1.0)):
        for pid in pids:
            try:
                os.killpg(pid, sig)
            except ProcessLookupError:
                pass
            except PermissionError:
                if group_alive(pid):
                    raise CleanupFailed('Cannot terminate tracked runtime process group')
        deadline = time.monotonic() + grace
        while time.monotonic() < deadline:
            proc.poll()
            if not any(group_alive(pid) for pid in pids):
                proc.wait()
                return
            time.sleep(.02)
    raise CleanupFailed('Tracked runtime process group remains alive')


class ProcessControl:
    """Coordinator bridge: one process group per request, explicit stop event."""
    def __init__(self, *, on_spawn=None, on_exit=None):
        self.cancelled = threading.Event()
        self.on_spawn, self.on_exit = on_spawn, on_exit
        self.pid = None

    def cancel(self):self.cancelled.set()

    def check(self):
        if self.cancelled.is_set():raise ExecutionStopped('Authoring operation stopped')


def run_process(command, *, work, directory, stdin_text, timeout, control=None, idle_timeout=None, output_limit=None, watch=None, env=None):
    """Stream bytes to disk while servicing stdin, stop and watchdog checks.

    A new session owns descendants too. Always reap before releasing ownership;
    no subprocess.run timeout can leave a paid child detached from the owner.
    `watch` reads stdout as it arrives and may end the call; `env` adds variables.
    """
    control = control or ProcessControl()
    control.check()
    directory = Path(directory)
    started = last_activity = time.monotonic()
    proc = None
    written = 0
    selector = selectors.DefaultSelector()
    try:
        with (directory/'stdout.jsonl').open('wb', buffering=0) as stdout, (directory/'stderr.txt').open('wb', buffering=0) as stderr:
            if output_limit is not None:
                os.chmod(directory/'stdout.jsonl', 0o600)
                os.chmod(directory/'stderr.txt', 0o600)
            proc = subprocess.Popen(command, cwd=work, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.PIPE, start_new_session=True, env={**os.environ, **env} if env else None)
            control.pid = proc.pid
            try:
                if control.on_spawn:control.on_spawn(proc)
                for stream, output in [(proc.stdout,stdout),(proc.stderr,stderr)]:
                    os.set_blocking(stream.fileno(),False)
                    selector.register(stream,selectors.EVENT_READ,output)
                remaining = memoryview(stdin_text.encode())
                if remaining:
                    os.set_blocking(proc.stdin.fileno(),False)
                    selector.register(proc.stdin,selectors.EVENT_WRITE,None)
                else:proc.stdin.close()
                while selector.get_map() or proc.poll() is None:
                    control.check()
                    now = time.monotonic()
                    if now-started >= timeout or idle_timeout is not None and now-last_activity >= idle_timeout:
                        raise subprocess.TimeoutExpired(command,timeout)
                    if watch:watch.check()
                    for key,_ in selector.select(.05):
                        stream=key.fileobj
                        if key.events == selectors.EVENT_WRITE:
                            try:
                                count=os.write(stream.fileno(),remaining[:65536]);remaining=remaining[count:]
                                if count:last_activity=time.monotonic()
                            except BrokenPipeError:remaining=memoryview(b'')
                            if not remaining:selector.unregister(stream);stream.close()
                        else:
                            chunk=os.read(stream.fileno(),65536)
                            if chunk:
                                if output_limit is not None and written + len(chunk) > output_limit:
                                    allowed = max(0, output_limit-written)
                                    key.data.write(chunk[:allowed])
                                    raise OutputLimit('Runtime output truncated at its artifact limit')
                                key.data.write(chunk);written += len(chunk);last_activity=time.monotonic()
                                if watch and key.data is stdout:watch.feed(chunk)
                            else:selector.unregister(stream);stream.close()
                return proc.wait()
            finally:
                # Kill the whole owned group even if its leader exited and left
                # a descendant holding a pipe open. Never kill another session.
                # A tool's shell leads its own group. Left alone it could go on
                # editing the project after the call has ended.
                try:
                    stop_group(proc, descendant_groups(proc.pid) if proc.poll() is None else ())
                finally:
                    for stream in [proc.stdin,proc.stdout,proc.stderr]:
                        if not stream.closed:stream.close()
                control.pid=None
                if control.on_exit:control.on_exit(proc)
    finally:selector.close()
