from importlib.metadata import version
from pathlib import Path

import numpy as np

from .audio import Audio, load_audio
from .contract import (
    PPQ,
    Analysis,
    AnalysisSettings,
    AudioInfo,
    Bands,
    Event,
    MasterMap,
    Timing,
)
from .errors import ChartgenError
from .onsets import Envelopes, Onset, detect_onsets, onset_envelopes
from .tempo import (
    BeatGrid,
    Section,
    estimate_bpm,
    find_downbeats,
    lay_out_bars,
    refine_grid,
    track_beats,
)
from .timeline import Timeline

MIN_ONSETS = 8
HALF_BEAT = PPQ // 2

# 8 分音符の中で音が乗る位置と、そこへ寄せにくくする度合い（tick）。
# 16 分だけの格子にすると、ハネた裏拍（2/3）が 40 tick 早い位置に寄ってしまう
POSITIONS = {
    0: 0,
    HALF_BEAT // 3: 30,
    HALF_BEAT // 2: 5,
    HALF_BEAT * 2 // 3: 10,
    HALF_BEAT: 0,
}


def analyze(
    path: Path,
    *,
    bpm: float | None = None,
    offset_ms: float | None = None,
    beats_per_bar: int = 4,
) -> MasterMap:
    audio = load_audio(path)
    envelopes = onset_envelopes(audio)
    onsets = detect_onsets(audio, envelopes)
    if len(onsets) < MIN_ONSETS:
        raise ChartgenError(f"発音を {len(onsets)} 個しか検出できず、テンポを推定できません")

    settings = AnalysisSettings(bpm=bpm, offset_ms=offset_ms)
    grid, downbeats = _find_bars(audio, envelopes, onsets, settings, beats_per_bar)
    timing, origin = lay_out_bars(grid, downbeats, onsets[0].time, beats_per_bar)
    info = AudioInfo(
        duration_ms=round(audio.duration * 1_000, 1), offset_ms=round(origin * 1_000, 1)
    )
    return MasterMap(
        audio=info,
        timing=timing,
        events=_events(onsets, timing, info.offset_ms),
        analysis=Analysis(
            engine_version=version("rhythm-chartgen"),
            librosa_version=version("librosa"),
            settings=settings,
        ),
    )


def _find_bars(
    audio: Audio,
    envelopes: Envelopes,
    onsets: list[Onset],
    settings: AnalysisSettings,
    beats_per_bar: int,
) -> tuple[BeatGrid, list[float]]:
    bpm = settings.bpm
    if bpm is None or settings.offset_ms is None:
        tracked = track_beats(envelopes, bpm or estimate_bpm(envelopes))
        grid = refine_grid(tracked, onsets, keep_bpm=bpm is not None)
        if settings.offset_ms is None:
            return grid, find_downbeats(audio, envelopes, grid, beats_per_bar)
        bpm = grid.bpm
    offset = settings.offset_ms / 1_000
    return BeatGrid(bpm, [Section(0.0, offset)]), [offset]


def _events(onsets: list[Onset], timing: Timing, offset_ms: float) -> list[Event]:
    timeline = Timeline(timing, offset_ms)
    times = np.array([onset.time for onset in onsets])
    strengths = np.array([onset.strength for onset in onsets])
    two_bars = timing.ticks_per_bar * 2 / PPQ * 60 / timing.tempo_map[0].bpm

    events = []
    for number, onset in enumerate(onsets, start=1):
        tick = _quantize(timeline.to_tick(onset.time * 1_000))
        around = strengths[np.abs(times - onset.time) <= two_bars]
        relative = min(onset.strength / max(float(np.percentile(around, 90)), 0.35), 1.0)
        low, mid, high = onset.bands
        events.append(
            Event(
                id=f"e{number:04d}",
                time_ms=round(onset.time * 1_000, 1),
                tick=tick,
                strength=round(onset.strength, 3),
                importance=round(0.7 * relative + 0.3 * _metrical_weight(tick, timing), 3),
                bands=Bands(low=round(low, 3), mid=round(mid, 3), high=round(high, 3)),
            )
        )
    return events


def _quantize(tick: float) -> int:
    base = int(tick // HALF_BEAT) * HALF_BEAT
    offset = tick - base
    return base + min(POSITIONS, key=lambda place: abs(offset - place) + POSITIONS[place])


def _metrical_weight(tick: int, timing: Timing) -> float:
    if tick % timing.ticks_per_bar == 0:
        return 1.0
    if tick % PPQ == 0:
        return 0.8
    if tick % HALF_BEAT == 0:
        return 0.5
    return 0.2
