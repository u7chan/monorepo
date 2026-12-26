from collections import defaultdict
from dataclasses import dataclass

from .contract import Event, MasterMap
from .timeline import Timeline


@dataclass(frozen=True)
class Slot:
    """ノーツを置ける位置。量子化で同じ tick に集まったイベントは 1 つにまとめる。"""

    tick: int
    time_ms: float
    importance: float
    strength: float
    bands: tuple[float, float, float]
    event_ids: tuple[str, ...]

    @property
    def brightness(self) -> float:
        """0 なら低音だけ、1 なら高音だけが鳴っている"""
        low, mid, high = self.bands
        return (mid / 2 + high) / max(low + mid + high, 1e-9)


def slots_of(master: MasterMap) -> list[Slot]:
    timeline = Timeline.of(master)
    groups: defaultdict[int, list[Event]] = defaultdict(list)
    for event in master.events:
        groups[event.tick].append(event)
    return [
        Slot(
            tick=tick,
            time_ms=time_ms,
            importance=max(event.importance for event in events),
            strength=max(event.strength for event in events),
            bands=(
                max(event.bands.low for event in events),
                max(event.bands.mid for event in events),
                max(event.bands.high for event in events),
            ),
            event_ids=tuple(event.id for event in events),
        )
        for tick, events in sorted(groups.items())
        if 0 <= (time_ms := timeline.to_ms(tick)) < master.audio.duration_ms
    ]
