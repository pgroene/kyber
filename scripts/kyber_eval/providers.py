"""LLM providers for the eval harness, configured from a TOML file (stdlib only).

Kyber talks to its model through Home Assistant's ai_task entity, so every
deployment uses a different backend. The harness therefore takes the backend
from a small config file instead of assuming one::

    # OpenAI-compatible: OpenAI, llama.cpp, Ollama (/v1), vLLM, LM Studio, LiteLLM …
    kind = "openai"
    base_url = "http://localhost:11434/v1"
    model = "qwen3:8b"
    api_key_env = "OPENAI_API_KEY"        # or api_key = "…"; may be omitted
    max_tokens = 12000
    timeout = 900
    [extra_body]                           # merged into the request body as is
    chat_template_kwargs = {enable_thinking = true}

    # Anthropic
    kind = "anthropic"
    model = "claude-…"
    api_key_env = "ANTHROPIC_API_KEY"

    # Reuse a provider defined in an opencode config (JSON with comments)
    kind = "opencode"
    opencode_config = "~/.config/opencode/config.json"
    provider = "my-provider"
    model = "my-model"

``ai_task_entity_id`` (optional, any kind) names the entity Kyber is
configured with in the run; Kyber adapts to some names (it appends
``/no_think`` for entities with "qwen3" in their id unless ``allow_thinking``
is set). An optional ``[kyber]`` table goes into Kyber's config entry for the
run, e.g. ``max_tokens = 131072`` (the model's context window, which sizes the
prompt), ``chat_timeout = 600``, ``max_tool_rounds = 6`` or
``allow_thinking = true``.
"""
from __future__ import annotations

import json
import os
import re
import time
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import tomllib

DEFAULT_AI_TASK_ENTITY = "ai_task.kyber_eval_model"


@dataclass
class Provider:
    kind: str
    model: str
    base_url: str = ""
    api_key: str = ""
    max_tokens: int = 12000
    timeout: int = 900
    extra_body: dict[str, Any] = field(default_factory=dict)
    ai_task_entity_id: str = DEFAULT_AI_TASK_ENTITY
    label: str = ""
    kyber: dict[str, Any] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return dict(self.__dict__)

    def public(self) -> dict[str, Any]:
        """Settings without the key, for reports."""
        return {k: v for k, v in self.__dict__.items() if k != "api_key"}


def strip_jsonc(text: str) -> str:
    """JSON with // and /* */ comments and trailing commas → plain JSON."""
    out, i, n, in_str = [], 0, len(text), False
    while i < n:
        c = text[i]
        if in_str:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if c == '"':
                in_str = False
            i += 1
            continue
        if c == '"':
            in_str = True
            out.append(c)
            i += 1
        elif text.startswith("//", i):
            while i < n and text[i] != "\n":
                i += 1
        elif text.startswith("/*", i):
            end = text.find("*/", i + 2)
            i = n if end == -1 else end + 2
        else:
            out.append(c)
            i += 1
    return re.sub(r",(\s*[}\]])", r"\1", "".join(out))


def _api_key(cfg: dict[str, Any]) -> str:
    if cfg.get("api_key"):
        return str(cfg["api_key"])
    env = cfg.get("api_key_env")
    return os.environ.get(env, "") if env else ""


