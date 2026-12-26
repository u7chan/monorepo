import pytest

from rhythm_chartgen.contract import TempoChange, Timing
from rhythm_chartgen.timeline import Timeline

TIMELINE = Timeline(
    Timing(
        ppq=480,
        tempo_map=[
            TempoChange(tick=0, bpm=120),
            TempoChange(tick=960, bpm=240),
            TempoChange(tick=1440, bpm=60),
        ],
        time_signature=(4, 4),
    ),
    offset_ms=100,
)


@pytest.mark.parametrize(
    ("tick", "ms"),
    [(0, 100), (480, 600), (960, 1100), (1200, 1225), (1440, 1350), (1920, 2350)],
)
def test_ticks_and_times_convert_both_ways_across_tempo_changes(tick: int, ms: float) -> None:
    assert TIMELINE.to_ms(tick) == pytest.approx(ms)
    assert TIMELINE.to_tick(ms) == pytest.approx(tick)


def test_times_before_the_first_bar_become_negative_ticks() -> None:
    assert TIMELINE.to_tick(0) == pytest.approx(-96)
