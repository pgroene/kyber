"""The eval harness (scripts/kyber_eval) without a real LLM.

Provider configs, the opencode adapter, response parsing and case files are
checked directly; one end-to-end run drives scripts/kyber_eval/run.py against
a stand-in LLM (tests/kyber_eval_fake_llm.py) through Kyber's real endpoint,
its automation check and the grading.
"""
from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path

import pytest

from scripts.kyber_eval.cases import load_case
from scripts.kyber_eval.providers import (
    load_provider,
    parse_response,
    request_for,
    strip_jsonc,
)

ROOT = Path(__file__).resolve().parents[1]
CASE = ROOT / "scripts" / "kyber_eval" / "cases" / "heating_livingroom.yaml"


def _write(path: Path, text: str) -> Path:
    path.write_text(text, encoding="utf-8")
    return path


# ── providers ────────────────────────────────────────────────────────────────

def test_openai_provider_with_key_from_env_and_extra_body(tmp_path, monkeypatch):
    monkeypatch.setenv("EVAL_KEY", "secret")
    cfg = _write(tmp_path / "p.toml", """
kind = "openai"
base_url = "http://localhost:8000/v1/"
model = "m"
api_key_env = "EVAL_KEY"
max_tokens = 32000
[extra_body]
chat_template_kwargs = {enable_thinking = true}
[kyber]
chat_timeout = 600
""")
    provider = load_provider(cfg)
    url, headers, body = request_for(provider, "hello")
    assert url == "http://localhost:8000/v1/chat/completions"
    assert headers["Authorization"] == "Bearer secret"
    assert body["max_tokens"] == 32000
    assert body["chat_template_kwargs"] == {"enable_thinking": True}
    assert body["messages"] == [{"role": "user", "content": "hello"}]
    assert provider.kyber == {"chat_timeout": 600}
    assert "api_key" not in provider.public()


def test_anthropic_provider_request(tmp_path):
    provider = load_provider(_write(tmp_path / "a.toml", 'kind = "anthropic"\nmodel = "m"\napi_key = "k"\n'))
    url, headers, body = request_for(provider, "hi")
    assert url == "https://api.anthropic.com/v1/messages"
    assert headers["x-api-key"] == "k"
    assert body["messages"][0]["content"] == "hi"


def test_opencode_adapter_reads_a_commented_config(tmp_path):
    oc = _write(tmp_path / "config.json", """{
  // comment
  "provider": {
    "local": {
      "options": {"baseURL": "http://127.0.0.1:9/v1", "apiKey": "k", "timeout": 600000,},
      /* block */
      "models": {"m": {"limit": {"output": 32768}}}
    }
  }
}""")
    provider = load_provider(_write(tmp_path / "o.toml", f"""
kind = "opencode"
opencode_config = "{oc}"
provider = "local"
model = "m"
ai_task_entity_id = "ai_task.qwen3_local"
"""))
    assert (provider.kind, provider.base_url, provider.api_key) == ("openai", "http://127.0.0.1:9/v1", "k")
    assert (provider.max_tokens, provider.timeout) == (32768, 600)
    assert provider.ai_task_entity_id == "ai_task.qwen3_local"


def test_unknown_provider_kind_is_refused(tmp_path):
    with pytest.raises(ValueError, match="unknown provider kind"):
        load_provider(_write(tmp_path / "x.toml", 'kind = "magic"\nmodel = "m"\n'))


def test_strip_jsonc_keeps_slashes_inside_strings():
    assert json.loads(strip_jsonc('{"u": "http://x//y", // c\n "a": [1,],}')) == {"u": "http://x//y", "a": [1]}


def test_parse_response_separates_reasoning(tmp_path):
    provider = load_provider(_write(tmp_path / "p.toml", 'model = "m"\n'))
    out = parse_response(provider, {"choices": [{"message": {"content": "<think>abc</think>answer"},
                                                 "finish_reason": "stop"}]})
    assert (out["text"], out["reasoning_chars"], out["finish"]) == ("answer", 3, "stop")
    out = parse_response(provider, {"choices": [{"message": {"content": "x", "reasoning_content": "abcd"}}]})
    assert out["reasoning_chars"] == 4


# ── cases ────────────────────────────────────────────────────────────────────

def test_case_file_includes_automations_from_files():
    case = load_case(CASE)
    assert case.mode == "kyber" and case.bundle is None
    assert case.automation_entities == {"automation.kyber_livingroom_heating": "1700000000042"}
    assert case.automations[0]["id"] == "1700000000042"
    assert "trigger" in case.automations[0], "the broken attempt's config came from the fixture"
    assert len(case.scenarios) == 13


def test_case_time_zone_is_optional(tmp_path):
    assert load_case(CASE).time_zone is None
    case = load_case(_write(tmp_path / "c.yaml", "time_zone: Europe/Amsterdam\n"))
    assert case.time_zone == "Europe/Amsterdam"


def test_an_automation_needs_an_id(tmp_path):
    with pytest.raises(ValueError, match="needs an id"):
        load_case(_write(tmp_path / "c.yaml", "home:\n  automations:\n    - {alias: x}\n"))


# ── end to end: run.py with a stand-in LLM ───────────────────────────────────

@pytest.fixture
def fake_llm(tmp_path):
    port_file = tmp_path / "port"
    fixtures = ROOT / "tests" / "fixtures" / "heating_case"
    proc = subprocess.Popen([sys.executable, str(ROOT / "tests" / "kyber_eval_fake_llm.py"), str(port_file),
                             str(fixtures / "kyber_attempt_2.yaml"), str(fixtures / "kyber_checked_fix.yaml")])
    for _ in range(100):
        if port_file.exists() and port_file.read_text():
            break
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port_file.read_text()}/v1"
    proc.terminate()
    proc.wait(timeout=10)


def test_run_py_end_to_end_with_a_correction_round(tmp_path, fake_llm):
    provider = _write(tmp_path / "fake.toml", f'kind = "openai"\nbase_url = "{fake_llm}"\nmodel = "fake"\n')
    out = tmp_path / "results"
    proc = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "kyber_eval" / "run.py"), "--case", str(CASE),
         "--provider", str(provider), "--out", str(out), "--reps", "1"],
        cwd=ROOT, capture_output=True, text=True, timeout=600, check=False,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    report = json.loads((out / "report.json").read_text(encoding="utf-8"))
    rep = report["reps"][0]
    assert rep["status"] == 200, (out / "rep-01" / "pytest.log").read_text(encoding="utf-8")
    assert rep["corrections"] == 1, "the broken proposal went back once"
    assert (rep["passed"], rep["scenarios"]) == (13, 13), rep
    assert rep["check_warnings"] == 0
    assert report["meta"]["full_passes"] == 1
    calls = [json.loads(line) for line in (out / "rep-01" / "calls.jsonl").read_text(encoding="utf-8").splitlines()]
    turn = next(c["prompt"] for c in calls if "User: /automation." in c["prompt"])
    assert 'mode ∈ ["Auto", "Setback"]' in turn, "the house's schedule blocks reached Kyber's prompt"
    assert "| rep-01 | 13/13 |" in (out / "report.md").read_text(encoding="utf-8")
