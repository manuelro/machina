"""Reads one call's event stream while it runs: whose time is passing, and how much of the account is used."""
from __future__ import annotations
import json
import math
import subprocess
import time


class CallLimit(subprocess.TimeoutExpired):
    """A time limit with a reason the operator can act on."""
    def __init__(self, reason, seconds):
        self.reason = reason
        super().__init__('runtime', seconds)

    def __str__(self):
        return self.reason


def spoken(seconds):
    minutes = seconds/60
    return f'{seconds:g} seconds' if seconds < 60 else '1 minute' if minutes == 1 else f'{minutes:.3g} minutes'


class CallClock:
    """The model's clock stops while a tool runs, so a slow test suite never uses up the time for thinking.

    Each tool has its own limit instead. The caller's wall clock still bounds everything.
    """
    def __init__(self, runtime, *, model_seconds=None, command_seconds=None, emit=lambda event: None, now=time.monotonic):
        self.runtime, self.model_seconds, self.command_seconds = runtime, model_seconds, command_seconds
        self.emit, self.now = emit, now
        self.since, self.model, self.commands = now(), 0.0, 0.0
        self.open, self.buffer, self.windows = {}, b'', None

    def settle(self):
        """Adds the time since the last look to whoever it belongs to."""
        now = self.now()
        if self.open:
            self.commands += now-self.since
        else:
            self.model += now-self.since
        self.since = now
        return now

    def check(self):
        now = self.settle()
        if self.model_seconds is not None and self.model >= self.model_seconds:
            raise CallLimit(f'Runtime call timed out: the model used its limit of {spoken(self.model_seconds)}; time running commands is not counted', self.model_seconds)
        if self.command_seconds is not None and self.open and now-min(self.open.values()) >= self.command_seconds:
            raise CallLimit(f'Runtime call timed out: one command ran longer than its limit of {spoken(self.command_seconds)}', self.command_seconds)

    def feed(self, chunk):
        *lines, self.buffer = (self.buffer+chunk).split(b'\n')
        for line in lines:
            try:
                event = json.loads(line)
            except ValueError:
                continue  # interpreted, and rejected, after the call
            if isinstance(event, dict):
                self.read(event)

    def read(self, event):
        was_busy = bool(self.open)
        self.settle()
        for id, starts in self.tools(event):
            if starts:
                self.open[id] = self.since
            else:
                self.open.pop(id, None)
        if bool(self.open) != was_busy:
            self.emit({'type': 'activity', 'busy': bool(self.open)})
        if event.get('type') == 'rate_limit_event':
            self.account(event.get('rate_limit_info'))

    def tools(self, event):
        """(id, True) for each tool that starts and (id, False) for each one that ends."""
        kind = event.get('type')
        if self.runtime == 'codex':
            item = event.get('item')
            if kind in {'item.started', 'item.completed'} and isinstance(item, dict) and item.get('type') in {'command_execution', 'tool_call'} and isinstance(item.get('id'), str):
                yield item['id'], kind == 'item.started'
            return
        message = event.get('message')
        content = message.get('content') if isinstance(message, dict) else None
        for block in content if isinstance(content, list) else []:
            if not isinstance(block, dict):
                continue
            if kind == 'assistant' and block.get('type') == 'tool_use' and isinstance(block.get('id'), str) and block.get('name') != 'StructuredOutput':
                yield block['id'], True
            elif kind == 'user' and block.get('type') == 'tool_result' and isinstance(block.get('tool_use_id'), str):
                yield block['tool_use_id'], False

    def account(self, info):
        """Claude reports these shares during a call. Codex does not report them."""
        reported = info.get('unifiedWindows') if isinstance(info, dict) else None
        windows = []
        for key, name in (('five_hour', 'session'), ('seven_day', 'week')):
            window = reported.get(key) if isinstance(reported, dict) else None
            used, resets = (window.get('utilization'), window.get('resetsAt')) if isinstance(window, dict) else (None, None)
            if all(type(value) in {int, float} and math.isfinite(value) and value >= 0 for value in (used, resets)):
                windows.append({'name': name, 'used': used, 'resets_at': resets})
        if windows and windows != self.windows:
            self.windows = windows
            self.emit({'type': 'account', 'windows': windows})
