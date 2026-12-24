from collections import defaultdict
from itertools import pairwise

import pytest

from rhythm_chartgen import Chart, ChartgenError, Difficulty, MasterMap, generate
from rhythm_chartgen.contract import (
    Analysis,
    AnalysisSettings,
    AudioInfo,
    Bands,
    Event,
    TempoChange,
    Timing,
)
from rhythm_chartgen.generate import PRESETS, check_chart, peak_density
from rhythm_chartgen.timeline import Timeline

DIFFICULTIES: tuple[Difficulty, ...] = ("easy", "normal", "expert")


def master_of(*events: tuple[int, float], bpm: float = 120) -> MasterMap:
    """(tick, importance) の並びから、解析を通さずに元データを作る。"""
    ms_per_tick = 60_000 / bpm / 480
    return MasterMap(
        audio=AudioInfo(duration_ms=events[-1][0] * ms_per_tick + 1_000, offset_ms=0),
        timing=Timing(ppq=480, tempo_map=[TempoChange(tick=0, bpm=bpm)], time_signature=(4, 4)),
        events=[
            Event(
                id=f"e{index:04d}",
                time_ms=tick * ms_per_tick,
                tick=tick,
                strength=importance,
                importance=importance,
                bands=Bands(low=importance, mid=0.2, high=importance),
            )
            for index, (tick, importance) in enumerate(events)
        ],
        analysis=Analysis(
            engine_version="test",
            librosa_version="test",
            settings=AnalysisSettings(bpm=None, offset_ms=None),
        ),
    )


def ticks(chart: Chart) -> set[int]:
    return {note.tick for note in chart.notes}


def min_lane_gap(chart: Chart) -> float:
    timeline = Timeline.of(chart)
    lanes: defaultdict[int, list[float]] = defaultdict(list)
    for note in chart.notes:
        lanes[note.lane].append(timeline.to_ms(note.tick))
    return min(after - before for times in lanes.values() for before, after in pairwise(times))


def test_harder_charts_are_denser(demo_master: MasterMap) -> None:
    easy, normal, expert = (generate(demo_master, difficulty) for difficulty in DIFFICULTIES)
    assert len(easy.notes) < len(normal.notes) < len(expert.notes)
    assert peak_density(easy) < peak_density(normal) < peak_density(expert)


@pytest.mark.parametrize("difficulty", DIFFICULTIES)
def test_notes_respect_the_limits_of_the_difficulty(
    demo_master: MasterMap, difficulty: Difficulty
) -> None:
    chart = generate(demo_master, difficulty)
    settings = chart.generation.settings
    timeline = Timeline.of(chart)
    times = sorted(timeline.to_ms(tick) for tick in ticks(chart))

    assert {note.lane for note in chart.notes} == {0, 1, 2, 3}
    assert min(b - a for a, b in pairwise(times)) >= settings.min_gap_ms
    assert min_lane_gap(chart) >= settings.jack_gap_ms
    assert peak_density(chart) <= settings.peak_density
    chords = [sum(note.tick == tick for note in chart.notes) for tick in ticks(chart)]
    assert max(chords) <= settings.max_chord


@pytest.mark.parametrize(("bpm", "step"), [(128, 120), (200, 120), (240, 240)])
def test_crowded_accents_never_force_a_quick_repeat_on_one_lane(bpm: float, step: int) -> None:
    master = master_of(*((tick, 1.0) for tick in range(0, 1920 * 16, step)), bpm=bpm)
    chart = generate(master, "expert")
    assert min_lane_gap(chart) >= chart.generation.settings.jack_gap_ms


def test_harder_charts_have_more_chords(demo_master: MasterMap) -> None:
    charts = [generate(demo_master, difficulty) for difficulty in DIFFICULTIES]
    easy, normal, expert = (len(chart.notes) - len(ticks(chart)) for chart in charts)
    assert easy == 0 < normal < expert


@pytest.mark.parametrize("difficulty", DIFFICULTIES)
def test_every_note_points_to_events_at_its_position(
    demo_master: MasterMap, difficulty: Difficulty
) -> None:
    events = {event.id: event for event in demo_master.events}
    for note in generate(demo_master, difficulty).notes:
        assert {events[id].tick for id in note.source_event_ids} == {note.tick}


def test_same_input_gives_the_same_chart_and_seeds_only_move_lanes(
    demo_master: MasterMap,
) -> None:
    first = generate(demo_master, "expert", seed=7)
    assert generate(demo_master, "expert", seed=7).to_json() == first.to_json()

    other = generate(demo_master, "expert", seed=8)
    assert other.notes != first.notes
    assert ticks(other) == ticks(first)


def test_easier_charts_keep_the_main_events_of_expert(demo_master: MasterMap) -> None:
    expert = ticks(generate(demo_master, "expert"))
    for difficulty in ("easy", "normal"):
        chosen = ticks(generate(demo_master, difficulty))
        assert len(chosen & expert) / len(chosen) > 0.9


def test_easy_keeps_a_strong_offbeat_over_weak_beats() -> None:
    beats = [(tick, 0.5) for tick in range(0, 480 * 16, 480)]
    offbeat = (480 * 5 + 240, 1.0)
    chart = generate(master_of(*sorted([*beats, offbeat])), "easy")
    assert offbeat[0] in ticks(chart)


def test_events_at_the_same_position_become_one_note() -> None:
    events = [(tick, 0.9) for tick in range(0, 480 * 8, 480)]
    master = master_of(*sorted([*events, (960, 0.7)]))
    notes = [note for note in generate(master, "easy").notes if note.tick == 960]
    assert [note.source_event_ids for note in notes] == [["e0002", "e0003"]]


def test_density_option_changes_the_amount_of_notes(demo_master: MasterMap) -> None:
    sparse = generate(demo_master, "expert", density=2)
    seconds = demo_master.audio.duration_ms / 1_000
    assert len(sparse.notes) / seconds <= 2
    assert len(sparse.notes) < len(generate(demo_master, "expert").notes)
    assert sparse.generation.settings.density == pytest.approx(2)


@pytest.mark.parametrize("lanes", [2, 6])
def test_lane_count_is_configurable(demo_master: MasterMap, lanes: int) -> None:
    chart = generate(demo_master, "normal", lane_count=lanes)
    assert chart.lane_count == lanes
    assert {note.lane for note in chart.notes} == set(range(lanes))


@pytest.mark.parametrize("options", [{"lane_count": 1}, {"lane_count": 9}, {"density": 0}])
def test_rejects_impossible_options(demo_master: MasterMap, options: dict) -> None:
    with pytest.raises(ChartgenError):
        generate(demo_master, "easy", **options)


def test_a_song_without_events_becomes_an_empty_chart(demo_master: MasterMap) -> None:
    empty = demo_master.model_copy(update={"events": []})
    assert generate(empty, "expert").notes == []


def test_check_reports_unknown_events_and_excess_density(
    demo_master: MasterMap,
) -> None:
    chart = generate(demo_master, "expert")
    with pytest.raises(ChartgenError, match="参照"):
        check_chart(chart, demo_master.model_copy(update={"events": []}))

    limit = chart.generation.settings.model_copy(update={"peak_density": 1.0})
    crowded = chart.model_copy(
        update={"generation": chart.generation.model_copy(update={"settings": limit})}
    )
    with pytest.raises(ChartgenError, match="密度"):
        check_chart(crowded, demo_master)


def test_presets_cover_every_difficulty() -> None:
    assert tuple(PRESETS) == DIFFICULTIES
