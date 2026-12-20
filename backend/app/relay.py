import asyncio
import hashlib
import json
import re
from dataclasses import dataclass
from hmac import compare_digest
from secrets import token_urlsafe
from time import time
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, SecretStr, StringConstraints, ValidationError

from app.auth import Operator, require_operator
from app.observations import LEGACY_OBSERVATIONS, OBSERVATION_TOOLS
from app.store import Store

router = APIRouter(prefix="/relay")
operator_auth = Annotated[Operator, Depends(require_operator)]
MAX_INPUT = 64 * 1024
MAX_WAITING = 32
PRESENCE_TTL = 10
JOB_TTL = 65
LEASE_TTL = 55
DEVICE_TTL = 30 * 24 * 3600
TICKET_TTL = 20
SESSION_TTL = 300
MAX_DEVICES = 8
TEXT_LIMIT = 12_000
SENSITIVE = re.compile(r"(?i)(?:(?:authorization\s*:\s*)?bearer\s+|(?:api[-_ ]?key|password|secret|token)\s*[:=]\s*)[^\s,;]+")
_SENSITIVE_KEY_RE = re.compile(r"(?i)password|secret|authorization|apikey|access.?token")
_MCP_MUTATION_WORDS = frozenset({
    "delete", "remove", "drop", "destroy", "exec", "execute", "shell", "apply", "patch",
    "scale", "restart", "kill", "terminate", "write", "create", "update", "set", "put",
    "post", "modify", "mutate", "rollback",
})
_MCP_MUTATION_BIGRAMS = frozenset({("run", "command"), ("run", "cmd")})
_CAMEL_BOUNDARY_1 = re.compile(r"([a-z0-9])([A-Z])")
_CAMEL_BOUNDARY_2 = re.compile(r"([A-Z]+)([A-Z][a-z])")
_MCP_SPLIT = re.compile(r"[_.:/-]+")
_MCP_SERVER_ID = re.compile(r"^[a-zA-Z0-9_-]{4,64}$")
_MCP_TOOL_NAME = re.compile(r"^[a-zA-Z0-9_.:/-]{1,128}$")
_MODEL_ID = re.compile(r"^[A-Za-z0-9._:/-]{1,128}$")
TOOL = "observe_demo_app"
OBSERVATIONS = frozenset(OBSERVATION_TOOLS)
SOCKET_PROTOCOL = "podpond-relay-v1"
SCOPE_HEADER = "x-podpond-relay-scope"
SCOPE_VERSION = "assigned-observation-v1"
EXTENDED_SCOPE_VERSION = "assigned-observation-v2"
TEAM_SCOPE_VERSION = "assigned-observation-v3"
DRILLDOWN_SCOPE_VERSION = "assigned-observation-v4"
TEAM_TOOL = "delegate_sre_team"
MCP_TOOL = "query_mcp_tool"
TEAM_ROLES = ("diagnostician", "recovery_reviewer")
MAX_TEAM_PROMPT_CHARS = 3000
MAX_TEAM_RESULT_CHARS = 4000
MAX_TOOL_DESCRIPTION_CHARS = 2048
MAX_SOCKET_JOBS = 4
MAX_DRILLDOWN_OBSERVATIONS = 3
MAX_MCP_CALLS = 2
MAX_CONTINUATION_TURNS = 3


def is_mcp_mutation_tool(name: str) -> bool:
    split_camel = _CAMEL_BOUNDARY_2.sub(r"\1_\2", _CAMEL_BOUNDARY_1.sub(r"\1_\2", name))
    tokens = [token.lower() for token in _MCP_SPLIT.split(split_camel) if token]
    if any(token in _MCP_MUTATION_WORDS for token in tokens):
        return True
    return any((tokens[index], tokens[index + 1]) in _MCP_MUTATION_BIGRAMS for index in range(len(tokens) - 1))


def scope_version(request: Request) -> int:
    values = request.headers.getlist(SCOPE_HEADER)
    if values == [DRILLDOWN_SCOPE_VERSION]:
        return 4
    if values == [TEAM_SCOPE_VERSION]:
        return 3
    return 2 if values == [EXTENDED_SCOPE_VERSION] else int(values == [SCOPE_VERSION])


def internal_auth(request: Request, expected: SecretStr | None) -> None:
    values = request.headers.getlist("authorization")
    scheme, _, token = values[0].partition(" ") if len(values) == 1 else ("", "", "")
    if not expected or scheme.lower() != "bearer" or len(token) > 4096 or not compare_digest(
        token.encode(), expected.get_secret_value().encode(),
    ):
        raise HTTPException(401, "Internal service authentication required")


async def read_document(request: Request) -> dict:
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_INPUT:
            raise HTTPException(413, "Model relay payload exceeds its size limit")
    return relay_document(data)


def relay_document(data: str | bytearray) -> dict:
    try:
        def reject_constant(_: str) -> None:
            raise ValueError("Non-finite JSON numbers are invalid")

        document = json.loads(data, parse_constant=reject_constant)
    except (ValueError, RecursionError):
        raise HTTPException(422, "Invalid model relay document") from None
    if not isinstance(document, dict):
        raise HTTPException(422, "Expected a model relay document")
    return document


def clean_text(text: str, limit: int = TEXT_LIMIT) -> str:
    return SENSITIVE.sub("[redacted]", text[:limit])


def bounded_evidence(value, depth: int = 0):
    if depth > 6:
        return "[truncated]"
    if isinstance(value, dict):
        out = {}
        for index, (key, item) in enumerate(value.items()):
            if index >= 32:
                break
            key_str = str(key)
            if not _SENSITIVE_KEY_RE.search(key_str):
                out[key_str[:80]] = bounded_evidence(item, depth + 1)
        return out
    if isinstance(value, list):
        return [bounded_evidence(item, depth + 1) for item in value[:30]]
    return clean_text(value, 500) if isinstance(value, str) else value


def observation_scope(request: dict, *, allow_mcp: bool = True) -> set[str]:
    tools = request.get("tools", [])
    if not isinstance(tools, list) or len(tools) > 3:
        raise ValueError
    if not tools:
        return set()
    names = []
    for item in tools:
        if not isinstance(item, dict) or set(item) != {"type", "function"} or item.get("type") != "function":
            raise ValueError
        function = item.get("function")
        if (not isinstance(function, dict) or set(function) - {"name", "description", "parameters"}
                or not isinstance(function.get("name"), str)):
            raise ValueError
        if "description" in function and (not isinstance(function["description"], str)
                                           or len(function["description"]) > MAX_TOOL_DESCRIPTION_CHARS):
            raise ValueError
        names.append(function.get("name"))
    allowed_shapes = ([TOOL], [TOOL, TEAM_TOOL], [TOOL, TEAM_TOOL, MCP_TOOL]) if allow_mcp else ([TOOL], [TOOL, TEAM_TOOL])
    if names not in allowed_shapes:
        raise ValueError
    function = tools[0]["function"]
    if "parameters" not in function:
        if names != [TOOL]:
            raise ValueError
        return set(LEGACY_OBSERVATIONS)
    try:
        schema = function["parameters"]
        properties = schema["properties"]
        observation = properties["observation"]
        values = observation["enum"]
    except (KeyError, TypeError):
        raise ValueError from None
    if (not isinstance(schema, dict) or set(schema) != {"type", "properties", "required", "additionalProperties"}
            or schema["type"] != "object" or schema["required"] != ["observation"]
            or schema["additionalProperties"] is not False or not isinstance(properties, dict)
            or set(properties) != {"observation"} or not isinstance(observation, dict)
            or set(observation) != {"type", "enum"} or observation["type"] != "string"
            or not isinstance(values, list) or not 1 <= len(values) <= len(OBSERVATIONS)
            or len(set(values)) != len(values)
            or any(not isinstance(value, str) or value not in OBSERVATIONS for value in values)):
        raise ValueError
    if names == [TOOL] and len(values) != 1 and set(values) != LEGACY_OBSERVATIONS:
        raise ValueError
    if len(tools) >= 2:
        if not team_schema_is_valid(tools[1]):
            raise ValueError
    if len(tools) == 3:
        if not mcp_schema_is_valid(tools[2]):
            raise ValueError
    return set(values)


