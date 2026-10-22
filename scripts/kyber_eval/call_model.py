"""One model call in its own process.

The Home Assistant test plugin blocks sockets inside tests, so the live run
starts this script for every call. Usage::

    python3 -I call_model.py <request.json> <result.json>

``request.json`` holds ``{"provider": Provider.as_dict(), "prompt": "…"}``.
``result.json`` gets the parsed answer, or ``{"error": "…"}``.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # repository root
from scripts.kyber_eval.providers import Provider, complete


def main() -> int:
    request = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    try:
        result = complete(Provider(**request["provider"]), request["prompt"])
    except Exception as err:  # noqa: BLE001 – the caller reports it
        result = {"error": f"{type(err).__name__}: {err}"}
    Path(sys.argv[2]).write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