def _from_opencode(cfg: dict[str, Any]) -> dict[str, Any]:
    path = Path(os.path.expanduser(cfg.get("opencode_config", "~/.config/opencode/config.json")))
    oc = json.loads(strip_jsonc(path.read_text(encoding="utf-8")))
    name = cfg["provider"]
    try:
        prov = oc["provider"][name]
    except KeyError as err:
        raise ValueError(f"provider {name!r} not found in {path}") from err
    opts = prov.get("options") or {}
    model = cfg["model"]
    limit = ((prov.get("models") or {}).get(model) or {}).get("limit") or {}
    return {
        "kind": "openai",
        "base_url": opts.get("baseURL", ""),
        "api_key": opts.get("apiKey", ""),
        "model": model,
        "max_tokens": int(cfg.get("max_tokens") or limit.get("output") or 12000),
        "timeout": int(cfg.get("timeout") or int(opts.get("timeout", 900_000)) // 1000),
    }


def load_provider(path: str | Path) -> Provider:
    """Read a provider config file; see the module docstring for the keys."""
    cfg = tomllib.loads(Path(path).read_text(encoding="utf-8"))
    kind = cfg.get("kind", "openai")
    base: dict[str, Any] = {}
    if kind == "opencode":
        base = _from_opencode(cfg)
    elif kind in ("openai", "anthropic"):
        base = {
            "kind": kind,
            "base_url": cfg.get("base_url") or ("https://api.anthropic.com" if kind == "anthropic" else "https://api.openai.com/v1"),
            "api_key": _api_key(cfg),
            "model": cfg["model"],
        }
    else:
        raise ValueError(f"unknown provider kind {kind!r} (openai, anthropic, opencode)")
    for key in ("max_tokens", "timeout"):
        if key in cfg:
            base[key] = int(cfg[key])
    return Provider(
        **base,
        extra_body=dict(cfg.get("extra_body") or {}),
        ai_task_entity_id=cfg.get("ai_task_entity_id", DEFAULT_AI_TASK_ENTITY),
        label=cfg.get("label", Path(path).stem),
        kyber=dict(cfg.get("kyber") or {}),
    )


def request_for(provider: Provider, prompt: str) -> tuple[str, dict[str, str], dict[str, Any]]:
    """URL, headers and JSON body of one call; Kyber's ai_task path sends one user message."""
    if provider.kind == "anthropic":
        url = provider.base_url.rstrip("/") + "/v1/messages"
        headers = {"x-api-key": provider.api_key, "anthropic-version": "2023-06-01",
                   "content-type": "application/json"}
        body = {"model": provider.model, "max_tokens": provider.max_tokens,
                "messages": [{"role": "user", "content": prompt}]}
    else:
        url = provider.base_url.rstrip("/") + "/chat/completions"
        headers = {"Content-Type": "application/json"}
        if provider.api_key:
            headers["Authorization"] = f"Bearer {provider.api_key}"
        body = {"model": provider.model, "max_tokens": provider.max_tokens,
                "messages": [{"role": "user", "content": prompt}]}
    body.update(provider.extra_body)
    return url, headers, body


def parse_response(provider: Provider, data: dict[str, Any]) -> dict[str, Any]:
    """Text, reasoning length, usage and finish reason from a provider response."""
    if provider.kind == "anthropic":
        text = "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")
        thinking = "".join(b.get("thinking", "") for b in data.get("content", []) if b.get("type") == "thinking")
        return {"text": text, "reasoning_chars": len(thinking), "usage": data.get("usage"),
                "finish": data.get("stop_reason")}
    choice = (data.get("choices") or [{}])[0]
    msg = choice.get("message") or {}
    text = msg.get("content") or ""
    reasoning = msg.get("reasoning_content") or msg.get("reasoning") or ""
    if "<think>" in text:  # models that inline their reasoning
        reasoning += "".join(re.findall(r"<think>(.*?)</think>", text, re.DOTALL))
        text = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    return {"text": text, "reasoning_chars": len(reasoning), "usage": data.get("usage"),
            "finish": choice.get("finish_reason")}


def complete(provider: Provider, prompt: str) -> dict[str, Any]:
    """One blocking model call; returns text, seconds, usage, finish, reasoning_chars."""
    url, headers, body = request_for(provider, prompt)
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers=headers)
    t0 = time.monotonic()
    with urllib.request.urlopen(req, timeout=provider.timeout) as resp:
        data = json.load(resp)
    out = parse_response(provider, data)
    out["seconds"] = round(time.monotonic() - t0, 1)
    return out
