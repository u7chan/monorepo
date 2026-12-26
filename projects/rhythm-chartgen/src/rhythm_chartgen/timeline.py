from bisect import bisect_right
from typing import Self

from .contract import Chart, MasterMap, Timing


class Timeline:
    def __init__(self, timing: Timing, offset_ms: float) -> None:
        self._ticks = [change.tick for change in timing.tempo_map]
        self._ticks_per_minute = [change.bpm * timing.ppq for change in timing.tempo_map]
        self._starts = [offset_ms]
        for index, tick in enumerate(self._ticks[1:]):
            self._starts.append(self._ms_from(index, tick))

    @classmethod
    def of(cls, source: MasterMap | Chart) -> Self:
        return cls(source.timing, source.audio.offset_ms)

    def to_ms(self, tick: float) -> float:
        return self._ms_from(max(bisect_right(self._ticks, tick) - 1, 0), tick)

    def to_tick(self, ms: float) -> float:
        index = max(bisect_right(self._starts, ms) - 1, 0)
        elapsed = ms - self._starts[index]
        return self._ticks[index] + elapsed * self._ticks_per_minute[index] / 60_000

    def _ms_from(self, index: int, tick: float) -> float:
        # 1 tick の長さを先に求めて掛けると、丸めの誤差で拍ちょうどの時刻がずれる
        elapsed = (tick - self._ticks[index]) * 60_000 / self._ticks_per_minute[index]
        return self._starts[index] + elapsed
