from bisect import bisect_left, bisect_right, insort
from collections.abc import Set as AbstractSet
from dataclasses import dataclass, replace
from importlib.metadata import version
from typing import Self

from .contract import (
    Chart,
    Difficulty,
    Generation,
    GenerationSettings,
    MasterMap,
    Note,
)
from .errors import ChartgenError
from .lanes import assign_lanes
from .slots import Slot, slots_of
from .timeline import Timeline

DENSITY_WINDOW_MS = 2_000
LANE_RANGE = (2, 8)
SHARED_BONUS = 0.1
CHORD_BAND = 0.6
TRIPLE_RATE = 0.03


@dataclass(frozen=True)
class Preset:
    density: float
    peak_density: float
    min_gap_ms: float
    jack_gap_ms: float
    max_chord: int
    chord_rate: float
    """同時押しで増やすノーツの割合"""
    chord_gap_ms: float
    """前後がこれより近い位置では同時押しにしない"""
    min_importance: float
    offbeat_cost: float
    """8 分の裏を選びにくくする度合い"""
    fine_cost: float
    """16 分や 3 連の位置を選びにくくする度合い"""

    def scaled_to(self, density: float) -> Self:
        scale = density / self.density
        return replace(self, density=density, peak_density=self.peak_density * scale)


PRESETS: dict[Difficulty, Preset] = {
    "easy": Preset(
        density=1.8,
        peak_density=3.0,
        min_gap_ms=320,
        jack_gap_ms=640,
        max_chord=1,
        chord_rate=0.0,
        chord_gap_ms=0,
        min_importance=0.45,
        offbeat_cost=0.15,
        fine_cost=0.4,
    ),
    "normal": Preset(
        density=3.6,
        peak_density=5.5,
        min_gap_ms=160,
        jack_gap_ms=320,
        max_chord=2,
        chord_rate=0.1,
        chord_gap_ms=220,
        min_importance=0.35,
        offbeat_cost=0.0,
        fine_cost=0.15,
    ),
    "expert": Preset(
        density=7.0,
        peak_density=11.0,
        min_gap_ms=70,
        jack_gap_ms=160,
        max_chord=3,
        chord_rate=0.25,
        chord_gap_ms=110,
        min_importance=0.25,
        offbeat_cost=0.0,
        fine_cost=0.0,
    ),
}


def generate(
    master: MasterMap,
    difficulty: Difficulty,
    *,
    seed: int = 0,
    density: float | None = None,
    lane_count: int = 4,
) -> Chart:
    if not LANE_RANGE[0] <= lane_count <= LANE_RANGE[1]:
        raise ChartgenError(f"レーン数は {LANE_RANGE[0]}〜{LANE_RANGE[1]} で指定してください")
    if density is not None and density <= 0:
        raise ChartgenError("密度は 0 より大きい値で指定してください")

    preset = PRESETS[difficulty]
    if density is not None:
        preset = preset.scaled_to(density)
    slots = slots_of(master)
    # EXPERT に残ったものだけから選ぶと、そこで密度の都合により落ちた主要な音を拾えない
    shared = {slot.tick for slot in _select(slots, master.timing.ppq, PRESETS["expert"])}
    chosen = _select(slots, master.timing.ppq, preset, shared)

    settings = GenerationSettings(
        seed=seed,
        density=preset.density,
        peak_density=preset.peak_density,
        min_gap_ms=preset.min_gap_ms,
        jack_gap_ms=preset.jack_gap_ms,
        max_chord=min(preset.max_chord, lane_count),
    )
    sizes = _chord_sizes(chosen, preset, lane_count)
    lanes = assign_lanes(chosen, sizes, master.timing, settings, lane_count)
    chart = Chart(
        difficulty=difficulty,
        lane_count=lane_count,
        audio=master.audio,
        timing=master.timing,
        notes=[
            Note(tick=slot.tick, lane=lane, source_event_ids=list(slot.event_ids))
            for slot, chord in zip(chosen, lanes, strict=True)
            for lane in chord
        ],
        generation=Generation(engine_version=version("rhythm-chartgen"), settings=settings),
    )
    check_chart(chart, master)
    return chart


