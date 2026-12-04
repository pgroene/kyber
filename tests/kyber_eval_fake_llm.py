"""A stand-in OpenAI-compatible LLM for testing the eval harness (run as a script).

Usage: python kyber_eval_fake_llm.py <port-file> <broken.yaml> <fixed.yaml>

Answers /v1/chat/completions: the chat turn about the heating automation gets
an edit plan with the broken config, the correction round (after the
check's tool result) the fixed one, every other prompt "[]". Writes the port
it listens on to <port-file>. Not collected by pytest (no test_ prefix).
"""
from __future__ import annotations

import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import yaml

BROKEN = yaml.safe_load(Path(sys.argv[2]).read_text(encoding="utf-8"))
FIXED = yaml.safe_load(Path(sys.argv[3]).read_text(encoding="utf-8"))
ENTITY = "automation.kyber_livingroom_heating"


def _plan(config: dict) -> str:
    plan = {"edit_automation": True, "entity_id": ENTITY, "automation_id": "1700000000042",
            "summary": "Heating", "original_config": BROKEN, "modified_config": config}
    return f"Proposal:\n\n```plan\n{json.dumps(plan)}\n```"


class Handler(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        prompt = body["messages"][-1]["content"]
        if '[TOOL_RESULT: {"name": "check_configuration"}]' in prompt:
            text = _plan(FIXED)
        elif f"User: /{ENTITY}" in prompt:
            text = _plan(BROKEN)
        else:
            text = "[]"
        data = json.dumps({
            "choices": [{"message": {"content": text, "reasoning_content": "thinking"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": len(prompt) // 4, "completion_tokens": len(text) // 4},
        }).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_args) -> None:
        pass


server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
Path(sys.argv[1]).write_text(str(server.server_address[1]), encoding="utf-8")
server.serve_forever()
