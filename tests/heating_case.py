"""Shared data of the living room heating case, with generic names.

A user asked Kyber to fix the automation that heats the living room by a mode
selector and a schedule helper. Kyber's first two attempts invented selector
options and schedule values, read a schedule attribute that does not exist
and never set ``hvac_mode``, so the thermostat stayed off. After the
automation check went in, the live model produced a working fix in one
correction round. The real entity names are replaced by generic ones here.

The house, the request and the behaviour scenarios are the eval harness case
``scripts/kyber_eval/cases/heating_livingroom.yaml``, so the harness and these
tests grade by the same rules. The automations live in ``fixtures/heating_case/``:

- ``reference.yaml``: written by hand as the reference solution,
- ``kyber_attempt_1.yaml``, ``kyber_attempt_2.yaml``: the broken attempts,
- ``kyber_checked_fix.yaml``: the live answer after the check's correction,
- ``reference_extras.yaml``: scenarios for what only the reference does.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml
from homeassistant.core import HomeAssistant, SupportsResponse

from scripts.kyber_eval.cases import load_case
from scripts.kyber_eval.scenarios import set_states

FIXTURES = Path(__file__).parent / "fixtures" / "heating_case"
CASE = load_case(Path(__file__).parents[1] / "scripts" / "kyber_eval" / "cases" / "heating_livingroom.yaml")

MODE = "input_select.livingroom_heating_mode"
SCHEDULE = "schedule.livingroom_heating_schedule"
THERMOSTAT = "climate.livingroom_thermostat"
COMFORT = "input_number.livingroom_comfort_temperature"
SETBACK = "input_number.livingroom_setback_temperature"
WORKDAY = "binary_sensor.workday"
AWAY = "input_boolean.heating_away"
AWAY_MODE = "input_select.heating_away_mode"

MODE_OPTIONS = CASE.states[MODE]["attributes"]["options"]
# Helpers only the reference solution uses (the request to Kyber does not mention them).
REFERENCE_STATES = {AWAY: "off", AWAY_MODE: {"state": "Setback", "attributes": {"options": ["Setback", "Off"]}}}


def load(name: str) -> dict[str, Any]:
    """One automation from the fixtures, as a dict."""
    return yaml.safe_load((FIXTURES / f"{name}.yaml").read_text(encoding="utf-8"))


def set_up_home(hass: HomeAssistant) -> None:
    """The case's house plus the reference's helpers; schedule.get_schedule answers with the blocks."""
    set_states(hass, CASE.states)
    set_states(hass, REFERENCE_STATES)

    async def get_schedule(call):
        return {SCHEDULE: CASE.schedules[SCHEDULE]}

    hass.services.async_register("schedule", "get_schedule", get_schedule, supports_response=SupportsResponse.ONLY)