def mcp_tool_schema(description: str | None = None) -> dict:
    return {"type": "function", "function": {
        "name": MCP_TOOL,
        "description": (
            clean_text(description, MAX_TOOL_DESCRIPTION_CHARS)
            if description is not None
            else "Query an authorized read-only desktop MCP tool after collecting primary Kubernetes observations."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "serverId": {"type": "string"},
                "toolName": {"type": "string"},
                "arguments": {"type": "object"},
            },
            "required": ["serverId", "toolName"],
            "additionalProperties": False,
        },
    }}


def mcp_schema_is_valid(item: dict) -> bool:
    expected = mcp_tool_schema()["function"]["parameters"]
    function = item.get("function") if isinstance(item, dict) else None
    if not isinstance(function, dict):
        return False
    description = function.get("description")
    if "description" in function and (not isinstance(description, str) or len(description) > MAX_TOOL_DESCRIPTION_CHARS):
        return False
    schema = function.get("parameters")
    return (
        item.get("type") == "function"
        and set(item) == {"type", "function"}
        and not (set(function) - {"name", "description", "parameters"})
        and function.get("name") == MCP_TOOL
        and isinstance(schema, dict)
        and schema == expected
    )


def observation_tools(scope: set[str]) -> list[dict]:
    return [{"type": "function", "function": {
        "name": TOOL, "description": "Read the assigned Kubernetes resource in demo-app.",
        "parameters": {"type": "object", "properties": {
            "observation": {"type": "string", "enum": sorted(scope)},
        }, "required": ["observation"], "additionalProperties": False},
    }}]


def team_tool_schema() -> dict:
    return {"type": "function", "function": {
        "name": TEAM_TOOL,
        "description": "Run two fixed SRE review agents against the assigned observation. They have no cluster tools.",
        "parameters": {
            "type": "object",
            "properties": {
                "delegations": {
                    "type": "array",
                    "minItems": 2,
                    "maxItems": 2,
                    "items": {
                        "type": "object",
                        "properties": {
                            "agent_type": {"type": "string", "enum": list(TEAM_ROLES)},
                            "prompt": {"type": "string", "minLength": 1, "maxLength": MAX_TEAM_PROMPT_CHARS},
                        },
                        "required": ["agent_type", "prompt"],
                        "additionalProperties": False,
                    },
                },
            },
            "required": ["delegations"],
            "additionalProperties": False,
        },
    }}


def valid_team_result(content: str) -> str:
    if len(content) > 2 * MAX_TEAM_RESULT_CHARS + 256:
        raise ValueError
    try:
        document = json.loads(content)
    except (ValueError, RecursionError):
        raise ValueError from None
    if not isinstance(document, dict) or set(document) != {"delegations"}:
        raise ValueError
    delegations = document["delegations"]
    if not isinstance(delegations, list) or len(delegations) != len(TEAM_ROLES):
        raise ValueError
    normalized = []
    for role, delegation in zip(TEAM_ROLES, delegations, strict=True):
        if (not isinstance(delegation, dict) or set(delegation) != {"agent_type", "result"}
                or delegation["agent_type"] != role or not isinstance(delegation["result"], str)
                or not delegation["result"].strip() or len(delegation["result"]) > MAX_TEAM_RESULT_CHARS):
            raise ValueError
        normalized.append({"agent_type": role, "result": clean_text(delegation["result"].strip())})
    return json.dumps({"delegations": normalized}, ensure_ascii=False, separators=(",", ":"))


def required_scope_version(request: dict) -> int:
    tools = request.get("tools", [])
    if not tools:
        return 0
    scope = observation_scope(request)
    if len(tools) >= 3:
        return 4
    if len(tools) == 2:
        return 4 if len(scope) > 1 else 3
    return 2 if scope - LEGACY_OBSERVATIONS else 0


def team_schema_is_valid(item: dict) -> bool:
    expected = team_tool_schema()
    function = item.get("function") if isinstance(item, dict) else None
    if not isinstance(function, dict):
        return False
    schema = function.get("parameters")
    if (item.get("type") != "function" or set(item) != {"type", "function"}
            or set(function) != {"name", "description", "parameters"}
            or function.get("name") != TEAM_TOOL
            or function.get("description") != expected["function"]["description"]
            or not isinstance(schema, dict)
            or set(schema) != {"type", "properties", "required", "additionalProperties"}):
        return False
    expected_schema = expected["function"]["parameters"]
    properties = schema.get("properties")
    delegations = properties.get("delegations") if isinstance(properties, dict) else None
    if (schema.get("type") != "object" or schema.get("required") != ["delegations"]
            or schema.get("additionalProperties") is not False or not isinstance(properties, dict)
            or set(properties) != {"delegations"}
            or delegations != expected_schema["properties"]["delegations"]):
        return False
    return True


