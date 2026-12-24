import json

import pytest
from pydantic import ValidationError

from rhythm_chartgen import Chart, MasterMap, generate


def test_json_round_trip_keeps_every_value(demo_master: MasterMap) -> None:
    chart = generate(demo_master, "expert")
    assert MasterMap.model_validate_json(demo_master.to_json()) == demo_master
    assert Chart.model_validate_json(chart.to_json()) == chart


def test_json_uses_camel_case_names(demo_master: MasterMap) -> None:
    master = json.loads(demo_master.to_json())
    assert master["version"] == 1
    assert set(master) == {"version", "audio", "timing", "events", "analysis"}
    assert {"timeMs", "tick", "strength", "importance", "confidence"} <= set(master["events"][0])


@pytest.mark.parametrize(
    ("path", "value"),
    [
        (("version",), 2),
        (("unexpected",), True),
        (("timing", "tempoMap"), [{"tick": 480, "bpm": 120}]),
        (("timing", "tempoMap"), [{"tick": 0, "bpm": 120}, {"tick": 0, "bpm": 90}]),
        (("events", 0, "strength"), 1.5),
        (("events", 1, "id"), "e0001"),
        (("events", 0, "timeMs"), 1e9),
    ],
)
def test_rejects_a_broken_master(demo_master: MasterMap, path: tuple, value: object) -> None:
    data = json.loads(demo_master.to_json())
    target = data
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value
    with pytest.raises(ValidationError):
        MasterMap.model_validate(data)


@pytest.mark.parametrize(
    "notes",
    [
        pytest.param([(0, 4)], id="lane-out-of-range"),
        pytest.param([(480, 0), (0, 0)], id="not-in-time-order"),
        pytest.param([(0, 1), (0, 1)], id="same-lane-twice"),
    ],
)
def test_rejects_a_broken_chart(demo_master: MasterMap, notes: list[tuple[int, int]]) -> None:
    data = json.loads(generate(demo_master, "easy").to_json())
    data["notes"] = [
        {"tick": tick, "lane": lane, "type": "tap", "sourceEventIds": ["e0001"]}
        for tick, lane in notes
    ]
    with pytest.raises(ValidationError):
        Chart.model_validate(data)
