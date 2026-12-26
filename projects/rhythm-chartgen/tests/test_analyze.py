from pathlib import Path

import numpy as np
import pytest
from conftest import WriteWav
from numpy.typing import NDArray

from rhythm_chartgen import ChartgenError, MasterMap, analyze
from rhythm_chartgen.synth import (
    DEMO_BPM,
    DEMO_OFFSET,
    SAMPLE_RATE,
    Hit,
    pattern,
    render,
)
from rhythm_chartgen.timeline import Timeline

KICK = "X...X...X...X..."
SNARE = "....X.......X..."
HAT = "..x...x...x...x."


def beat(bpm: float, offset: float, bars: int, *, snare: str = SNARE, hat: str = HAT) -> list[Hit]:
    return [
        hit
        for bar in range(bars)
        for steps, voice in ((KICK, "kick"), (snare, "snare"), (hat, "hat"))
        for hit in pattern(steps, voice, bar, bpm, offset)
    ]


def track(bpm: float, offset: float = 0.2, bars: int = 8) -> NDArray:
    return render(beat(bpm, offset, bars), offset + bars * 240 / bpm + 0.5)


def grid_errors(master: MasterMap, truth: list[float]) -> NDArray:
    """正解の発音ごとに、最も近いイベントの格子上の時刻とのずれ（ms）を返す。"""
    timeline = Timeline.of(master)
    grid = np.array([timeline.to_ms(event.tick) for event in master.events])
    return np.abs(grid[:, None] - np.array(truth) * 1_000).min(axis=0)


@pytest.mark.parametrize("bpm", [90, 110, 128, 133.7, 150, 174])
@pytest.mark.parametrize("offset", [0.05, 0.31])
def test_estimates_tempo_and_beat_positions(write_wav: WriteWav, bpm: float, offset: float) -> None:
    master = analyze(write_wav(track(bpm, offset)))

    assert [change.bpm for change in master.timing.tempo_map] == [pytest.approx(bpm, abs=0.05)]
    assert np.percentile(grid_errors(master, [hit.time for hit in beat(bpm, offset, 8)]), 95) < 3


def test_detects_onsets_of_a_full_arrangement(demo_master: MasterMap, demo: tuple) -> None:
    truth = np.unique([hit.time * 1_000 for hit in demo[1] if hit.voice != "pad"])
    found = np.array([event.time_ms for event in demo_master.events])
    error = np.abs(found[:, None] - truth)

    assert (error.min(axis=0) < 20).mean() > 0.95
    assert (error.min(axis=1) < 20).mean() > 0.95
    assert np.median(error.min(axis=0)) < 1


def test_places_the_first_bar_on_the_downbeat(demo_master: MasterMap) -> None:
    bar = 240_000 / DEMO_BPM
    shift = (demo_master.audio.offset_ms - DEMO_OFFSET * 1_000) / bar
    assert shift == pytest.approx(round(shift), abs=0.01)


def test_keeps_swung_onsets_on_a_triplet_position_with_their_own_time(
    write_wav: WriteWav,
) -> None:
    late = [
        Hit(hit.time + 15 / 120 / 3, "snare", 0.6)
        for bar in range(8)
        for hit in pattern(".X.......X......", "snare", bar, 120, 0.2)
    ]
    master = analyze(write_wav(render(beat(120, 0.2, 8) + late, 17)))

    times = np.array([event.time_ms for event in master.events])
    for hit in late:
        event = master.events[int(np.abs(times - hit.time * 1_000).argmin())]
        assert event.tick % 240 == 160
        assert event.time_ms == pytest.approx(hit.time * 1_000, abs=2)


def test_follows_a_beat_that_jumps_in_the_middle(write_wav: WriteWav) -> None:
    bpm, bar, jump = 140, 240 / 140, -0.07
    hits = beat(bpm, 0.2, 8) + beat(bpm, 0.2 + 8 * bar + jump, 8)
    master = analyze(write_wav(render(hits, 0.2 + 16 * bar + 0.5)))

    assert len(master.timing.tempo_map) == 3
    assert master.timing.tempo_map[0].bpm == master.timing.tempo_map[-1].bpm == 140
    assert np.percentile(grid_errors(master, [hit.time for hit in hits]), 95) < 3
    start, end = (change.tick for change in master.timing.tempo_map[1:])
    assert end - start == 480
    assert Timeline.of(master).to_ms(end) == pytest.approx((0.2 + 8 * bar + jump) * 1_000, abs=3)


def test_manual_tempo_overrides_a_double_tempo_estimate(write_wav: WriteWav) -> None:
    path = write_wav(track(70, bars=6))

    assert analyze(path).timing.tempo_map[0].bpm == pytest.approx(140)
    fixed = analyze(path, bpm=70)
    assert fixed.timing.tempo_map[0].bpm == 70
    assert fixed.analysis.settings.bpm == 70
    assert np.percentile(grid_errors(fixed, [hit.time for hit in beat(70, 0.2, 6)]), 95) < 3


def test_manual_offset_moves_the_bar_line(write_wav: WriteWav) -> None:
    path = write_wav(track(120, offset=0.2))
    second_beat = analyze(path, bpm=120, offset_ms=700)

    # 最初の発音（200ms）より前に収まるよう、小節単位（2000ms）で戻る
    assert second_beat.audio.offset_ms == pytest.approx(-1_300)
    assert all(event.tick >= 0 for event in second_beat.events)


def test_accepts_other_time_signatures(write_wav: WriteWav) -> None:
    master = analyze(write_wav(track(120)), beats_per_bar=3)
    assert master.timing.time_signature == (3, 4)
    assert master.timing.ticks_per_bar == 1_440


def test_leaves_unclassified_fields_empty(demo_master: MasterMap) -> None:
    assert {event.type for event in demo_master.events} == {"unknown"}
    assert {event.confidence for event in demo_master.events} == {None}


def test_louder_onsets_get_higher_strength(write_wav: WriteWav) -> None:
    hits = [hit for bar in range(8) for hit in pattern("X...x...X...x...", "snare", bar, 120, 0.2)]
    master = analyze(write_wav(render(hits, 17)))

    times = np.array([event.time_ms for event in master.events])
    strengths = [
        master.events[int(np.abs(times - hit.time * 1_000).argmin())].strength for hit in hits
    ]
    for loud, soft in zip(strengths[::2], strengths[1::2], strict=True):
        assert loud > soft


def test_rejects_unusable_audio(tmp_path: Path, write_wav: WriteWav, silence: NDArray) -> None:
    broken = tmp_path / "broken.mp3"
    broken.write_bytes(b"not audio")
    tone = np.sin(2 * np.pi * 440 * np.arange(SAMPLE_RATE * 8) / SAMPLE_RATE) * 0.5

    with pytest.raises(ChartgenError, match="見つかりません"):
        analyze(tmp_path / "missing.wav")
    with pytest.raises(ChartgenError, match="読み込めません"):
        analyze(broken)
    with pytest.raises(ChartgenError, match="無音"):
        analyze(write_wav(silence))
    with pytest.raises(ChartgenError, match="短すぎます"):
        analyze(write_wav(track(120)[:SAMPLE_RATE]))
    with pytest.raises(ChartgenError, match="テンポを推定できません"):
        analyze(write_wav(tone))
