from bisect import bisect_right
from collections import Counter
from itertools import combinations, groupby
from random import Random

from .contract import GenerationSettings, Timing
from .slots import Slot

FAST_MS = 200
PHRASE_NOTES = 3
PHRASE_REPEATS = 2

type Lanes = tuple[int, ...]
type Phrase = list[tuple[Slot, int]]
type Rhythm = tuple[tuple[int, int], ...]


def assign_lanes(
    slots: list[Slot],
    sizes: list[int],
    timing: Timing,
    settings: GenerationSettings,
    lane_count: int,
) -> list[Lanes]:
    placer = _Placer(slots, settings, lane_count)
    half_bar = timing.ticks_per_bar // 2
    known: dict[Rhythm, list[Lanes]] = {}
    repeats: Counter[Rhythm] = Counter()

    result: list[Lanes] = []
    for number, members in groupby(
        zip(slots, sizes, strict=True), key=lambda member: member[0].tick // half_bar
    ):
        phrase = list(members)
        rhythm = tuple((slot.tick - number * half_bar, size) for slot, size in phrase)
        # 毎回引き直すと曲の繰り返しが譜面から読み取れず、使い回し続けると単調になる
        lanes = None
        if len(phrase) >= PHRASE_NOTES and 0 < repeats[rhythm] < PHRASE_REPEATS:
            lanes = placer.reuse(phrase, known[rhythm])
        if lanes is None:
            lanes = [placer.place(slot, size) for slot, size in phrase]
            repeats[rhythm] = 0
        known[rhythm] = lanes
        repeats[rhythm] += 1
        result.extend(lanes)
    return result


class _Placer:
    def __init__(self, slots: list[Slot], settings: GenerationSettings, lane_count: int) -> None:
        self._jack_gap = settings.jack_gap_ms
        self._lane_count = lane_count
        self._random = Random(settings.seed)
        self._brightness = sorted(slot.brightness for slot in slots)
        self._last_used = [float("-inf")] * lane_count
        self._usage: Counter[int] = Counter()
        self._previous: Lanes = ()
        self._previous_time = float("-inf")

    def place(self, slot: Slot, size: int) -> Lanes:
        chosen = min(
            combinations(range(self._lane_count), size),
            key=lambda lanes: self._cost(lanes, slot) + self._random.uniform(0, 0.5),
        )
        self._commit(slot, chosen)
        return chosen

    def reuse(self, phrase: Phrase, lanes: list[Lanes]) -> list[Lanes] | None:
        mirrored = [tuple(sorted(self._lane_count - 1 - lane for lane in chord)) for chord in lanes]
        options = [lanes, mirrored]
        self._random.shuffle(options)
        for option in options:
            if self._playable(phrase, option):
                for (slot, _), chord in zip(phrase, option, strict=True):
                    self._commit(slot, chord)
                return option
        return None

    def _playable(self, phrase: Phrase, lanes: list[Lanes]) -> bool:
        last_used = list(self._last_used)
        for (slot, _), chord in zip(phrase, lanes, strict=True):
            for lane in chord:
                if slot.time_ms - last_used[lane] < self._jack_gap:
                    return False
                last_used[lane] = slot.time_ms
        return True

    def _commit(self, slot: Slot, lanes: Lanes) -> None:
        for lane in lanes:
            self._last_used[lane] = slot.time_ms
            self._usage[lane] += 1
        self._previous = lanes
        self._previous_time = slot.time_ms

    def _cost(self, lanes: Lanes, slot: Slot) -> float:
        cost = 0.0
        for lane in lanes:
            rest = (slot.time_ms - self._last_used[lane]) / self._jack_gap
            if rest < 1:
                cost += 100
            elif rest < 2:
                cost += 2 * (2 - rest)
            share = self._usage[lane] / max(self._usage.total(), 1)
            cost += (share * self._lane_count - 1) * 0.5

        hands = {self._hand(lane) for lane in lanes}
        if len(lanes) > 1:
            return cost + (0.8 if len(hands) == 1 else 0.0)

        fast = slot.time_ms - self._previous_time < FAST_MS
        if fast and hands & {self._hand(lane) for lane in self._previous}:
            cost += 1.2
        # 明るさの値をそのまま使うと、似た音色が続く曲で同じレーンに集まる
        rank = bisect_right(self._brightness, slot.brightness) / len(self._brightness)
        return cost + abs(lanes[0] / (self._lane_count - 1) - rank) * 0.8

    def _hand(self, lane: int) -> bool:
        return lane * 2 >= self._lane_count
