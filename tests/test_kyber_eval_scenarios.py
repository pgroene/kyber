"""The eval harness's scenario engine: frozen clock, time triggers, manual runs, helper services.

The automation below sets a garden watering time at 04:00 from the month and
remembers when it last rained. It is small on purpose: each test checks one
thing the engine has to get right for such automations.
"""
from __future__ import annotations

import pytest

from scripts.kyber_eval.scenarios import run_scenario

MINUTES = "input_number.garden_watering_minutes"
LAST_RAIN = "input_datetime.garden_last_rain"
MODE = "input_select.garden_watering_mode"
RAIN = "sensor.garden_rain_today"
TIME_ZONE = "Europe/Amsterdam"

AUTOMATION = {
    "alias": "Garden watering",
    "triggers": [
        {"trigger": "time", "at": "04:00:00", "id": "night"},
        {"trigger": "numeric_state", "entity_id": RAIN, "above": 5, "id": "rain"},
    ],
    "actions": [{
        "choose": [{
            "conditions": [{"condition": "trigger", "id": "rain"}],
            "sequence": [{"action": "input_datetime.set_datetime", "target": {"entity_id": LAST_RAIN},
                          "data": {"datetime": "{{ now().strftime('%Y-%m-%d %H:%M:%S') }}"}}],
        }],
        "default": [
            {"action": "input_number.set_value", "target": {"entity_id": MINUTES},
             "data": {"value": "{{ 30 if now().month in [5, 6, 7, 8] else 10 }}"}},
            {"action": "input_select.select_option", "target": {"entity_id": MODE},
             "data": {"option": "Run {{ now().hour }}"}},
        ],
    }],
}
HOME = {MINUTES: "0", LAST_RAIN: "2025-10-01 12:00:00", MODE: "Idle", RAIN: "0"}


def _scenario(**kw) -> dict:
    return {"name": "x", "expect": {MINUTES: [{"state": 10}]}, **kw}


async def test_the_time_trigger_fires_when_a_wait_passes_its_time(hass):
    scenario = _scenario(at="2025-11-03 03:59:50", when=[{"wait": 15}],
                         expect={MINUTES: [{"state": 10}], MODE: [{"state": "Run 4"}]})
    result = await run_scenario(hass, AUTOMATION, scenario, HOME, TIME_ZONE)
    assert result.passed, result.as_dict()


async def test_templates_see_the_frozen_date(hass):
    scenario = _scenario(at="2025-07-15 03:59:50", when=[{"wait": 15}], expect={MINUTES: [{"state": 30}]})
    result = await run_scenario(hass, AUTOMATION, scenario, HOME, TIME_ZONE)
    assert result.passed, result.as_dict()


async def test_before_the_trigger_time_nothing_happens(hass):
    scenario = _scenario(at="2025-11-03 03:58:00", when=[{"wait": 15}], expect={MINUTES: [{"state": 0}]})
    result = await run_scenario(hass, AUTOMATION, scenario, HOME, TIME_ZONE)
    assert result.passed, result.as_dict()


async def test_at_is_local_time_of_the_case(hass):
    """04:00 in Amsterdam is 03:00 UTC; a clock read as UTC would miss the trigger."""
    scenario = _scenario(at="2025-11-03 03:59:50", when=[{"wait": 15}], expect={MODE: [{"state": "Run 4"}]})
    result = await run_scenario(hass, AUTOMATION, scenario, HOME, TIME_ZONE)
    assert result.passed, result.as_dict()


async def test_a_manual_run_takes_the_default_branch(hass):
    scenario = _scenario(at="2025-11-03 14:00:00", when=[{"run": True}],
                         expect={MINUTES: [{"state": 10}], LAST_RAIN: [{"state": "2025-10-01 12:00:00"}]})
    result = await run_scenario(hass, AUTOMATION, scenario, HOME, TIME_ZONE)
    assert result.passed, result.as_dict()


async def test_set_datetime_sets_the_helper(hass):
    scenario = _scenario(at="2025-11-03 13:45:00", when=[{"set": {RAIN: "6"}}],
                         expect={LAST_RAIN: [{"state": "2025-11-03 13:45:00"}]})
    result = await run_scenario(hass, AUTOMATION, scenario, HOME, TIME_ZONE)
    assert result.passed, result.as_dict()


