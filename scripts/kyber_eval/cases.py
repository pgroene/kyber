"""Case files for the eval harness (YAML).

A case describes one request to Kyber, the house it runs in and how a correct
result behaves::

    name: heating_livingroom
    request: "/automation.kyber_livingroom_heating please review this automation and fix what is wrong."
    time_zone: Europe/Amsterdam      # optional; the house's time zone (scenarios with ``at`` use it)
    bundle: bundles/example          # optional; directory of an unpacked debug bundle
    home:
      states:                        # entity -> state or {state, attributes}
        input_select.livingroom_heating_mode: {state: Auto, attributes: {options: [Heat, Auto, Setback, "Off"]}}
      automations:                   # what automations.yaml holds
        - file: ../../tests/fixtures/heating_case/kyber_attempt_2.yaml   # relative to the case file
          id: "1700000000042"
          entity_id: automation.kyber_livingroom_heating
      schedules:                     # answers of schedule.get_schedule
        schedule.livingroom_heating_schedule: {monday: [{from: "05:30:00", to: "07:30:00", data: {mode: Auto}}]}
    scenarios: [ … ]                 # see scenarios.py

Paths are relative to the case file. A case may also hold ``mode: bundle``
to replay the prompt of ``bundle`` instead of building it with Kyber.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml


@dataclass
class Case:
    name: str
    path: Path
    request: str = ""
    mode: str = "kyber"
    bundle: Path | None = None
    time_zone: str | None = None
    states: dict[str, Any] = field(default_factory=dict)
    automations: list[dict] = field(default_factory=list)
    automation_entities: dict[str, str] = field(default_factory=dict)  # entity_id -> config id
    schedules: dict[str, dict] = field(default_factory=dict)
    scenarios: list[dict] = field(default_factory=list)


def _automation(entry: dict, base: Path) -> tuple[dict, str | None]:
    entry = dict(entry)
    entity_id = entry.pop("entity_id", None)
    if "file" in entry:
        config = yaml.safe_load((base / entry.pop("file")).read_text(encoding="utf-8")) or {}
        config.update(entry)
    else:
        config = entry
    if "id" not in config:
        raise ValueError(f"automation {config.get('alias', '?')!r} needs an id")
    config["id"] = str(config["id"])
    return config, entity_id


def load_case(path: str | Path) -> Case:
    path = Path(path).resolve()
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    base = path.parent
    home = data.get("home") or {}
    automations, entities = [], {}
    for entry in home.get("automations") or []:
        config, entity_id = _automation(entry, base)
        automations.append(config)
        if entity_id:
            entities[entity_id] = config["id"]
    bundle = data.get("bundle")
    return Case(
        name=data.get("name", path.stem),
        path=path,
        request=data.get("request", ""),
        mode=data.get("mode", "kyber"),
        bundle=(base / bundle).resolve() if bundle else None,
        time_zone=data.get("time_zone"),
        states=home.get("states") or {},
        automations=automations,
        automation_entities=entities,
        schedules=home.get("schedules") or {},
        scenarios=data.get("scenarios") or [],
    )
