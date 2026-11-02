"""Live part of the eval harness (scripts/kyber_eval): real Kyber turns against a real LLM.

Not collected by a normal test run (the file name does not start with
``test_``). ``scripts/kyber_eval/run.py`` starts it with environment variables:

- ``KYBER_EVAL_CASE``      case file (YAML, see scripts/kyber_eval/cases.py)
- ``KYBER_EVAL_PROVIDER``  provider file (TOML, see scripts/kyber_eval/providers.py)
- ``KYBER_EVAL_OUT``       directory for this repetition's results

Three tests:

- ``test_kyber_turn``: POSTs the case's request to Kyber's real
  /api/kyber/complete in a Home Assistant test instance holding the case's
  house. Only the model call is redirected to the provider, so prompt
  building, tools, the automation check and its correction rounds are
  Kyber's current code.
- ``test_bundle_turn``: replays the prompt of a debug bundle (``bundle`` in
  the case) through the same loop shape: Kyber's tools run against the case's
  house, the automation check sends its corrections.
- ``test_scenario``: grades the configuration a turn proposed against each of
  the case's scenarios (``KYBER_EVAL_GRADE`` = the run's directory).
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import aiohttp
import pytest
import yaml
from homeassistant.core import HomeAssistant, SupportsResponse
from pytest_homeassistant_custom_component.common import MockConfigEntry

from scripts.kyber_eval.cases import Case, load_case
from scripts.kyber_eval.providers import Provider, load_provider
from scripts.kyber_eval.scenarios import run_scenario, set_states
from tests.service_descriptions import described

EVAL_DIR = Path(__file__).resolve().parents[1] / "scripts" / "kyber_eval"

CASE: Case | None = load_case(os.environ["KYBER_EVAL_CASE"]) if os.environ.get("KYBER_EVAL_CASE") else None
PROVIDER: Provider | None = (
    load_provider(os.environ["KYBER_EVAL_PROVIDER"]) if os.environ.get("KYBER_EVAL_PROVIDER") else None
)
OUT = Path(os.environ["KYBER_EVAL_OUT"]) if os.environ.get("KYBER_EVAL_OUT") else None
GRADE_DIR = Path(os.environ["KYBER_EVAL_GRADE"]) if os.environ.get("KYBER_EVAL_GRADE") else None


# ── the house ────────────────────────────────────────────────────────────────

@pytest.fixture
def mock_config_entry() -> MockConfigEntry:
    """Kyber's config entry for the run: the provider's entity name plus its [kyber] table."""
    data = {"ai_task_entity_id": PROVIDER.ai_task_entity_id, "max_tokens": 131072, **PROVIDER.kyber}
    return MockConfigEntry(domain="kyber", data=data, title="Kyber")


def _set_up_house(hass: HomeAssistant, case: Case) -> None:
    set_states(hass, case.states)
    with open(hass.config.path("automations.yaml"), "w", encoding="utf-8") as fh:
        yaml.safe_dump(case.automations, fh, allow_unicode=True, sort_keys=False)
    by_id = {a["id"]: a for a in case.automations}
    for entity_id, config_id in case.automation_entities.items():
        alias = by_id.get(config_id, {}).get("alias", entity_id)
        hass.states.async_set(entity_id, "on", {"id": config_id, "friendly_name": alias})

    async def get_schedule(call):
        targets = call.data.get("entity_id") or []
        targets = [targets] if isinstance(targets, str) else targets  # one target arrives as a string
        return {e: case.schedules[e] for e in targets if e in case.schedules}

    if case.schedules:
        hass.services.async_register("schedule", "get_schedule", get_schedule, supports_response=SupportsResponse.ONLY)


@pytest.fixture
async def house(hass: HomeAssistant):
    """The case's house; service descriptions for its domains, as a real HA has them."""
    if CASE.time_zone:
        await hass.config.async_set_time_zone(CASE.time_zone)
    _set_up_house(hass, CASE)
    with described({e.split(".", 1)[0] for e in CASE.states}):
        yield hass


# ── the model ────────────────────────────────────────────────────────────────

class _Model:
    """Calls the provider in a subprocess and logs every call to calls.jsonl."""

    def __init__(self, provider: Provider, out: Path) -> None:
        self.provider = provider
        self.log = out / "calls.jsonl"

    def _call(self, prompt: str) -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            req, res = Path(tmp) / "request.json", Path(tmp) / "result.json"
            req.write_text(json.dumps({"provider": self.provider.as_dict(), "prompt": prompt}), encoding="utf-8")
            os.chmod(req, 0o600)
            subprocess.run([sys.executable, "-I", str(EVAL_DIR / "call_model.py"), str(req), str(res)],
                           check=True, timeout=self.provider.timeout + 60)
            return json.loads(res.read_text(encoding="utf-8"))

    async def __call__(self, prompt: str, task: str = "") -> dict:
        result = await asyncio.to_thread(self._call, prompt)
        entry = {"task": task, "prompt_chars": len(prompt), "prompt": prompt, **result}
        with self.log.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        if "error" in result:
            raise RuntimeError(result["error"])
        return result


