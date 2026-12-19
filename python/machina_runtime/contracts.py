"""Focused strict wire-schema checks adapted from resume-tool."""
import json
from jsonschema import Draft202012Validator

class ProviderContractError(ValueError):
    pass

def _fail(path: str, reason: str):
    raise ProviderContractError(f"{path or '/'}: {reason}")


def validate_schema(schema: dict, runtime: str):
    """Local capability checks; not a certification of a changing remote backend."""
    if runtime not in {"codex", "claude"}:
        raise ProviderContractError(f"Unknown provider profile: {runtime}")
    Draft202012Validator.check_schema(schema)
    properties = 0
    enum_count = 0

    def visit(node, path="", depth=0):
        nonlocal properties, enum_count
        if depth > 10:
            _fail(path, "provider nesting limit exceeded")
        if not any(k in node for k in ("type", "anyOf", "$ref")):
            _fail(path, "explicit type or union required")
        if "enum" in node:
            if not node["enum"]:
                _fail(path, "empty enum")
            if runtime == 'codex' and any(isinstance(value, str) and ('"' in value or '\n' in value)
                                          for value in node['enum']):
                _fail(path, 'Codex strict-schema string literals cannot contain a quote or newline; use a source selector')
            enum_count += len(node["enum"])
        if node.get("type") == "object":
            props = node.get("properties", {})
            properties += len(props)
            if node.get("additionalProperties") is not False or set(node.get("required", [])) != set(props):
                _fail(path, "strict objects require every property and additionalProperties=false")
            for k, v in props.items():
                visit(v, f"{path}/properties/{k}", depth + 1)
        if node.get("type") == "array":
            if not isinstance(node.get("items"), dict):
                _fail(path, "typed array items required")
            visit(node["items"], path + "/items", depth + 1)
        for i, v in enumerate(node.get("anyOf", [])):
            visit(v, f"{path}/anyOf/{i}", depth)
        for k, v in node.get("$defs", {}).items():
            visit(v, f"{path}/$defs/{k}", depth)

    visit(schema)
    if properties > 5000 or enum_count > 1000 or len(json.dumps(schema)) > 120000:
        _fail("", "conservative provider schema size budget exceeded")


def provider_error(event) -> dict | None:
    """Extract structured errors, including JSON embedded inside CLI messages."""
    if not isinstance(event, dict):
        return None
    error = event.get("error")
    if not isinstance(error, dict):
        error = event if event.get("type") == "error" else None
    if not isinstance(error, dict):
        return None
    message = error.get("message", "")
    if isinstance(message, str):
        try:
            nested = json.loads(message)
        except ValueError:
            nested = None
        if isinstance(nested, dict):
            return provider_error(nested)
    code = error.get("code")
    if code == "invalid_json_schema" or error.get("param") == "text.format.schema":
        category, retryable = "request_contract", False
    elif code in {"rate_limit_exceeded", "rate_limit_error"}:
        category, retryable = "rate_limit", True
    elif code in {"invalid_api_key", "authentication_error", "permission_denied"}:
        category, retryable = "authentication", False
    elif error.get("type") == "invalid_request_error":
        category, retryable = "configuration", False
    else:
        category, retryable = "provider", False
    return {"category": category, "code": code, "http_status": event.get("status"),
            "parameter": error.get("param"), "message": str(message), "retryable": retryable}