def check_chart(chart: Chart, master: MasterMap) -> None:
    """譜面の JSON だけでは分からない、元データや密度との食い違いを見つける。"""
    known = {event.id for event in master.events}
    unknown = {id for note in chart.notes for id in note.source_event_ids} - known
    if unknown:
        raise ChartgenError(f"元データにないイベントを参照しています: {sorted(unknown)[:3]}")
    peak = peak_density(chart)
    if peak > chart.generation.settings.peak_density:
        raise ChartgenError(f"密度が上限を超えています: {peak:.1f} ノーツ/秒")


def peak_density(chart: Chart) -> float:
    timeline = Timeline.of(chart)
    times = [timeline.to_ms(note.tick) for note in chart.notes]
    most = max(
        (bisect_left(times, time + DENSITY_WINDOW_MS) - index for index, time in enumerate(times)),
        default=0,
    )
    return most * 1_000 / DENSITY_WINDOW_MS


def _select(
    slots: list[Slot], ppq: int, preset: Preset, shared: AbstractSet[int] = frozenset()
) -> list[Slot]:
    if not slots:
        return []

    def score(slot: Slot) -> float:
        bonus = SHARED_BONUS if slot.tick in shared else 0.0
        if slot.tick % ppq == 0:
            return slot.importance + bonus
        cost = preset.offbeat_cost if slot.tick % (ppq // 2) == 0 else preset.fine_cost
        return slot.importance + bonus - cost

    seconds = (slots[-1].time_ms - slots[0].time_ms) / 1_000
    budget = round(seconds * preset.density * (1 - preset.chord_rate))
    limit = _DensityLimit(preset.peak_density)
    chosen: list[Slot] = []
    times: list[float] = []
    for slot in sorted(slots, key=lambda slot: (-score(slot), slot.tick)):
        if len(chosen) >= budget or score(slot) < preset.min_importance:
            break
        index = bisect_left(times, slot.time_ms)
        nearest = times[max(index - 1, 0) : index + 1]
        if any(abs(time - slot.time_ms) < preset.min_gap_ms for time in nearest):
            continue
        if limit.try_add(slot.time_ms):
            times.insert(index, slot.time_ms)
            chosen.append(slot)
    return sorted(chosen, key=lambda slot: slot.tick)


def _chord_sizes(slots: list[Slot], preset: Preset, lane_count: int) -> list[int]:
    times = [slot.time_ms for slot in slots]
    limit = _DensityLimit(preset.peak_density, times)
    extra = round(len(slots) * preset.chord_rate / (1 - preset.chord_rate))
    triples = round(len(slots) * TRIPLE_RATE)
    sizes = [1] * len(slots)

    def within(index: int, gap: float) -> slice:
        return slice(
            bisect_right(times, times[index] - gap), bisect_left(times, times[index] + gap)
        )

    strongest = sorted(range(len(slots)), key=lambda index: (-slots[index].strength, index))
    for rank, index in enumerate(strongest):
        if len(slots[within(index, preset.chord_gap_ms)]) > 1:
            continue
        sounding = sum(band >= CHORD_BAND for band in slots[index].bands)
        largest = min(sounding, preset.max_chord, 3 if rank < triples else 2)
        # レーンの数を超えて集めると、同じレーンの連打が必ず最短の間隔を割る
        while (
            extra > 0
            and sizes[index] < largest
            and sum(sizes[within(index, preset.jack_gap_ms)]) < lane_count
            and limit.try_add(times[index])
        ):
            sizes[index] += 1
            extra -= 1
    return sizes


class _DensityLimit:
    def __init__(self, density: float, times: list[float] | None = None) -> None:
        self._most = int(density * DENSITY_WINDOW_MS / 1_000)
        self._times = list(times or [])

    def try_add(self, time: float) -> bool:
        first = bisect_left(self._times, time - DENSITY_WINDOW_MS)
        last = bisect_left(self._times, time + DENSITY_WINDOW_MS)
        near = sorted([*self._times[first:last], time])
        for index, start in enumerate(near):
            if bisect_left(near, start + DENSITY_WINDOW_MS) - index > self._most:
                return False
        insort(self._times, time)
        return True
