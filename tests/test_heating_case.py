"""The living room heating case run as real automations in a Home Assistant test instance.

The scenarios come from the eval harness case
(scripts/kyber_eval/cases/heating_livingroom.yaml) and are played by the
harness's own engine (scripts/kyber_eval/scenarios.py): each automation is set
up with Home Assistant's automation integration, the scenario switches the
heating mode or the schedule, and the climate calls that follow decide the
thermostat's end state. The thermostat starts in the state that fits the
situation, so doing nothing never passes by accident.

Only the basic behaviour the user asked Kyber for is required. The away
switch and the "Heat" mode were added later and are checked on the reference
only (fixtures/heating_case/reference_extras.yaml).
"""
from __future__ import annotations

import pytest
import yaml

from scripts.kyber_eval.scenarios import run_scenario
from tests.heating_case import CASE, FIXTURES, REFERENCE_STATES, load, set_up_home

HOME = {**CASE.states, **REFERENCE_STATES}
WORKING = ["reference", "kyber_checked_fix"]
BROKEN = ["kyber_attempt_1", "kyber_attempt_2"]
EXTRAS = yaml.safe_load((FIXTURES / "reference_extras.yaml").read_text(encoding="utf-8"))
REPORTED_FAILURE = next(s for s in CASE.scenarios if s["name"] == "mode Off -> Auto in a heating block")


@pytest.mark.parametrize("name", WORKING)
@pytest.mark.parametrize("scenario", CASE.scenarios, ids=[s["name"] for s in CASE.scenarios])
async def test_working_fixes_behave(hass, name, scenario):
    result = await run_scenario(hass, load(name), scenario, HOME)
    assert result.passed, result.as_dict()


@pytest.mark.parametrize("name", BROKEN)
async def test_the_broken_attempts_leave_the_thermostat_off(hass, name):
    """The reported failure: mode Auto in a heating block, and the thermostat stays off."""
    result = await run_scenario(hass, load(name), REPORTED_FAILURE, HOME)
    assert not result.passed
    assert result.end_states["climate.livingroom_thermostat"]["state"] in ("off", "rejected"), result.as_dict()


@pytest.mark.parametrize("scenario", EXTRAS, ids=[s["name"] for s in EXTRAS])
async def test_reference_extras(hass, scenario):
    result = await run_scenario(hass, load("reference"), scenario, HOME)
    assert result.passed, result.as_dict()


async def test_doing_nothing_fails(hass):
    """An automation without actions must not pass a scenario that expects a change."""
    idle = {"alias": "idle", "triggers": [{"trigger": "homeassistant", "event": "start"}], "actions": []}
    result = await run_scenario(hass, idle, REPORTED_FAILURE, HOME)
    assert not result.passed


async def test_an_automation_home_assistant_rejects_fails(hass):
    broken = {"alias": "broken", "triggers": [{"trigger": "state", "entity_id": "x.y", "bogus": 1}], "actions": []}
    result = await run_scenario(hass, broken, REPORTED_FAILURE, HOME)
    assert not result.passed and "rejected" in result.problem


# ── what the automation check says about each fixture ────────────────────────

@pytest.mark.parametrize(("name", "clean"), [
    ("reference", True), ("kyber_checked_fix", True), ("kyber_attempt_1", False), ("kyber_attempt_2", False),
])
async def test_the_check_tells_working_from_broken(hass, name, clean):
    # Imported here, after the module stubs of other test files are restored.
    from custom_components.kyber import automation_check

    set_up_home(hass)
    findings = await automation_check.check_config(hass, load(name))
    errors = [f.text for f in findings if f.severity == automation_check.ERROR]
    assert (errors == []) is clean, errors