@pytest.mark.parametrize(("data", "state"), [
    ({"timestamp": 1762214400}, "2025-11-04 01:00:00"),  # 00:00 UTC, shown in Amsterdam time
    ({"date": "2025-11-03", "time": "08:15:00"}, "2025-11-03 08:15:00"),
])
async def test_set_datetime_accepts_timestamp_and_date_time(hass, data, state):
    automation = {"alias": "stamp", "triggers": [{"trigger": "state", "entity_id": RAIN}],
                  "actions": [{"action": "input_datetime.set_datetime", "target": {"entity_id": LAST_RAIN},
                               "data": data}]}
    scenario = _scenario(when=[{"set": {RAIN: "1"}}], expect={LAST_RAIN: [{"state": state}]})
    result = await run_scenario(hass, automation, scenario, HOME, TIME_ZONE)
    assert result.passed, result.as_dict()


async def test_an_automation_that_does_nothing_keeps_the_start_state(hass):
    idle = {"alias": "idle", "triggers": [{"trigger": "time", "at": "04:00:00"}], "actions": []}
    scenario = _scenario(at="2025-11-03 03:59:50", when=[{"wait": 15}])
    result = await run_scenario(hass, idle, scenario, HOME, TIME_ZONE)
    assert not result.passed
    assert result.end_states[MINUTES]["state"] == "0"


async def test_a_bad_at_is_refused(hass):
    with pytest.raises(ValueError, match="not a date and time"):
        await run_scenario(hass, AUTOMATION, _scenario(at="tomorrow"), HOME)


# ── counting over several days ───────────────────────────────────────────────

WEEKLY = {
    "alias": "Weekly long watering",
    "triggers": [{"trigger": "time", "at": "04:00:00"}],
    "actions": [{"action": "input_number.set_value", "target": {"entity_id": MINUTES},
                 "data": {"value": "{{ 40 if now().weekday() == 6 else 15 }}"}}],
}
ONLY_ON_CHANGE = {
    **WEEKLY,
    "conditions": [{"condition": "template",
                    "value_template": "{{ states('input_number.garden_watering_minutes') | int != "
                                      "(40 if now().weekday() == 6 else 15) }}"}],
}
WEEK = [{"wait": 86400}] * 7


@pytest.mark.parametrize("automation", [WEEKLY, ONLY_ON_CHANGE], ids=["every day", "only on change"])
async def test_count_grades_each_day(hass, automation):
    scenario = {"name": "week", "at": "2025-11-03 12:00:00", "when": WEEK,
                "count": {MINUTES: [{"state": 15, "min": 6, "max": 6}, {"state": 40, "min": 1, "max": 1}]}}
    result = await run_scenario(hass, automation, scenario, HOME, TIME_ZONE)
    assert result.passed, result.as_dict()
    assert [str(s[MINUTES]) for s in result.end_states["steps"]] == ["15"] * 5 + ["40", "15"]


async def test_count_names_what_is_off(hass):
    scenario = {"name": "week", "at": "2025-11-03 12:00:00", "when": WEEK,
                "count": {MINUTES: [{"state": 40, "min": 3}]}}
    result = await run_scenario(hass, WEEKLY, scenario, HOME, TIME_ZONE)
    assert not result.passed
    assert "1 of 7 steps" in result.problem


async def test_a_sun_trigger_fires(hass):
    """Sun triggers work from Home Assistant's location, without the sun integration."""
    hass.config.latitude, hass.config.longitude = 52.37, 4.9
    at_sunset = {"alias": "dusk", "triggers": [{"trigger": "sun", "event": "sunset"}],
                 "actions": [{"action": "input_number.set_value", "target": {"entity_id": MINUTES},
                              "data": {"value": 20}}]}
    scenario = _scenario(at="2025-11-03 12:00:00", when=[{"wait": 43200}], expect={MINUTES: [{"state": 20}]})
    result = await run_scenario(hass, at_sunset, scenario, HOME, TIME_ZONE)
    assert result.passed, result.as_dict()