def valid_call(call, scope: set[str], *, allow_team: bool = False, allow_mcp: bool = False) -> dict:
    if (not isinstance(call, dict) or call.get("type") != "function"
            or not isinstance(call.get("id"), str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", call["id"])):
        raise ValueError
    function = call.get("function")
    allowed_names = {TOOL}
    if allow_team:
        allowed_names.add(TEAM_TOOL)
    if allow_mcp:
        allowed_names.add(MCP_TOOL)
    if not isinstance(function, dict) or function.get("name") not in allowed_names:
        raise ValueError
    arguments = function.get("arguments")
    max_arg_len = 8192 if function["name"] in {TEAM_TOOL, MCP_TOOL} else 200
    if not isinstance(arguments, str) or len(arguments) > max_arg_len:
        raise ValueError
    parsed = json.loads(arguments)
    if function["name"] == TEAM_TOOL:
        if not allow_team or not isinstance(parsed, dict) or set(parsed) != {"delegations"}:
            raise ValueError
        delegations = parsed["delegations"]
        if not isinstance(delegations, list) or len(delegations) != len(TEAM_ROLES):
            raise ValueError
        cleaned = []
        for role, delegation in zip(TEAM_ROLES, delegations, strict=True):
            if (not isinstance(delegation, dict) or set(delegation) != {"agent_type", "prompt"}
                    or delegation["agent_type"] != role or not isinstance(delegation["prompt"], str)):
                raise ValueError
            raw_prompt = delegation["prompt"]
            prompt = clean_text(raw_prompt.strip(), MAX_TEAM_PROMPT_CHARS)
            if not prompt or len(raw_prompt) > MAX_TEAM_PROMPT_CHARS or "\0" in raw_prompt:
                raise ValueError
            cleaned.append({"agent_type": role, "prompt": prompt})
        return {"id": call["id"], "type": "function", "function": {
            "name": TEAM_TOOL, "arguments": json.dumps({"delegations": cleaned}, ensure_ascii=False, separators=(",", ":")),
        }}
    if function["name"] == MCP_TOOL:
        if (not allow_mcp or not isinstance(parsed, dict)
                or not {"serverId", "toolName"} <= set(parsed) <= {"serverId", "toolName", "arguments"}):
            raise ValueError
        server_id = parsed["serverId"]
        tool_name = parsed["toolName"]
        if (not isinstance(server_id, str) or not isinstance(tool_name, str)
                or not _MCP_SERVER_ID.fullmatch(server_id) or not _MCP_TOOL_NAME.fullmatch(tool_name)
                or is_mcp_mutation_tool(tool_name)):
            raise ValueError
        cleaned_mcp: dict = {"serverId": server_id, "toolName": tool_name}
        if "arguments" in parsed and parsed["arguments"] is not None:
            if not isinstance(parsed["arguments"], dict):
                raise ValueError
            cleaned_mcp["arguments"] = bounded_evidence(parsed["arguments"])
        return {"id": call["id"], "type": "function", "function": {
            "name": MCP_TOOL, "arguments": json.dumps(cleaned_mcp, ensure_ascii=False, separators=(",", ":")),
        }}
    if (not isinstance(parsed, dict) or set(parsed) != {"observation"}
            or not isinstance(parsed["observation"], str) or parsed["observation"] not in scope):
        raise ValueError
    return {"id": call["id"], "type": "function",
            "function": {"name": TOOL, "arguments": json.dumps(parsed, separators=(",", ":"))}}


def team_progress(
    messages: list[dict], *, max_observations: int = 1, allow_mcp: bool = False,
) -> tuple[list[str], int, bool, str | None, set[str], int]:
    observed_kinds: list[str] = []
    mcp_calls = 0
    delegated = False
    pending_id = None
    pending_name = None
    pending_obs: str | None = None
    call_ids = set()
    continuations = 0
    awaiting_continuation_user = False
    for message in messages:
        role = message["role"]
        if awaiting_continuation_user:
            if role != "user":
                raise ValueError
            awaiting_continuation_user = False
            continue
        if role == "assistant" and "tool_calls" in message:
            if continuations > 0:
                raise ValueError
            call = message["tool_calls"][0]
            call_id = call["id"]
            name = call["function"]["name"]
            if call_id in call_ids:
                raise ValueError
            if name == TOOL:
                if len(observed_kinds) >= max_observations or delegated or pending_id is not None:
                    raise ValueError
                kind = json.loads(call["function"]["arguments"])["observation"]
                if kind in observed_kinds:
                    raise ValueError
                pending_obs = kind
            elif name == MCP_TOOL:
                if not allow_mcp or not observed_kinds or delegated or pending_id is not None or mcp_calls >= MAX_MCP_CALLS:
                    raise ValueError
                pending_obs = None
            elif name == TEAM_TOOL:
                if not observed_kinds or delegated or pending_id is not None:
                    raise ValueError
                pending_obs = None
            else:
                raise ValueError
            call_ids.add(call_id)
            pending_id, pending_name = call_id, name
        elif role == "tool":
            if pending_id is None or message.get("tool_call_id") != pending_id:
                raise ValueError
            if pending_name == TEAM_TOOL:
                valid_team_result(message.get("content", ""))
            if pending_name == TOOL and pending_obs is not None:
                observed_kinds.append(pending_obs)
            elif pending_name == MCP_TOOL:
                mcp_calls += 1
            delegated = delegated or pending_name == TEAM_TOOL
            pending_id, pending_name, pending_obs = None, None, None
        elif role == "assistant" and pending_id is None:
            content = message.get("content")
            if not delegated or continuations >= MAX_CONTINUATION_TURNS or not isinstance(content, str) or not content.strip():
                raise ValueError
            continuations += 1
            awaiting_continuation_user = True
    if awaiting_continuation_user:
        raise ValueError
    return observed_kinds, mcp_calls, delegated, pending_id, call_ids, continuations


def model_request(payload: dict, *, allow_mcp: bool = True) -> dict:
    scope = observation_scope(payload, allow_mcp=allow_mcp)
    messages = payload.get("messages")
    tools = payload.get("tools", [])
    team_enabled = len(tools) >= 2
    mcp_enabled = len(tools) == 3
    max_observations = min(MAX_DRILLDOWN_OBSERVATIONS, len(scope)) if team_enabled else 1
    if mcp_enabled or (team_enabled and len(scope) > 1):
        max_messages = 24
    elif team_enabled:
        max_messages = 16
    else:
        max_messages = 12
    if not isinstance(messages, list) or not 2 <= len(messages) <= max_messages:
        raise ValueError
    normalized = []
    pending_tool = None
    pending_name = None
    pending_obs: str | None = None
    observed_kinds: list[str] = []
    mcp_calls = 0
    delegated = False
    continuations = 0
    awaiting_continuation_user = False
    call_ids = set()
    for message in messages:
        if not isinstance(message, dict) or message.get("role") not in {"system", "user", "assistant", "tool"}:
            raise ValueError
        role = message["role"]
        if ((pending_tool is not None and role != "tool")
                or ("tool_calls" in message and role != "assistant")
                or ("tool_call_id" in message and role != "tool")):
            raise ValueError
        if awaiting_continuation_user:
            if role != "user":
                raise ValueError
            awaiting_continuation_user = False
        entry = {"role": role}
        content = message.get("content")
        if content is not None:
            if not isinstance(content, str):
                raise ValueError
            entry["content"] = clean_text(content)
        if role == "assistant" and "tool_calls" in message:
            if continuations > 0 or not isinstance(message["tool_calls"], list) or len(message["tool_calls"]) != 1:
                raise ValueError
            call = valid_call(message["tool_calls"][0], scope, allow_team=team_enabled, allow_mcp=mcp_enabled)
            name = call["function"]["name"]
            if call["id"] in call_ids:
                raise ValueError
            if name == TOOL:
                if len(observed_kinds) >= max_observations or delegated or pending_tool is not None:
                    raise ValueError
                kind = json.loads(call["function"]["arguments"])["observation"]
                if kind in observed_kinds:
                    raise ValueError
                pending_obs = kind
            elif name == MCP_TOOL:
                if not mcp_enabled or not observed_kinds or delegated or pending_tool is not None or mcp_calls >= MAX_MCP_CALLS:
                    raise ValueError
                pending_obs = None
            elif name == TEAM_TOOL:
                if not team_enabled or not observed_kinds or delegated or pending_tool is not None:
                    raise ValueError
                pending_obs = None
            call_ids.add(call["id"])
            entry["tool_calls"] = [call]
            pending_tool = call["id"]
            pending_name = name
        elif role == "assistant" and team_enabled:
            if not delegated or continuations >= MAX_CONTINUATION_TURNS or not isinstance(content, str) or not content.strip():
                raise ValueError
            continuations += 1
            awaiting_continuation_user = True
        if role == "tool":
            tool_id = message.get("tool_call_id")
            if pending_tool is None or tool_id != pending_tool or content is None:
                raise ValueError
            if pending_name == TEAM_TOOL:
                content = valid_team_result(content)
                entry["content"] = content
            entry["tool_call_id"] = tool_id
            if pending_name == TOOL and pending_obs is not None:
                observed_kinds.append(pending_obs)
            elif pending_name == MCP_TOOL:
                mcp_calls += 1
            delegated = delegated or pending_name == TEAM_TOOL
            pending_tool = None
            pending_name = None
            pending_obs = None
        normalized.append(entry)
    if pending_tool is not None or awaiting_continuation_user:
        raise ValueError
    max_tokens = 2400 if mcp_enabled else (2000 if (team_enabled and len(scope) > 1) else 1200)
    result = {"messages": normalized, "max_tokens": max_tokens}
    if scope:
        result["tools"] = observation_tools(scope)
        if team_enabled:
            result["tools"].append(team_tool_schema())
        if mcp_enabled:
            raw_mcp_desc = tools[2]["function"].get("description")
            result["tools"].append(mcp_tool_schema(raw_mcp_desc))
    requested_model = payload.get("requested_model")
    if isinstance(requested_model, str):
        clean_model = requested_model.strip()
        if _MODEL_ID.fullmatch(clean_model):
            result["requested_model"] = clean_model
    return result


def model_response(payload: dict, request: dict) -> dict:
    try:
        choice = payload["choices"][0]
        message = choice["message"]
        reason = choice["finish_reason"]
        if reason not in {"stop", "tool_calls", "length"}:
            raise ValueError
        result = {"role": "assistant", "content": clean_text(message.get("content") or "")}
        calls = message.get("tool_calls")
        tools = request.get("tools", [])
        scope = observation_scope(request)
        team_enabled = len(tools) >= 2
        mcp_enabled = len(tools) == 3
        max_observations = min(MAX_DRILLDOWN_OBSERVATIONS, len(scope)) if team_enabled else 1
        observed_kinds, mcp_calls, delegated, pending_id, call_ids, continuations = (
            team_progress(request["messages"], max_observations=max_observations, allow_mcp=mcp_enabled)
            if team_enabled
            else ([], 0, False, None, set(), 0)
        )
        if calls:
            if (not isinstance(calls, list) or len(calls) != 1 or reason != "tool_calls"
                    or pending_id is not None or continuations > 0):
                raise ValueError
            call = valid_call(calls[0], scope, allow_team=team_enabled, allow_mcp=mcp_enabled)
            if call["id"] in call_ids:
                raise ValueError
            name = call["function"]["name"]
            if team_enabled:
                if name == TOOL:
                    if delegated or len(observed_kinds) >= max_observations:
                        raise ValueError
                    kind = json.loads(call["function"]["arguments"])["observation"]
                    if kind in observed_kinds:
                        raise ValueError
                elif name == MCP_TOOL:
                    if not mcp_enabled or not observed_kinds or delegated or mcp_calls >= MAX_MCP_CALLS:
                        raise ValueError
                elif name == TEAM_TOOL:
                    if not observed_kinds or delegated:
                        raise ValueError
            elif any(entry.get("tool_calls") for entry in request["messages"]):
                raise ValueError
            result["tool_calls"] = [call]
        elif reason == "tool_calls":
            raise ValueError
        elif team_enabled and (pending_id is not None or not observed_kinds or not delegated or not result["content"].strip()):
            raise ValueError
        usage = {key: payload.get("usage", {}).get(key, 0) for key in ("prompt_tokens", "completion_tokens")}
        if any(type(value) is not int or not 0 <= value <= 500_000 for value in usage.values()):
            raise ValueError
    except (KeyError, IndexError, TypeError, AttributeError):
        raise ValueError from None
    return {
        "id": "podpond-completion", "object": "chat.completion", "created": int(time()),
        "model": "local-profile", "choices": [{"index": 0, "message": result, "finish_reason": reason}],
        "usage": usage,
    }


@dataclass(frozen=True)
class RelaySession:
    device: str
    owner: str
    id: str
    expires: float
    assigned_scope: bool
    extended_scope: bool = False
    team_scope: bool = False
    drilldown_scope: bool = False


def sanitize_mcp_tools(raw_tools: object) -> list[dict]:
    if not isinstance(raw_tools, list):
        return []
    cleaned: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for item in raw_tools[:32]:
        if not isinstance(item, dict):
            continue
        server_id = str(item.get("serverId") or "").strip()
        server_name = clean_text(str(item.get("serverName") or server_id).strip(), 64)
        name = str(item.get("name") or "").strip()
        if (not _MCP_SERVER_ID.fullmatch(server_id) or not _MCP_TOOL_NAME.fullmatch(name)
                or is_mcp_mutation_tool(name)):
            continue
        key = (server_id, name)
        if key in seen:
            continue
        seen.add(key)
        description = clean_text(str(item.get("description") or "").strip(), 600)
        entry: dict = {
            "serverId": server_id,
            "serverName": server_name or server_id,
            "name": name,
            "description": description,
        }
        schema = item.get("inputSchema")
        if isinstance(schema, dict):
            entry["inputSchema"] = bounded_evidence(schema)
        cleaned.append(entry)
    return cleaned


def sanitize_model_catalog(raw_payload: object) -> dict:
    if not isinstance(raw_payload, dict):
        return {"activeModel": "", "models": []}
    raw_active = str(raw_payload.get("activeModel") or "").strip()
    active_model = raw_active if _MODEL_ID.fullmatch(raw_active) else ""
    raw_models = raw_payload.get("models")
    models: list[dict] = []
    seen: set[str] = set()
    if isinstance(raw_models, list):
        for item in raw_models[:64]:
            if not isinstance(item, dict):
                continue
            model_id = str(item.get("id") or "").strip()
            if not _MODEL_ID.fullmatch(model_id) or model_id in seen:
                continue
            seen.add(model_id)
            label = clean_text(str(item.get("label") or model_id).strip(), 128) or model_id
            entry: dict = {"id": model_id, "label": label}
            profile_id = clean_text(str(item.get("profileId") or "").strip(), 64)
            if profile_id:
                entry["profileId"] = profile_id
            provider = clean_text(str(item.get("provider") or "").strip(), 64)
            if provider:
                entry["provider"] = provider
            models.append(entry)
    return {"activeModel": active_model, "models": models}


class Relay:
    def __init__(self, store: Store, *, require_device: bool = False):
        self.store = store
        self.require_device = require_device
        self._mcp_sessions: dict[str, dict] = {}
        self._model_sessions: dict[str, dict] = {}

    def register_mcp_session(self, session_id: str, device: str, caller) -> None:
        self._mcp_sessions[session_id] = {"device": device, "tools": [], "call": caller}

    def unregister_mcp_session(self, session_id: str) -> None:
        self._mcp_sessions.pop(session_id, None)

    def register_model_session(self, session_id: str, device: str, setter, optimizer=None) -> None:
        self._model_sessions[session_id] = {
            "device": device,
            "activeModel": "",
            "models": [],
            "set_model": setter,
            "optimize_prompt": optimizer,
        }

    def unregister_model_session(self, session_id: str) -> None:
        self._model_sessions.pop(session_id, None)

    def update_model_catalog(self, session_id: str, raw_payload: object) -> dict:
        cleaned = sanitize_model_catalog(raw_payload)
        session = self._model_sessions.get(session_id)
        if session is not None:
            session["activeModel"] = cleaned["activeModel"]
            session["models"] = list(cleaned["models"])
        return cleaned

    def model_catalog(self) -> dict:
        active_model = ""
        merged: list[dict] = []
        seen: set[str] = set()
        for session in list(self._model_sessions.values()):
            if not active_model and session.get("activeModel"):
                active_model = str(session["activeModel"])
            for item in session.get("models", ()):
                model_id = item.get("id")
                if model_id and model_id not in seen:
                    seen.add(model_id)
                    merged.append(item)
        return {"activeModel": active_model, "models": merged}

    async def set_active_model(self, model: str) -> dict:
        clean = model.strip()
        if not _MODEL_ID.fullmatch(clean):
            raise HTTPException(422, "Invalid model identifier")
        sessions = [
            session for session in list(self._model_sessions.values())
            if session.get("set_model") is not None
        ]
        if not sessions:
            raise HTTPException(503, "Model relay session is offline")
        succeeded = 0
        for session in sessions:
            try:
                await session["set_model"](clean)
            except (WebSocketDisconnect, RuntimeError, OSError):
                continue
            session["activeModel"] = clean
            succeeded += 1
        if succeeded == 0:
            raise HTTPException(503, "Model relay session is offline")
        return self.model_catalog()

    async def optimize_prompt(self, payload: dict, *, timeout: float = 45.0) -> dict:
        sessions = [
            session for session in list(self._model_sessions.values())
            if session.get("optimize_prompt") is not None
        ]
        if not sessions:
            raise HTTPException(503, "Desktop model relay is offline")
        raw_result = await sessions[0]["optimize_prompt"](payload, timeout=timeout)
        return {
            "text": str(raw_result.get("text") or "").strip()[:16_000],
            "model": clean_text(str(raw_result.get("model") or "deepseek-flash"), 128) or "deepseek-flash",
            "latencyMs": int(raw_result.get("latencyMs") or 0),
        }

    async def optimize_prompt_stream(self, payload: dict, *, timeout: float = 45.0):
        sessions = [
            session for session in list(self._model_sessions.values())
            if session.get("optimize_prompt") is not None
        ]
        if not sessions:
            raise HTTPException(503, "Desktop model relay is offline")
        stream_queue: asyncio.Queue[dict] = asyncio.Queue(maxsize=256)
        runner = asyncio.create_task(sessions[0]["optimize_prompt"]({**payload, "stream": True}, timeout=timeout, stream_queue=stream_queue))
        accumulated_text = ""
        try:
            while True:
                if runner.done() and stream_queue.empty():
                    raw_result = await runner
                    yield {
                        "type": "done",
                        "result": {
                            "text": str(raw_result.get("text") or "").strip()[:16_000],
                            "model": clean_text(str(raw_result.get("model") or "deepseek-flash"), 128) or "deepseek-flash",
                            "latencyMs": int(raw_result.get("latencyMs") or 0),
                        },
                    }
                    break
                try:
                    item = await asyncio.wait_for(stream_queue.get(), timeout=0.08)
                except TimeoutError:
                    continue
                if item.get("type") == "delta":
                    delta = str(item.get("delta") or "")[:4000]
                    raw_acc = item.get("accumulated")
                    if isinstance(raw_acc, str) and raw_acc:
                        accumulated_text = raw_acc[:16_000]
                    else:
                        accumulated_text = (accumulated_text + delta)[:16_000]
                    yield {"type": "delta", "delta": delta, "accumulated": accumulated_text}
                elif item.get("type") == "done":
                    raw_result = await runner
                    yield {
                        "type": "done",
                        "result": {
                            "text": str(raw_result.get("text") or "").strip()[:16_000],
                            "model": clean_text(str(raw_result.get("model") or "deepseek-flash"), 128) or "deepseek-flash",
                            "latencyMs": int(raw_result.get("latencyMs") or 0),
                        },
                    }
                    break
        except Exception as exc:
            if not runner.done():
                runner.cancel()
            detail = getattr(exc, "detail", None) or str(exc) or "Desktop prompt optimization failed"
            yield {"type": "error", "error": str(detail)}
        finally:
            if not runner.done():
                runner.cancel()
            await asyncio.gather(runner, return_exceptions=True)

    def update_mcp_tools(self, session_id: str, raw_tools: object) -> list[dict]:
        session = self._mcp_sessions.get(session_id)
        if session is None:
            return []
        cleaned = sanitize_mcp_tools(raw_tools)
        session["tools"] = cleaned
        return list(cleaned)

    def mcp_tools(self) -> list[dict]:
        merged: list[dict] = []
        seen: set[tuple[str, str]] = set()
        for session in list(self._mcp_sessions.values()):
            for tool in session.get("tools", ()):
                key = (tool["serverId"], tool["name"])
                if key not in seen:
                    seen.add(key)
                    merged.append(tool)
        return merged

    async def call_mcp_tool(
        self, server_id: str, tool_name: str, arguments: dict | None = None, *, timeout: float = 12.0,
    ) -> dict:
        if not _MCP_SERVER_ID.fullmatch(server_id) or not _MCP_TOOL_NAME.fullmatch(tool_name):
            raise HTTPException(422, "Invalid MCP tool identifier")
        if is_mcp_mutation_tool(tool_name):
            raise HTTPException(403, "MCP extension channel permits read-only tools only")
        safe_args = arguments if isinstance(arguments, dict) else {}
        for session in list(self._mcp_sessions.values()):
            matched = next(
                (tool for tool in session.get("tools", ())
                 if tool["serverId"] == server_id and tool["name"] == tool_name),
                None,
            )
            if matched is None:
                continue
            caller = session.get("call")
            if caller is None:
                continue
            raw_result = await caller(server_id, tool_name, safe_args, timeout=timeout)
            return {
                "serverId": server_id,
                "serverName": matched["serverName"],
                "toolName": tool_name,
                "content": bounded_evidence(raw_result.get("content")),
                "isError": bool(raw_result.get("isError", False)),
                "durationMs": int(raw_result.get("durationMs") or 0),
            }
        raise HTTPException(503, "No active desktop MCP session provides the requested read-only tool")

    async def enroll(self, owner: str) -> dict:
        now = time()
        ident = uuid4().hex
        token = token_urlsafe(32)
        async with self.store.relay_change() as change:
            devices = change.state.setdefault("relay_devices", {})
            for key in [key for key, record in devices.items() if record["expires"] <= now]:
                del devices[key]
            if sum(record["owner"] == owner for record in devices.values()) >= MAX_DEVICES:
                raise HTTPException(429, "Desktop relay device limit reached")
            devices[ident] = {"owner": owner, "digest": digest(token), "expires": now + DEVICE_TTL}
            change.touch()
        return {"deviceId": ident, "deviceToken": token}

    async def devices(self, owner: str) -> list[dict]:
        state = await self.store.relay_state()
        return [{"deviceId": key, "online": state.get("relay_presence", {}).get(key, 0) > time()}
                for key, record in state.get("relay_devices", {}).items()
                if record["owner"] == owner and record["expires"] > time()]

    async def revoke(self, ident: str, owner: str) -> None:
        async with self.store.relay_change() as change:
            devices = change.state.get("relay_devices", {})
            if ident not in devices or devices[ident]["owner"] != owner:
                return
            del devices[ident]
            change.state.get("relay_connections", {}).pop(ident, None)
            change.state.get("relay_presence", {}).pop(ident, None)
            change.state.get("relay_scope_presence", {}).pop(ident, None)
            for job in change.state.get("relay_jobs", {}).values():
                if job.get("identity") == ident and "result" not in job:
                    job.update(identity=None, lease=None, leaseUntil=0, session=None)
            change.touch()

    async def ticket(self, owner: str, device: tuple[str, str] | None, *, assigned_scope: bool = False,
                     extended_scope: bool = False, team_scope: bool = False, drilldown_scope: bool = False) -> str:
        if device is None:
            raise HTTPException(403, "An active desktop relay device is required")
        now = time()
        ticket = token_urlsafe(32)
        async with self.store.relay_change() as change:
            ident = self._device(change.state, owner, device, now)
            change.state["relay_devices"][ident]["ticket"] = {
                "digest": digest(ticket), "expires": now + TICKET_TTL,
                "assignedScope": assigned_scope, "extendedScope": extended_scope,
                "teamScope": team_scope, "drilldownScope": drilldown_scope,
            }
            change.touch()
        return f"{ident}.{ticket}"

    async def connect(self, ticket: str) -> RelaySession:
        now = time()
        ident, token = ticket.split(".", 1)
        async with self.store.relay_change() as change:
            device = change.state.get("relay_devices", {}).get(ident)
            issued = device.get("ticket") if device and device["expires"] > now else None
            if not issued or issued["expires"] <= now or not compare_digest(issued["digest"], digest(token)):
                raise HTTPException(403, "Desktop relay ticket is invalid")
            presence = change.state.setdefault("relay_presence", {})
            for key in [key for key, value in presence.items() if value <= now]:
                del presence[key]
            if len(presence) >= MAX_WAITING and ident not in presence:
                raise HTTPException(429, "Too many active desktop relays")
            connections = change.state.setdefault("relay_connections", {})
            for key in [key for key, connection in connections.items() if connection["until"] <= now]:
                del connections[key]
            session = RelaySession(ident, device["owner"], uuid4().hex, now + SESSION_TTL,
                                   issued.get("assignedScope") is True, issued.get("extendedScope") is True,
                                   issued.get("teamScope") is True, issued.get("drilldownScope") is True)
            del device["ticket"]
            connections[ident] = {"id": session.id, "until": session.expires}
            presence[ident] = now + PRESENCE_TTL
            change.state.setdefault("relay_scope_presence", {})[ident] = {
                "scope": 4 if session.drilldown_scope else 3 if session.team_scope else 2 if session.extended_scope else 1 if session.assigned_scope else 0,
                "expires": now + PRESENCE_TTL,
            }
            for job in change.state.get("relay_jobs", {}).values():
                if job.get("identity") == ident and "result" not in job:
                    job.update(identity=None, lease=None, leaseUntil=0, session=None)
            change.touch()
            return session

    async def disconnect(self, session: RelaySession) -> None:
        async with self.store.relay_change() as change:
            connections = change.state.get("relay_connections", {})
            if connections.get(session.device, {}).get("id") != session.id:
                return
            del connections[session.device]
            change.state.get("relay_presence", {}).pop(session.device, None)
            change.state.get("relay_scope_presence", {}).pop(session.device, None)
            for job in change.state.get("relay_jobs", {}).values():
                if job.get("session") == session.id and "result" not in job:
                    job.update(identity=None, lease=None, leaseUntil=0, session=None)
            change.touch()

    def _connection(self, state: dict, owner: str, device: tuple[str, str] | None, now: float,
                    session: RelaySession | None) -> str:
        if session is None:
            ident = self._device(state, owner, device, now)
            if state.get("relay_connections", {}).get(ident, {}).get("until", 0) > now:
                raise HTTPException(409, "Desktop relay has an active connection")
            return ident
        current = state.get("relay_connections", {}).get(session.device)
        record = state.get("relay_devices", {}).get(session.device)
        if (not current or current["id"] != session.id or current["until"] <= now
                or not record or record["owner"] != session.owner or record["expires"] <= now):
            raise HTTPException(403, "Desktop relay session is no longer active")
        return session.device

    def _device(self, state: dict, owner: str, device: tuple[str, str] | None, now: float) -> str:
        if device is None and not self.require_device:
            return owner
        if device is not None:
            ident, token = device
            record = state.get("relay_devices", {}).get(ident)
            if (record and record["owner"] == owner and record["expires"] > now
                    and compare_digest(record["digest"], digest(token))):
                record["expires"] = now + DEVICE_TTL
                return ident
        raise HTTPException(403, "An active desktop relay device is required")

    async def online(self, *, team_scope: bool = False, drilldown_scope: bool = False) -> bool:
        now = time()
        state = await self.store.relay_state()
        if drilldown_scope:
            return any(record.get("scope", 0) >= 4 and record.get("expires", 0) > now
                       for record in state.get("relay_scope_presence", {}).values())
        if not team_scope:
            return any(value > now for value in state.get("relay_presence", {}).values())
        return any(record.get("scope", 0) >= 3 and record.get("expires", 0) > now
                   for record in state.get("relay_scope_presence", {}).values())

    async def queue(self, payload: dict) -> str:
        now = time()
        async with self.store.relay_change() as change:
            jobs = change.state.setdefault("relay_jobs", {})
            for key in [key for key, job in jobs.items() if job["expires"] <= now]:
                del jobs[key]
            change.touch()
            if not any(value > now for value in change.state.get("relay_presence", {}).values()):
                raise HTTPException(503, "No authorized desktop relay is online")
            if len(jobs) >= MAX_WAITING:
                raise HTTPException(429, "Model relay queue is full")
            ident = "model-" + uuid4().hex
            jobs[ident] = {"request": payload, "expires": now + JOB_TTL, "leaseUntil": 0}
            return ident

    async def claim(self, owner: str, device: tuple[str, str] | None = None,
                    session: RelaySession | None = None, *, active_job: str | None = None,
                    active_jobs: set[str] | None = None,
                    assigned_scope: bool = False, extended_scope: bool = False,
                    team_scope: bool = False, drilldown_scope: bool = False) -> dict | None:
        client_scope_version = (
            4 if drilldown_scope else 3 if team_scope else 2 if extended_scope else 1 if assigned_scope else 0
        )

        def available(job, now):
            return (job["expires"] > now and job["leaseUntil"] <= now and "result" not in job
                    and required_scope_version(job["request"]) <= client_scope_version)

        held_jobs = set(active_jobs or ())
        if active_job:
            held_jobs.add(active_job)

        if session:
            assigned_scope, extended_scope, team_scope, drilldown_scope = (
                session.assigned_scope, session.extended_scope, session.team_scope, session.drilldown_scope,
            )
            client_scope_version = (
                4 if drilldown_scope else 3 if team_scope else 2 if extended_scope else 1 if assigned_scope else 0
            )
            state = await self.store.relay_state()
            now = time()
            self._connection(state, owner, device, now, session)
            presence = state.get("relay_presence", {}).get(session.device, 0)
            for held in held_jobs:
                self._active_lease(state, session, held, now)
            can_take_more = len(held_jobs) < MAX_SOCKET_JOBS
            waiting = can_take_more and any(available(job, now) for job in state.get("relay_jobs", {}).values())
            if presence - now > PRESENCE_TTL / 2 and not waiting:
                return None
        async with self.store.relay_change() as change:
            now = time()
            identity = self._connection(change.state, owner, device, now, session)
            presence = change.state.setdefault("relay_presence", {})
            for key in [key for key, value in presence.items() if value <= now]:
                del presence[key]
            if len(presence) >= MAX_WAITING and identity not in presence:
                raise HTTPException(429, "Too many active desktop relays")
            presence[identity] = now + PRESENCE_TTL
            change.state.setdefault("relay_scope_presence", {})[identity] = {
                "scope": client_scope_version, "expires": now + PRESENCE_TTL,
            }
            jobs = change.state.setdefault("relay_jobs", {})
            change.touch()
            if session:
                for held in held_jobs:
                    self._active_lease(change.state, session, held, now)
                if len(held_jobs) >= MAX_SOCKET_JOBS:
                    return None
                if session.expires - now <= LEASE_TTL:
                    return None
            inflight = sum(
                1 for job in jobs.values()
                if job.get("identity") == identity and job["leaseUntil"] > now and "result" not in job
            )
            max_inflight = MAX_SOCKET_JOBS if session else 1
            if inflight >= max_inflight:
                return None
            for ident, job in jobs.items():
                if not available(job, now):
                    continue
                lease = uuid4().hex
                job.update(lease=lease, identity=identity, leaseUntil=now + LEASE_TTL,
                           session=session.id if session else None)
                request = job["request"]
                if request.get("tools") and not assigned_scope:
                    request = {**request, "tools": observation_tools(LEGACY_OBSERVATIONS)}
                return {"id": ident, "leaseToken": lease, "request": request}
        return None

    @staticmethod
    def _active_lease(state: dict, session: RelaySession, ident: str, now: float) -> None:
        job = state.get("relay_jobs", {}).get(ident)
        if (not job or job.get("session") != session.id or job["leaseUntil"] <= now
                or job["expires"] <= now or "result" in job):
            raise HTTPException(409, "Model relay lease is no longer current")

    async def complete(self, ident: str, lease: str, owner: str, result: dict | None,
                       device: tuple[str, str] | None = None, session: RelaySession | None = None) -> None:
        async with self.store.relay_change() as change:
            now = time()
            identity = self._connection(change.state, owner, device, now, session)
            job = change.state.get("relay_jobs", {}).get(ident)
            if (not job or job.get("identity") != identity or job.get("lease") != lease
                    or job.get("session") != (session.id if session else None)
                    or job["leaseUntil"] <= now or job["expires"] <= now or "result" in job):
                raise HTTPException(409, "Model relay lease is no longer current")
            try:
                job["result"] = model_response(result, job["request"]) if result is not None else None
            except (ValueError, RecursionError):
                raise HTTPException(422, "Invalid relay result") from None
            change.state.setdefault("relay_presence", {})[identity] = now + PRESENCE_TTL
            change.touch()

    async def result(self, ident: str) -> dict | None:
        try:
            for _ in range(JOB_TTL * 4):
                state = await self.store.relay_state()
                job = state.get("relay_jobs", {}).get(ident)
                if not job or job["expires"] <= time():
                    break
                if "result" in job:
                    return job["result"]
                await asyncio.sleep(0.25)
            return None
        finally:
            async with self.store.relay_change() as change:
                if change.state.get("relay_jobs", {}).pop(ident, None):
                    change.touch()


class RelayResult(BaseModel):
    leaseToken: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{32}$")]
    response: dict | None = None
    error: Literal["provider_unavailable"] | None = None


def _broker(request: Request | WebSocket) -> Relay:
    relay = request.app.state.relay
    if relay is None:
        raise HTTPException(409, "Model relay is disabled")
    return relay


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def identity(operator: Operator) -> str:
    return digest(operator.subject)


def device_headers(request: Request) -> tuple[str, str] | None:
    ids = request.headers.getlist("x-podpond-relay-device")
    tokens = request.headers.getlist("x-podpond-relay-token")
    if not ids and not tokens:
        return None
    if (len(ids) != 1 or len(tokens) != 1 or not re.fullmatch(r"[a-f0-9]{32}", ids[0])
            or not re.fullmatch(r"[a-zA-Z0-9_-]{43}", tokens[0])):
        raise HTTPException(403, "Invalid desktop relay device credentials")
    return ids[0], tokens[0]


@router.post("/devices", status_code=201, response_model=None)
async def enroll(request: Request, operator: operator_auth) -> Response:
    device = await _broker(request).enroll(identity(operator))
    return JSONResponse(device, status_code=201, headers={"Cache-Control": "no-store"})


@router.get("/devices")
async def devices(request: Request, operator: operator_auth) -> list[dict]:
    return await _broker(request).devices(identity(operator))


@router.post("/devices/{device_id}/revoke", status_code=204)
async def revoke(device_id: str, request: Request, operator: operator_auth) -> Response:
    await _broker(request).revoke(device_id, identity(operator))
    return Response(status_code=204)


@router.post("/session-ticket", status_code=201, response_model=None)
async def session_ticket(request: Request, operator: operator_auth) -> Response:
    version = scope_version(request)
    ticket = await _broker(request).ticket(identity(operator), device_headers(request),
                                           assigned_scope=version > 0, extended_scope=version >= 2,
                                           team_scope=version >= 3, drilldown_scope=version >= 4)
    return JSONResponse({"ticket": ticket}, status_code=201, headers={"Cache-Control": "no-store"})


async def socket_document(socket: WebSocket) -> dict:
    frame = await socket.receive()
    if frame["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(frame["code"])
    data = frame.get("text")
    if data is None or len(data.encode("utf-8")) > MAX_INPUT:
        raise HTTPException(422, "Invalid model relay frame")
    return relay_document(data)


@router.websocket("/session")
async def desktop_session(socket: WebSocket) -> None:
    if socket.scope["subprotocols"] != [SOCKET_PROTOCOL] or socket.headers.get("origin") or socket.url.query:
        await socket.close(code=1008)
        return
    await socket.accept(subprotocol=SOCKET_PROTOCOL)
    session = None
    incoming = None
    broker = None
    send_lock = asyncio.Lock()
    pending_mcp: dict[str, asyncio.Future] = {}
    pending_optimize: dict[str, asyncio.Future] = {}
    pending_optimize_streams: dict[str, asyncio.Queue[dict]] = {}
    try:
        broker = _broker(socket)
        async with asyncio.timeout(4):
            authentication = await socket_document(socket)
            ticket = authentication.get("ticket")
            if (set(authentication) != {"type", "ticket"} or authentication["type"] != "authenticate"
                    or not isinstance(ticket, str) or not re.fullmatch(r"[a-f0-9]{32}\.[a-zA-Z0-9_-]{43}", ticket)):
                raise HTTPException(403, "Desktop relay ticket is invalid")
            session = await broker.connect(ticket)

        async def send_frame(payload: dict) -> None:
            async with send_lock:
                await socket.send_json(payload)

        async def invoke_desktop_mcp(
            server_id: str, tool_name: str, arguments: dict, *, timeout: float = 12.0,
        ) -> dict:
            call_id = "mcp-" + uuid4().hex[:24]
            future = asyncio.get_running_loop().create_future()
            pending_mcp[call_id] = future
            try:
                await send_frame({
                    "type": "mcp_call",
                    "id": call_id,
                    "serverId": server_id,
                    "toolName": tool_name,
                    "arguments": arguments,
                })
                return await asyncio.wait_for(future, timeout=max(1.0, min(timeout, 20.0)))
            except TimeoutError:
                raise HTTPException(504, "Desktop MCP tool invocation timed out") from None
            finally:
                pending_mcp.pop(call_id, None)

        async def set_desktop_model(model: str) -> None:
            await send_frame({"type": "set_active_model", "model": model})

        async def optimize_desktop_prompt(
            payload: dict, *, timeout: float = 45.0, stream_queue: asyncio.Queue[dict] | None = None,
        ) -> dict:
            call_id = "opt-" + uuid4().hex[:24]
            future = asyncio.get_running_loop().create_future()
            pending_optimize[call_id] = future
            if stream_queue is not None:
                pending_optimize_streams[call_id] = stream_queue
            try:
                await send_frame({
                    "type": "optimize_prompt",
                    "id": call_id,
                    "payload": payload,
                })
                return await asyncio.wait_for(future, timeout=max(3.0, min(timeout, 120.0)))
            except TimeoutError:
                raise HTTPException(504, "Desktop prompt optimization timed out") from None
            finally:
                pending_optimize.pop(call_id, None)
                pending_optimize_streams.pop(call_id, None)

        broker.register_mcp_session(session.id, session.device, invoke_desktop_mcp)
        broker.register_model_session(session.id, session.device, set_desktop_model, optimize_desktop_prompt)
        await send_frame({"type": "ready"})
        active_jobs: set[str] = set()
        incoming = asyncio.create_task(socket_document(socket))
        while True:
            ready, _ = await asyncio.wait({incoming}, timeout=0 if not active_jobs else 0.5)
            while ready:
                message = incoming.result()
                msg_type = message.get("type")
                if msg_type == "mcp_tools":
                    synced = broker.update_mcp_tools(session.id, message.get("tools"))
                    await send_frame({"type": "mcp_tools_ack", "count": len(synced)})
                elif msg_type == "model_catalog":
                    catalog = broker.update_model_catalog(session.id, message)
                    await send_frame({
                        "type": "model_catalog_ack",
                        "count": len(catalog["models"]),
                        "activeModel": catalog["activeModel"],
                    })
                elif msg_type == "mcp_result":
                    call_id = message.get("id")
                    waiter = pending_mcp.pop(call_id, None) if isinstance(call_id, str) else None
                    if waiter and not waiter.done():
                        if message.get("ok"):
                            result = message.get("result")
                            waiter.set_result(result if isinstance(result, dict) else {"content": result})
                        else:
                            err = clean_text(str(message.get("error") or "MCP invocation failed"), 300)
                            waiter.set_exception(HTTPException(502, err))
                elif msg_type == "optimize_prompt_delta":
                    call_id = message.get("id")
                    stream_q = pending_optimize_streams.get(call_id) if isinstance(call_id, str) else None
                    if stream_q is not None:
                        delta = str(message.get("delta") or "")[:4000]
                        event: dict = {"type": "delta", "delta": delta}
                        if message.get("accumulated") is not None:
                            event["accumulated"] = str(message.get("accumulated") or "")[:16_000]
                        try:
                            stream_q.put_nowait(event)
                        except asyncio.QueueFull:
                            pass
                elif msg_type == "optimize_prompt_result":
                    call_id = message.get("id")
                    waiter = pending_optimize.pop(call_id, None) if isinstance(call_id, str) else None
                    stream_q = pending_optimize_streams.pop(call_id, None) if isinstance(call_id, str) else None
                    if waiter and not waiter.done():
                        if message.get("ok"):
                            result = message.get("result")
                            waiter.set_result(result if isinstance(result, dict) else {"text": str(result or "")})
                        else:
                            err = clean_text(str(message.get("error") or "Prompt optimization failed"), 300)
                            waiter.set_exception(HTTPException(502, err))
                    if stream_q is not None:
                        try:
                            stream_q.put_nowait({"type": "done"})
                        except asyncio.QueueFull:
                            pass
                elif msg_type == "complete":
                    ident = message.pop("id", None)
                    message.pop("type", None)
                    if ident not in active_jobs:
                        raise HTTPException(422, "Invalid model relay frame")
                    body, result = validate_result(message)
                    await broker.complete(ident, body.leaseToken, session.owner, result, session=session)
                    await send_frame({"type": "accepted", "id": ident})
                    active_jobs.remove(ident)
                else:
                    raise HTTPException(422, "Invalid model relay frame")
                incoming = asyncio.create_task(socket_document(socket))
                ready, _ = await asyncio.wait({incoming}, timeout=0)
            if not active_jobs and session.expires - time() <= LEASE_TTL:
                await socket.close(code=1000)
                return
            job = await broker.claim(session.owner, session=session, active_jobs=active_jobs)
            if job:
                active_jobs.add(job["id"])
                await send_frame({"type": "job", "job": job})
            elif not active_jobs:
                await asyncio.wait({incoming}, timeout=1)
    except (WebSocketDisconnect, OSError):
        pass
    except (HTTPException, TimeoutError):
        try:
            await socket.close(code=1008)
        except (WebSocketDisconnect, OSError):
            pass
    finally:
        for waiter in pending_mcp.values():
            if not waiter.done():
                waiter.set_exception(HTTPException(503, "Desktop MCP session disconnected"))
        pending_mcp.clear()
        for waiter in pending_optimize.values():
            if not waiter.done():
                waiter.set_exception(HTTPException(503, "Desktop relay session disconnected"))
        pending_optimize.clear()
        pending_optimize_streams.clear()
        if incoming:
            incoming.cancel()
            await asyncio.gather(incoming, return_exceptions=True)
        if session and broker is not None:
            broker.unregister_mcp_session(session.id)
            broker.unregister_model_session(session.id)
            await broker.disconnect(session)


@router.post("/claim", response_model=None)
async def claim(request: Request, operator: operator_auth) -> dict | Response:
    version = scope_version(request)
    result = await _broker(request).claim(identity(operator), device_headers(request),
                                          assigned_scope=version > 0, extended_scope=version >= 2,
                                          team_scope=version >= 3, drilldown_scope=version >= 4)
    return result if result else Response(status_code=204)


def validate_result(document: dict) -> tuple[RelayResult, dict | None]:
    try:
        body = RelayResult.model_validate(document)
        if (body.response is None) == (body.error is None):
            raise ValueError
    except (ValueError, ValidationError):
        raise HTTPException(422, "Invalid relay result") from None
    return body, body.response


@router.post("/{job_id}/complete", status_code=204)
async def complete(job_id: str, request: Request, operator: operator_auth) -> Response:
    body, result = validate_result(await read_document(request))
    await _broker(request).complete(job_id, body.leaseToken, identity(operator), result, device_headers(request))
    return Response(status_code=204)


@router.post("/v1/chat/completions", response_model=None)
async def completion(request: Request) -> dict | StreamingResponse:
    internal_auth(request, request.app.state.settings.model_relay_token)
    raw = await read_document(request)
    broker = _broker(request)
    try:
        payload = model_request(raw, allow_mcp=bool(broker.mcp_tools()))
    except (ValueError, TypeError, RecursionError):
        raise HTTPException(422, "Invalid Norma model request") from None
    requested_model = request.headers.get("x-podpond-requested-model")
    if requested_model is not None:
        clean_model = requested_model.strip()
        if not _MODEL_ID.fullmatch(clean_model):
            raise HTTPException(422, "Invalid requested model")
        payload["requested_model"] = clean_model
    job_id = await broker.queue(payload)
    result = await broker.result(job_id)
    if result is None:
        raise HTTPException(503, "The desktop model relay did not complete")
    if raw.get("stream") is not True:
        return result

    async def stream():
        choice = result["choices"][0]
        fields = {**result, "object": "chat.completion.chunk"}
        message = dict(choice["message"])
        if "tool_calls" in message:
            message["tool_calls"] = [{**message["tool_calls"][0], "index": 0}]
        chunk = {**fields, "choices": [{"index": 0, "delta": message, "finish_reason": choice["finish_reason"]}]}
        yield f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-store"})
