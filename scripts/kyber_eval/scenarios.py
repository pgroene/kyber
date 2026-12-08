"""Behaviour checks for a generated automation, run in a Home Assistant test instance.

A scenario sets the house into a situation, loads the automation, changes
something (a state, or the clock) and compares the end state of the expected
entities with the accepted outcomes. Service calls are recorded, not executed:
the end state is derived from the start state plus the calls, so an automation
that does nothing only passes when "nothing" is an accepted outcome.

Scenario format (one entry of a case's ``scenarios`` list)::

    name: mode Off -> Auto in a heating block
    at: "2025-11-03 06:59:50"    # optional; the clock (local time) is frozen here
    given:                       # on top of the case's home states
      input_select.heating_mode: "Off"
      schedule.heating: {state: "on", attributes: {mode: Auto}}
      climate.thermostat: {state: "off"}
    when:                        # steps after the automation is loaded
      - set: {input_select.heating_mode: Auto}
      - wait: 125                # seconds; moves a frozen clock and fires the time change
      - run: true                # runs the automation by hand, like "Run actions" in the UI
    expect:                      # entity -> list of accepted outcomes
      climate.thermostat:
        - {state: heat, temperature: 20.5}
    count:                       # optional; how many steps end in an outcome
      climate.thermostat:
        - {state: heat, min: 1, max: 2}

Outcome keys are compared with the simulated end state: ``state`` plus any
attribute the services set (``temperature``, ``brightness_pct``, ``position``).
``input_number.set_value``, ``input_select.select_option`` and
``input_datetime.set_datetime`` set the state; for these helpers the new
state is also written to Home Assistant, so later runs read it. Numbers match
within 0.01.

``count`` looks at the state after each ``when`` step, so seven ``wait: 86400``
steps grade seven days of a daily automation, whether it writes every day or
only on a change. Without ``at`` the clock runs as usual. With it, templates see that date
(``now().month``) in the case's time zone and time triggers fire when a
``wait`` passes their time.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

REJECTED = "rejected"
_SERVICE_RE = re.compile(r'"(?:action|service)":\s*"([a-z_]+)\.([a-z0-9_]+)"')
_HELPERS = ("input_number", "input_select", "input_datetime", "input_boolean", "input_text")
_CLOCK_STEP_SEC = 60.0


@dataclass
class ScenarioResult:
    name: str
    passed: bool
    end_states: dict[str, Any] = field(default_factory=dict)
    calls: list[tuple[str, dict]] = field(default_factory=list)
    problem: str = ""

    def as_dict(self) -> dict[str, Any]:
        return {"name": self.name, "passed": self.passed, "end_states": self.end_states,
                "calls": self.calls, "problem": self.problem}


def _split(value: Any) -> tuple[str, dict]:
    if isinstance(value, dict):
        return str(value.get("state")), dict(value.get("attributes") or {})
    return str(value), {}


def set_states(hass: HomeAssistant, states: dict[str, Any]) -> None:
    """Set entity states; a value is a state string or {state, attributes}."""
    for entity_id, value in (states or {}).items():
        state, attrs = _split(value)
        hass.states.async_set(entity_id, state, attrs)


def _targets(call_data: dict) -> list[str]:
    target = call_data.get("entity_id")
    if target is None:
        return []
    return [target] if isinstance(target, str) else list(target)


def _apply(domain: str, service: str, data: dict, current: dict) -> dict:
    """The entity's simulated state after one service call (``current`` is not changed)."""
    out = dict(current)
    if domain == "climate":
        if service == "set_hvac_mode":
            out["state"] = data.get("hvac_mode")
        elif service == "set_temperature":
            try:
                out["temperature"] = float(data.get("temperature"))
            except (TypeError, ValueError):
                return {"state": REJECTED}
            if "hvac_mode" in data:
                out["state"] = data["hvac_mode"]
        elif service == "turn_off":
            out["state"] = "off"
        elif service == "turn_on":
            out["state"] = out.get("hvac_mode_on", "on")
        return out
    if domain == "light":
        if service == "turn_off":
            out["state"] = "off"
        elif service == "turn_on":
            out["state"] = "on"
            if "brightness_pct" in data:
                out["brightness_pct"] = float(data["brightness_pct"])
            elif "brightness" in data:
                out["brightness_pct"] = round(float(data["brightness"]) / 255 * 100, 1)
        elif service == "toggle":
            out["state"] = "off" if out.get("state") == "on" else "on"
        return out
    if domain == "cover":
        mapping = {"open_cover": "open", "close_cover": "closed"}
        if service in mapping:
            out["state"] = mapping[service]
        elif service == "set_cover_position":
            out["position"] = float(data.get("position"))
            out["state"] = "closed" if out["position"] == 0 else "open"
        return out
    if service == "set_value" and domain in ("input_number", "input_text"):
        out["state"] = data.get("value")
        return out
    if (domain, service) == ("input_select", "select_option"):
        out["state"] = data.get("option")
        return out
    if (domain, service) == ("input_datetime", "set_datetime"):
        if "timestamp" in data:
            out["state"] = dt_util.as_local(dt_util.utc_from_timestamp(float(data["timestamp"]))).strftime(
                "%Y-%m-%d %H:%M:%S")
        else:
            out["state"] = data.get("datetime") or " ".join(str(data[k]) for k in ("date", "time") if k in data)
        return out
    if service in ("turn_on", "turn_off"):
        out["state"] = service[5:]
    elif service == "toggle":
        out["state"] = "off" if out.get("state") == "on" else "on"
    else:
        out.setdefault("services", []).append(f"{domain}.{service}")
    return out