def _save(out: Path, response: dict, plan: dict | None) -> None:
    from custom_components.kyber import automation_check

    (out / "result.json").write_text(json.dumps(response, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    config, _kind = automation_check.plan_config(plan)
    if config is not None:
        (out / "config.yaml").write_text(yaml.safe_dump(config, allow_unicode=True, sort_keys=False), encoding="utf-8")


# ── test_kyber_turn: Kyber's real endpoint ──────────────────────────────────

@pytest.mark.skipif(CASE is None or PROVIDER is None or OUT is None, reason="started by scripts/kyber_eval/run.py")
async def test_kyber_turn(house: HomeAssistant, setup_integration, hass_client) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    model = _Model(PROVIDER, OUT)

    async def fake_ai_call(_hass, *, task_name: str = "", entity_id: str = "", instructions: str = "", **_kw):
        result = await model(instructions, task_name)
        return SimpleNamespace(data=result["text"])

    client = await hass_client()
    t0 = time.monotonic()
    # A long turn sends its status line at once and the answer at the end (heartbeat), so the
    # turn runs until the body is read: the model stays redirected until then. A grace of 0
    # makes every turn take that path, the short ones of the stand-in LLM included.
    with patch("custom_components.kyber.http_api.async_ai_call", new=fake_ai_call), \
         patch("custom_components.kyber.knowledge_integration.async_ai_call", new=fake_ai_call), \
         patch("custom_components.kyber.http_api._HEARTBEAT_GRACE_SEC", 0.0):
        resp = await client.post(
            "/api/kyber/complete", json={"prompt": CASE.request, "request_id": "kyber-eval"},
            timeout=aiohttp.ClientTimeout(total=3600),
        )
        body = await resp.json() if resp.content_type == "application/json" else {"text": await resp.text()}
    if isinstance(body, dict) and "_http_status" in body:  # a streamed reply carries a failure inside
        resp_status = body.pop("_http_status")
    else:
        resp_status = resp.status
    snapshot = house.data.get("kyber_debug_last_turn") or {}
    response = {"status": resp_status, "seconds": round(time.monotonic() - t0, 1), "response": body,
                "tool_log": snapshot.get("tool_log"), "progress_events": snapshot.get("progress_events")}
    _save(OUT, response, body.get("plan") if isinstance(body, dict) else None)


# ── test_bundle_turn: replay a debug bundle's prompt ─────────────────────────

_TOOL_CALL_RE = re.compile(r"\[TOOL_CALL:\s*")


def _tool_calls(text: str) -> list[dict]:
    calls, decoder = [], json.JSONDecoder()
    for m in _TOOL_CALL_RE.finditer(text):
        try:
            obj, _ = decoder.raw_decode(text[m.end():])
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict):
            calls.append(obj)
    return calls


@pytest.mark.skipif(CASE is None or PROVIDER is None or OUT is None or CASE.bundle is None,
                    reason="started by scripts/kyber_eval/run.py for a case with a bundle")
async def test_bundle_turn(house: HomeAssistant) -> None:
    from custom_components.kyber import (
        const,
        http_api,
        response_processing,
        tool_execution,
    )

    referenced = [{"kind": e.split(".", 1)[0], "entity_id": e, "id": cid} for e, cid in CASE.automation_entities.items()]
    OUT.mkdir(parents=True, exist_ok=True)
    model = _Model(PROVIDER, OUT)
    prompt = (CASE.bundle / "expanded_prompt.txt").read_text(encoding="utf-8")
    if "qwen3" in PROVIDER.ai_task_entity_id.lower() and not PROVIDER.kyber.get(const.CONF_ALLOW_THINKING):
        prompt = "/no_think\n" + prompt  # what Kyber does for such entities
    rounds = int(PROVIDER.kyber.get("max_tool_rounds", const.TOOL_CALL_MAX_ROUNDS))
    t0, checks, text, plan = time.monotonic(), 0, "", None
    for round_no in range(1, rounds + 1):
        text = (await model(prompt, f"round {round_no}"))["text"]
        calls = _tool_calls(text)
        if calls:
            block = ""
            for call in calls:
                if call.get("name") in tool_execution._ASYNC_TOOLS:
                    result = await tool_execution._async_execute_tool(house, call)
                else:
                    result = await house.async_add_executor_job(tool_execution._execute_tool, house, call)
                block += f"\n[TOOL_RESULT: {json.dumps(call)}]\n{result}\n"
            clean = response_processing._strip_tool_calls(text)
            prompt += f"{clean}\n{block}\nAssistant:"
            continue
        plan = http_api._complete_automation_plan(response_processing._extract_plan_block(text), referenced)
        feedback = ""
        if checks < const.MAX_CHECK_ROUNDS and round_no < rounds:
            feedback = await http_api._correction_request(house, text, referenced, "action")
        if not feedback:
            break
        checks += 1
        prompt += f'{text.strip()}\n\n[TOOL_RESULT: {{"name": "check_configuration"}}]\n{feedback}\n\nAssistant:'
    response = {"status": 200, "seconds": round(time.monotonic() - t0, 1), "corrections": checks,
                "response": {"response": text, "plan": plan}}
    _save(OUT, response, plan)


# ── test_scenario: grade a proposed configuration ────────────────────────────

def _grade_params() -> list:
    if GRADE_DIR is None or CASE is None:
        return []
    return [
        pytest.param(cfg, i, id=f"{cfg.parent.name}-{i}")
        for cfg in sorted(GRADE_DIR.glob("*/config.yaml"))
        for i in range(len(CASE.scenarios))
    ]


@pytest.mark.parametrize(("config_file", "index"), _grade_params())
async def test_scenario(hass: HomeAssistant, config_file: Path, index: int) -> None:
    scenario = CASE.scenarios[index]
    automation = yaml.safe_load(config_file.read_text(encoding="utf-8"))
    result = await run_scenario(hass, automation, scenario, CASE.states, CASE.time_zone)
    grades = config_file.parent / "grades"
    grades.mkdir(exist_ok=True)
    (grades / f"{index:03d}.json").write_text(json.dumps(result.as_dict(), ensure_ascii=False, default=str),
                                              encoding="utf-8")
