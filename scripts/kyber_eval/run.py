#!/usr/bin/env python3
"""Run a case against a real LLM N times and grade the results.

Usage::

    python scripts/kyber_eval/run.py --case CASE.yaml --provider PROVIDER.toml \\
        --out RESULTS_DIR [--reps 5] [--mode kyber|bundle] [--python .venv/bin/python]

Each repetition runs tests/kyber_eval_live.py in its own pytest process (one
Home Assistant test instance per turn), then all proposed configurations are
graded against the case's scenarios. Progress lines show the time per
repetition and an estimate for the rest; report.json and report.md land in
RESULTS_DIR.
"""
from __future__ import annotations

import argparse
import json
import os
import statistics
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from scripts.kyber_eval.cases import load_case
from scripts.kyber_eval.providers import load_provider

LIVE = "tests/kyber_eval_live.py"


def _pytest(python: str, target: str, env: dict[str, str], log: Path) -> int:
    with log.open("w", encoding="utf-8") as fh:
        return subprocess.run(
            [python, "-m", "pytest", target, "-q", "-p", "no:cacheprovider", "--tb=short"],
            cwd=ROOT, env={**os.environ, **env}, stdout=fh, stderr=subprocess.STDOUT, check=False,
        ).returncode


def _read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def _summarise(rep_dir: Path, scenario_names: list[str]) -> dict:
    result = json.loads((rep_dir / "result.json").read_text(encoding="utf-8")) if (rep_dir / "result.json").exists() else {}
    body = result.get("response") or {}
    plan = body.get("plan") if isinstance(body, dict) else None
    calls = _read_jsonl(rep_dir / "calls.jsonl")
    events = result.get("progress_events") or []
    corrections = result.get("corrections")
    if corrections is None:
        corrections = sum(1 for e in events if e.get("key") == "ev_check_retry")
    grades = sorted((rep_dir / "grades").glob("*.json")) if (rep_dir / "grades").exists() else []
    graded = [json.loads(g.read_text(encoding="utf-8")) for g in grades]
    return {
        "rep": rep_dir.name,
        "status": result.get("status"),
        "seconds": result.get("seconds"),
        "model_calls": len(calls),
        "model_seconds": round(sum(c.get("seconds", 0) for c in calls), 1),
        "reasoning_chars": sum(c.get("reasoning_chars", 0) for c in calls),
        "errors": [c["error"] for c in calls if "error" in c],
        "corrections": corrections,
        "plan": bool(plan),
        "config": (rep_dir / "config.yaml").exists(),
        "check_warnings": len((plan or {}).get("check_warnings") or []),
        "passed": sum(1 for g in graded if g.get("passed")),
        "scenarios": len(scenario_names) if (rep_dir / "config.yaml").exists() else 0,
        "failed": [g["name"] for g in graded if not g.get("passed")],
    }


def _report_md(meta: dict, rows: list[dict]) -> str:
    lines = [f"# {meta['case']} · {meta['provider']['label']} · {meta['mode']}", "",
             f"Kyber commit {meta['commit']}, {meta['started']}", "",
             "| rep | passed | seconds | model calls | corrections | warnings | reasoning chars |",
             "|---|---|---|---|---|---|---|"]
    for r in rows:
        score = f"{r['passed']}/{r['scenarios']}" if r["config"] else "no config"
        lines.append(f"| {r['rep']} | {score} | {r['seconds']} | {r['model_calls']} | {r['corrections']} | "
                     f"{r['check_warnings']} | {r['reasoning_chars']} |")
    lines += ["", f"Median seconds {meta['median_seconds']}, full passes {meta['full_passes']}/{len(rows)}."]
    return "\n".join(lines) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--case", required=True)
    ap.add_argument("--provider", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--reps", type=int, default=5)
    ap.add_argument("--mode", choices=["kyber", "bundle"])
    ap.add_argument("--python", default=sys.executable, help="interpreter with Home Assistant and pytest")
    args = ap.parse_args()

    case = load_case(args.case)
    provider = load_provider(args.provider)
    mode = args.mode or case.mode
    if mode == "bundle" and case.bundle is None:
        ap.error("mode bundle needs a 'bundle' in the case")
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    commit = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True,
                            text=True, check=False).stdout.strip()
    env_base = {"KYBER_EVAL_CASE": str(case.path), "KYBER_EVAL_PROVIDER": str(Path(args.provider).resolve())}
    target = f"{LIVE}::{'test_kyber_turn' if mode == 'kyber' else 'test_bundle_turn'}"

    print(f"{case.name}: {args.reps} × {mode} with {provider.label} ({provider.model}); results in {out}", flush=True)
    durations: list[float] = []
    for rep in range(1, args.reps + 1):
        rep_dir = out / f"rep-{rep:02d}"
        rep_dir.mkdir(exist_ok=True)
        t0 = time.monotonic()
        code = _pytest(args.python, target, {**env_base, "KYBER_EVAL_OUT": str(rep_dir)}, rep_dir / "pytest.log")
        durations.append(time.monotonic() - t0)
        calls = _read_jsonl(rep_dir / "calls.jsonl")
        errors = [c["error"] for c in calls if "error" in c]
        left = statistics.mean(durations) * (args.reps - rep)
        print(f"  rep {rep}/{args.reps}: {durations[-1]:.0f}s, {len(calls)} model calls"
              f"{', pytest exit ' + str(code) if code else ''}{', ERROR ' + errors[0] if errors else ''}"
              f"; about {left / 60:.1f} min left", flush=True)
        if errors:
            print("  stopping: a model call failed (see calls.jsonl); the next one would likely fail too", flush=True)
            break

    print("grading …", flush=True)
    _pytest(args.python, f"{LIVE}::test_scenario", {**env_base, "KYBER_EVAL_GRADE": str(out)}, out / "grading.log")

    names = [s.get("name", f"#{i}") for i, s in enumerate(case.scenarios)]
    rows = [_summarise(d, names) for d in sorted(out.glob("rep-*")) if d.is_dir()]
    seconds = [r["seconds"] for r in rows if r["seconds"] is not None]
    meta = {
        "case": case.name, "mode": mode, "provider": provider.public(), "commit": commit,
        "started": time.strftime("%Y-%m-%d %H:%M"), "scenarios": names,
        "median_seconds": round(statistics.median(seconds), 1) if seconds else None,
        "full_passes": sum(1 for r in rows if r["config"] and r["passed"] == r["scenarios"] and r["scenarios"]),
    }
    (out / "report.json").write_text(json.dumps({"meta": meta, "reps": rows}, ensure_ascii=False, indent=1),
                                     encoding="utf-8")
    report = _report_md(meta, rows)
    (out / "report.md").write_text(report, encoding="utf-8")
    print(report, flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