def _matches(end: dict, outcome: dict) -> bool:
    for key, want in outcome.items():
        have = end.get(key)
        if isinstance(want, (int, float)) and not isinstance(want, bool):
            try:
                if abs(float(have) - float(want)) > 0.01:
                    return False
            except (TypeError, ValueError):
                return False
        elif str(have) != str(want):
            return False
    return True


async def run_scenario(
    hass: HomeAssistant, automation: dict, scenario: dict, home_states: dict | None = None,
    time_zone: str | None = None,
) -> ScenarioResult:
    """Load ``automation`` into a fresh hass and play ``scenario``; one scenario per hass."""
    if time_zone:
        await hass.config.async_set_time_zone(time_zone)
    if "at" not in scenario:
        return await _play(hass, automation, scenario, home_states, None)
    import freezegun

    at = dt_util.parse_datetime(str(scenario["at"]))
    if at is None:
        raise ValueError(f"scenario {scenario.get('name')!r}: 'at' is not a date and time: {scenario['at']!r}")
    if at.tzinfo is None:
        at = at.replace(tzinfo=dt_util.get_default_time_zone())
    with freezegun.freeze_time(dt_util.as_utc(at)) as clock:
        return await _play(hass, automation, scenario, home_states, clock)


async def _play(hass: HomeAssistant, automation: dict, scenario: dict, home_states: dict | None,
                clock: Any) -> ScenarioResult:
    from pytest_homeassistant_custom_component.common import (
        async_fire_time_changed,
    )

    name = scenario.get("name", "scenario")
    set_states(hass, home_states or {})
    set_states(hass, scenario.get("given") or {})
    expect: dict[str, list[dict]] = scenario.get("expect") or {}
    count: dict[str, list[dict]] = scenario.get("count") or {}
    watched = {**expect, **count}

    calls: list[tuple[str, dict]] = []

    async def record(call: ServiceCall) -> None:
        calls.append((f"{call.domain}.{call.service}", dict(call.data)))
        if call.domain in _HELPERS:
            # A helper's new value is what the automation reads next time, so it is written back.
            for entity_id in _targets(dict(call.data)):
                st = hass.states.get(entity_id)
                current = {"state": st.state if st else None}
                new = _apply(call.domain, call.service, dict(call.data), current)
                attrs = dict(st.attributes) if st else {}
                if call.domain == "input_datetime":
                    stamp = dt_util.parse_datetime(str(new["state"]))
                    if stamp is not None:
                        attrs["timestamp"] = dt_util.as_timestamp(stamp.replace(
                            tzinfo=stamp.tzinfo or dt_util.get_default_time_zone()))
                hass.states.async_set(entity_id, str(new["state"]), attrs)

    wanted = {m.groups() for m in _SERVICE_RE.finditer(json.dumps(automation, default=str))}
    for domain in {e.split(".", 1)[0] for e in watched}:
        for service in ("turn_on", "turn_off", "toggle", "set_hvac_mode", "set_temperature",
                        "open_cover", "close_cover", "set_cover_position"):
            wanted.add((domain, service))
    for domain, service in wanted:
        if not hass.services.has_service(domain, service):
            hass.services.async_register(domain, service, record)

    config = {"id": "kyber_eval", **{k: v for k, v in automation.items() if k != "id"}}
    if not await async_setup_component(hass, "automation", {"automation": [config]}):
        return ScenarioResult(name, False, problem="automation integration did not set up")
    await hass.async_block_till_done()
    # An invalid automation still gets an entity, but "unavailable".
    loaded = [hass.states.get(e) for e in hass.states.async_entity_ids("automation")]
    if not loaded or all(st is None or st.state == "unavailable" for st in loaded):
        return ScenarioResult(name, False, problem="Home Assistant rejected the automation")
    start = {}
    for entity_id in watched:
        st = hass.states.get(entity_id)
        start[entity_id] = {"state": st.state if st else None, **(dict(st.attributes) if st else {})}
    calls.clear()  # only what the steps cause counts
    samples: list[dict[str, dict]] = []  # simulated states after each step

    for step in scenario.get("when") or []:
        if "set" in step:
            set_states(hass, step["set"])
        if "wait" in step:
            if clock is not None:
                # A minute at a time, so a trigger fires at its own time and its templates see that time.
                left = float(step["wait"])
                while left > 0:
                    clock.tick(timedelta(seconds=min(_CLOCK_STEP_SEC, left)))
                    left -= _CLOCK_STEP_SEC
                    async_fire_time_changed(hass, dt_util.utcnow())
                    await hass.async_block_till_done()
            else:
                async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=float(step["wait"])))
        if step.get("run"):
            for entity_id in hass.states.async_entity_ids("automation"):
                await hass.services.async_call("automation", "trigger", {"entity_id": entity_id}, blocking=True)
        await hass.async_block_till_done()
        samples.append(_simulate(start, calls))
    # Detach the triggers: a time trigger would otherwise leave tomorrow's timer behind.
    for entity_id in hass.states.async_entity_ids("automation"):
        await hass.services.async_call("automation", "turn_off", {"entity_id": entity_id}, blocking=True)

    end = _simulate(start, calls)
    passed = all(any(_matches(end[e], o) for o in outcomes) for e, outcomes in expect.items())
    problems = []
    for entity_id, rules in count.items():
        seen = [sample[entity_id] for sample in samples]
        for rule in rules:
            outcome = {k: v for k, v in rule.items() if k not in ("min", "max")}
            hits = sum(1 for state in seen if _matches(state, outcome))
            if not rule.get("min", 0) <= hits <= rule.get("max", len(seen)):
                problems.append(f"{entity_id} {outcome}: {hits} of {len(seen)} steps")
    result = ScenarioResult(name, passed and not problems, {e: _short(s) for e, s in end.items()}, calls,
                            "; ".join(problems))
    if count:
        result.end_states["steps"] = [{e: sample[e].get("state") for e in count} for sample in samples]
    return result


def _simulate(start: dict[str, dict], calls: list[tuple[str, dict]]) -> dict[str, dict]:
    """The watched entities' states after ``calls``, starting from ``start``."""
    end = {e: dict(s) for e, s in start.items()}
    for svc, data in calls:
        domain, service = svc.split(".", 1)
        for entity_id in _targets(data):
            if entity_id in end:
                end[entity_id] = _apply(domain, service, data, end[entity_id])
    return end


def _short(state: dict) -> dict:
    keep = ("state", "temperature", "brightness_pct", "position", "services")
    return {k: v for k, v in state.items() if k in keep}
