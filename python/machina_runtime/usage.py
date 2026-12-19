"""Adapted from resume-tool ui/usage.py; unknown values stay None."""
FIELDS = ('input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'reasoning_tokens')
def _number(value):
    return value if isinstance(value, int) and (not isinstance(value, bool)) and (value >= 0) else None

def normalize(value: dict) -> dict:
    if not isinstance(value, dict):
        return {name: None for name in FIELDS}
    aliases = {'input_tokens': ('input_tokens',), 'output_tokens': ('output_tokens',), 'cache_read_tokens': ('cache_read_input_tokens', 'cache_read_tokens', 'cached_input_tokens'), 'cache_write_tokens': ('cache_creation_input_tokens', 'cache_write_input_tokens', 'cache_write_tokens'), 'reasoning_tokens': ('reasoning_output_tokens', 'reasoning_tokens')}
    details = value.get('output_tokens_details') or {}
    result = {}
    for name, keys in aliases.items():
        source = details if name == 'reasoning_tokens' and 'reasoning_tokens' in details else value
        result[name] = next((_number(source[k]) for k in keys if k in source), None)
    return result

def summarize_calls(records: list[dict], *, requests: int | None=None) -> dict:
    """Aggregate exposed usage/cost only; unreported attempted calls stay null.

    `requests` counts invocations owned by the caller, including errors/timeouts.
    These records do not prove internal HTTP request counts or billing-model roles.
    """
    count = len(records) if requests is None else requests
    if count < len(records) or count < 0:
        raise ValueError('Call records exceed the owned request count')
    rows = list(records) + [{} for _ in range(count - len(records))]
    usages = [normalize(r.get('usage') or (r.get('metadata') or {}).get('usage')) for r in rows]
    usage = {name: sum((r[name] for r in usages)) if all((r[name] is not None for r in usages)) else None for name in FIELDS}
    metadata = [r.get('metadata') or {} for r in rows]

    def total(key):
        values = [m.get(key) for m in metadata]
        return sum(values) if all((isinstance(v, (int, float)) and (not isinstance(v, bool)) and (v >= 0) for v in values)) else None
    return {'requests': count, 'usage': usage, 'reported_cost_usd': total('reported_cost_usd'), 'provider_wall_seconds': total('wall_seconds'), 'metadata': metadata, 'observability': 'Caller-owned requests; no inferred HTTP counts or auxiliary model roles'}

class UsageAccumulator:

    def __init__(self, provider: str):
        self.provider = provider
        self.final: dict | None = None
        self.turns: list[dict] = []
        self.messages: dict[str, dict] = {}
        self.current_message: str | None = None
        self.sequence = 0
        self.pending_reads: dict[str, str] = {}
        self.read_calls: dict[str, int] = {}
        self.read_bytes: dict[str, int] = {}
        self.read_paths: dict[str, int] = {}
        self.write_calls: dict[str, int] = {}
        self.seen_tool_ids: set[str] = set()

    def add(self, event: dict) -> None:
        if not isinstance(event, dict):
            return
        kind = event.get('type')
        if self.provider == 'codex':
            if kind == 'turn.completed' and isinstance(event.get('usage'), dict):
                self.turns.append(normalize(event['usage']))
            return
        if kind == 'result':
            usage = event.get('usage')
            if not isinstance(usage, dict) and isinstance(event.get('modelUsage'), dict):
                usage = {key: sum((value[key] for value in event['modelUsage'].values())) if event['modelUsage'] and all((isinstance(value, dict) and isinstance(value.get(key), int) for value in event['modelUsage'].values())) else None for key in ('input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens')}
            if isinstance(usage, dict):
                self.final = normalize(usage)
            return
        if kind == 'message_start':
            message = event.get('message') or {}
            self.sequence += 1
            self.current_message = str(message.get('id') or self.sequence)
            self.messages[self.current_message] = normalize(message.get('usage') or {})
        elif kind == 'message_delta' and self.current_message:
            update = normalize(event.get('usage') or {})
            prior = self.messages[self.current_message]
            for field, value in update.items():
                if value is not None:
                    prior[field] = max(prior[field] or 0, value)

    def report(self) -> dict:
        if self.final is not None:
            return {'semantics': 'provider final total', **self.final}
        records = self.turns if self.provider == 'codex' else list(self.messages.values())
        if not records:
            return {'semantics': 'unreported', **{name: None for name in FIELDS}}
        totals = {name: sum((item[name] for item in records)) if all((item[name] is not None for item in records)) else None for name in FIELDS}
        return {'semantics': 'per-turn totals' if self.provider == 'codex' else 'per-message totals', **totals}

    def turn_count(self) -> int | None:
        count = len(self.turns if self.provider == 'codex' else self.messages)
        return count or None
