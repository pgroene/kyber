# Kyber eval harness

Re-creates Kyber chat turns against a **real LLM** and grades what comes out,
without a live Home Assistant. Use it to measure a prompt or code change, to
compare models or settings (for example reasoning on/off), and to reproduce a
turn from a debug bundle.

It complements the older `scripts/prompt_eval.py` (Ollama only, re-implements
the loop): this harness runs Kyber's current code.

## How a run works

`run.py` repeats a **case** N times with a **provider**:

1. **Turn** (`tests/kyber_eval_live.py::test_kyber_turn`): a Home Assistant
   test instance holds the case's house (states, `automations.yaml`, schedule
   blocks). The case's request goes to Kyber's real `/api/kyber/complete`; only
   Kyber's model call is redirected to the provider. Prompt building, tools,
   the automation check and its correction rounds are Kyber's own.
   With `--mode bundle` (`test_bundle_turn`) the prompt of a debug bundle is
   replayed instead, with Kyber's tools and check answering from the case's
   house.
2. **Grading** (`test_scenario`): the configuration Kyber proposed is loaded
   into Home Assistant's automation integration and played through the case's
   **scenarios** (`scenarios.py`).
3. **Report**: `report.md` and `report.json` in the output directory, plus per
   repetition every model call (`calls.jsonl`, with prompt and answer), the
   response, the proposed `config.yaml` and the scenario grades.

Each turn runs in its own pytest process; model calls run in a subprocess
because the Home Assistant test plugin blocks sockets inside tests.

## Usage

```bash
.venv/bin/python scripts/kyber_eval/run.py \
    --case scripts/kyber_eval/cases/heating_livingroom.yaml \
    --provider my-provider.toml --out /tmp/eval-heating --reps 5
```

Progress lines show seconds per repetition, model calls and an estimate for
the rest. A failed model call stops the series (the next one would fail the
same way).

## Provider file (TOML)

Kept **outside the repository** (it may hold an API key or a private host).

```toml
# Any OpenAI-compatible endpoint: OpenAI, llama.cpp, Ollama (/v1), vLLM, LM Studio, LiteLLM
kind = "openai"
base_url = "http://localhost:11434/v1"
model = "qwen3:8b"
api_key_env = "OPENAI_API_KEY"     # or api_key = "…"; omit if none
max_tokens = 12000                 # answer limit; reasoning counts against it
timeout = 900
ai_task_entity_id = "ai_task.qwen3_local"   # the name Kyber is configured with; Kyber
                                            # appends /no_think for "qwen3" unless
                                            # allow_thinking is set
[extra_body]                       # merged into the request body as is
chat_template_kwargs = {enable_thinking = true}
[kyber]                            # goes into Kyber's config entry for the run
max_tokens = 131072                # the model's context window (sizes the prompt)
chat_timeout = 600
allow_thinking = true              # "Let the model think", to match enable_thinking
```

`kind = "anthropic"` (with `model`, `api_key_env`) calls the Messages API.
`kind = "opencode"` reuses a provider from an opencode config:

```toml
kind = "opencode"
opencode_config = "~/.config/opencode/config.json"
provider = "my-llama"
model = "my-model"
```

Kyber normally reaches its model through Home Assistant's `ai_task`; the
harness sends the instructions as one user message, which is the closest
generic equivalent. A backend's own system prompt is not reproduced.

## Case file (YAML)

See `cases.py` for the fields and `cases/heating_livingroom.yaml` for a full
example. A case holds the request as the user types it, the house (entity
states, `automations` inline or from files, schedule blocks) and the
scenarios. Paths are relative to the case file; `bundle` points to an unpacked
debug bundle for `--mode bundle`.

## Scenarios

See `scenarios.py`. A scenario sets `given` states, loads the automation,
plays `when` steps (`set` states, `wait` seconds, `run` the automation by
hand) and compares the end state of each entity in `expect` with the accepted
outcomes. Calls are recorded, not executed; the end state follows from the
start state plus the calls (climate, light, cover, switch-like domains,
`input_number.set_value`, `input_select.select_option`,
`input_datetime.set_datetime`).

For automations that depend on the date or a time trigger, `at` freezes the
clock at a local time in the case's `time_zone`; a `wait` then moves it on a
minute at a time, so each time trigger fires at its own time. `count` grades
several days at once: it counts the steps whose resulting state matches an
outcome (`min`/`max`), so seven `wait: 86400` steps check a weekly rule.
Helper services also change the helper's state in Home Assistant, so the
automation reads its own last value the next day. Start entities in the state
that fits the situation before the change, so "nothing happened" only passes
where it is the right answer. Where the request leaves a choice open, list
both outcomes.

## Private data

Cases with your own entities, debug bundles, provider files and results
belong in a directory outside this repository. Only generic code and made-up
example cases live here; `tests/test_heating_case.py` runs the example case's
scenarios against fixed automations without an LLM.
